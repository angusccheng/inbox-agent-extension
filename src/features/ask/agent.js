// The agent: same idea as agent.py in the Python version.
// LangChain's createAgent runs the loop: model -> tool calls -> model -> ... -> answer.

import { createAgent, createMiddleware, tool, ToolMessage } from "langchain";
import * as z from "zod";
import { findUserError } from "../../shared/errors.js";
import { extractEvent } from "../calendar/extract.js";
import { listConflicts, insertEvent } from "../calendar/calendarApi.js";

const SYSTEM_PROMPT = `You are an email assistant with read-only access to the user's inbox, and the
ability to add events to their Google Calendar.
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
- You cannot send, delete, or change any email.

Adding calendar events: if the user wants something added to their calendar (an email, something
on a page, or just typed text like "dinner with Dan Friday at 7"), call propose_calendar_event
first and show the user what it found. Never call create_calendar_event until the user has
clearly confirmed that preview — if they ask for changes, call propose_calendar_event again with
the correction instead of guessing.`;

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

function userTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Create the agent's tools on top of an inbox backend (Gmail or the sample inbox). */
export function buildTools(backend, { model, settings }) {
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

  const proposeCalendarEvent = tool(
    async ({ description }) => {
      if (settings.useSample) return "Calendar isn't available while using the sample inbox. Turn that off in Settings to use your real Google Calendar.";
      const event = await extractEvent(model, { text: description, userTimeZone: userTimeZone() });
      const conflicts = await listConflicts(settings, event);
      const lines = [
        `title: ${event.title}`,
        event.allDay ? `date: ${event.start} (all day)` : `start: ${event.start}`,
        event.allDay ? null : `end: ${event.end}`,
        event.location ? `location: ${event.location}` : null,
        event.zoneNote ? `note: ${event.zoneNote}` : null,
        conflicts.length ? `conflicts: overlaps with ${conflicts.map((c) => c.summary).join(", ")}` : null,
      ].filter(Boolean);
      return (
        `Proposed event (not yet created):\n${lines.join("\n")}\n\n` +
        `Show this to the user and ask them to confirm. Only if they confirm, call create_calendar_event ` +
        `with these exact fields: title=${JSON.stringify(event.title)}, start=${JSON.stringify(event.start)}, ` +
        `end=${JSON.stringify(event.end)}, allDay=${event.allDay}, location=${JSON.stringify(event.location ?? "")}.`
      );
    },
    {
      name: "propose_calendar_event",
      description:
        "Extracts a calendar event from text (an email, a page, or what the user typed) and checks for schedule " +
        "conflicts. Always call this before create_calendar_event — it doesn't create anything yet.",
      schema: z.object({
        description: z.string().describe("The event description: what the user typed, or the relevant email/page text."),
      }),
    }
  );

  const createCalendarEvent = tool(
    async ({ title, start, end, allDay, location }) => {
      if (settings.useSample) return "Calendar isn't available while using the sample inbox.";
      await insertEvent(settings, { title, start, end, allDay, location }, userTimeZone());
      return `Added "${title}" to the calendar.`;
    },
    {
      name: "create_calendar_event",
      description:
        "Creates the calendar event. Only call this after the user has confirmed a propose_calendar_event preview, " +
        "using the exact same field values from that preview.",
      schema: z.object({
        title: z.string(),
        start: z.string().describe("YYYY-MM-DDTHH:mm:ss (or YYYY-MM-DD if allDay), local to the user's time zone."),
        end: z.string(),
        allDay: z.boolean(),
        location: z.string().optional(),
      }),
    }
  );

  return [searchEmails, readEmail, proposeCalendarEvent, createCalendarEvent];
}

/**
 * Middleware: code that runs around every tool call.
 * Setup problems (Gmail API turned off, sign-in expired) stop the agent so the panel can
 * show the fix directly. Any other tool error goes back to Gemini, which can try again
 * (for example with a different search).
 */
const surfaceSetupErrors = createMiddleware({
  name: "SurfaceSetupErrors",
  wrapToolCall: async (request, handler) => {
    try {
      return await handler(request);
    } catch (err) {
      if (findUserError(err)) throw err;
      return new ToolMessage({
        content: `Error: ${err?.message ?? err}`,
        tool_call_id: request.toolCall.id,
        name: request.toolCall.name,
        status: "error",
      });
    }
  },
});

/**
 * Build the agent. `model` is any LangChain chat model (Gemini by default, see shared/model.js).
 * `checkpointer` saves each conversation so follow-ups work, even after closing the panel.
 */
export function makeAgent({ inbox, model, checkpointer, settings }) {
  return createAgent({
    model,
    tools: buildTools(inbox, { model, settings }),
    systemPrompt: SYSTEM_PROMPT.replace("{today}", new Date().toISOString().slice(0, 10)),
    checkpointer,
    middleware: [surfaceSetupErrors],
  });
}

/** Describe a tool call, e.g. search_emails(query="invoice"). */
export function describeToolCall(call) {
  const args = Object.entries(call.args || {})
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ");
  return `${call.name}(${args})`;
}

const typeOf = (msg) => msg.type ?? msg._getType?.();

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
        else if (typeOf(msg) === "ai") answer = messageText(msg) || answer;
      }
    }
  }
  return answer || "(No answer came back. Try rephrasing your question.)";
}

/**
 * Rebuild a saved conversation for display, straight from the agent's saved state.
 * The checkpoint holds every message, so the chat history needs no separate copy.
 * Returns [{ role: "user", text }, { role: "assistant", text, steps: [...] }, ...].
 */
export async function loadTurns(agent, threadId) {
  const state = await agent.getState({ configurable: { thread_id: threadId } });
  const turns = [];
  let steps = [];
  for (const msg of state?.values?.messages ?? []) {
    const type = typeOf(msg);
    if (type === "human") {
      turns.push({ role: "user", text: messageText(msg) });
      steps = [];
    } else if (type === "ai") {
      const calls = msg.tool_calls ?? [];
      if (calls.length) steps.push(...calls.map(describeToolCall));
      else {
        turns.push({ role: "assistant", text: messageText(msg), steps });
        steps = [];
      }
    }
  }
  return turns;
}
