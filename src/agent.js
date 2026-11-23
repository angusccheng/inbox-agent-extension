// The agent: same idea as agent.py in the Python version.
// LangChain's createAgent runs the loop: model -> tool calls -> model -> ... -> answer.

import { createAgent, tool } from "langchain";
import { MemorySaver } from "@langchain/langgraph";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import * as z from "zod";

const SYSTEM_PROMPT = `You are an email search assistant with read-only access to the user's inbox.
Today's date is {today}.

How to search well:
- Translate the question into Gmail search syntax: from:, to:, subject:, after:YYYY/MM/DD,
  before:YYYY/MM/DD, newer_than:7d, older_than:1y, has:attachment, filename:pdf, is:unread,
  "exact phrase", OR, and -word to exclude.
- Think about how the email would actually be worded. "My flight" might be an "itinerary",
  "boarding pass", "confirmation", or come from an airline's name. "What do I owe" might be an
  "invoice", "statement", "payment due", or "bill".
- Try several searches with different wording before concluding something doesn't exist.
  Start fairly broad, then narrow down. If a search returns nothing, loosen it.
- Search results only show short snippets. Open the relevant emails with read_email before
  stating specifics like amounts, dates, addresses, or tracking numbers.
- Answer concisely. For each email you rely on, mention the sender, subject, and date.
  If you couldn't find something, say what you searched for.
- You cannot send, delete, or change any email.`;

const MAX_BODY_CHARS = 6000;

function formatSummary(m) {
  return [
    `id: ${m.id}`,
    `from: ${m.from}`,
    `subject: ${m.subject}`,
    `date: ${m.date}`,
    `snippet: ${m.snippet}`,
  ].join("\n");
}

/** Create the agent's tools on top of an inbox backend (Gmail or the sample inbox). */
export function buildTools(backend) {
  const searchEmails = tool(
    async ({ query, max_results }) => {
      const n = Math.max(1, Math.min(max_results ?? 10, 25));
      const results = await backend.search(query, n);
      if (results.length === 0) return `No emails matched: ${query}`;
      return results.map(formatSummary).join("\n\n");
    },
    {
      name: "search_emails",
      description:
        "Search the inbox using Gmail search syntax. Returns id, sender, subject, date and a " +
        "short snippet for each matching email, newest first.",
      schema: z.object({
        query: z.string().describe("Gmail search query, e.g. 'from:amazon newer_than:30d' or 'invoice has:attachment'"),
        max_results: z.number().int().optional().describe("How many emails to return (1-25, default 10)"),
      }),
    }
  );

  const readEmail = tool(
    async ({ message_id }) => {
      const m = await backend.read(message_id);
      if (!m) return `No email with id ${message_id}`;
      let body = m.body || "";
      if (body.length > MAX_BODY_CHARS) body = body.slice(0, MAX_BODY_CHARS) + "\n...[truncated]";
      const attachments = m.attachments?.length ? m.attachments.join(", ") : "none";
      return `from: ${m.from}\nto: ${m.to}\nsubject: ${m.subject}\ndate: ${m.date}\nattachments: ${attachments}\n\n${body}`;
    },
    {
      name: "read_email",
      description: "Read the full text of one email, using an id from search_emails results.",
      schema: z.object({
        message_id: z.string().describe("The id of the email, from search_emails results"),
      }),
    }
  );

  return [searchEmails, readEmail];
}

/** Build the agent. `model` can be any LangChain chat model; by default Gemini. */
export function makeAgent({ backend, apiKey, modelName, model }) {
  const llm =
    model ??
    new ChatGoogleGenerativeAI({ model: modelName, apiKey, maxRetries: 2 });
  return createAgent({
    model: llm,
    tools: buildTools(backend),
    systemPrompt: SYSTEM_PROMPT.replace("{today}", new Date().toISOString().slice(0, 10)),
    checkpointer: new MemorySaver(), // remembers the conversation, so follow-ups work
  });
}

/** Describe a tool call, e.g. search_emails(query="invoice"). */
export function describeToolCall(call) {
  const args = Object.entries(call.args || {})
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ");
  return `${call.name}(${args})`;
}

function messageText(msg) {
  if (typeof msg.text === "string") return msg.text;
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content.filter((p) => p.type === "text").map((p) => p.text).join("");
  }
  return "";
}

/**
 * Ask a question. Streams progress so the page can show each search as it happens.
 * onToolCall(text) is called for every tool call; returns the final answer text.
 */
export async function ask(agent, question, { threadId, onToolCall, signal }) {
  const stream = await agent.stream(
    { messages: [{ role: "user", content: question }] },
    { configurable: { thread_id: threadId }, streamMode: "updates", signal }
  );
  let answer = "";
  for await (const update of stream) {
    for (const nodeOutput of Object.values(update)) {
      for (const msg of nodeOutput?.messages ?? []) {
        const calls = msg.tool_calls ?? [];
        if (calls.length) calls.forEach((c) => onToolCall?.(describeToolCall(c)));
        else if (msg.type === "ai" || msg._getType?.() === "ai") answer = messageText(msg) || answer;
      }
    }
  }
  return answer || "(No answer came back. Try rephrasing your question.)";
}
