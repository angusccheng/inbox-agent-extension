// The Replies workflow as a LangGraph graph.
//
//            ┌─→ check (email 1) ─┐
//   fetch ───┼─→ check (email 2) ─┼─→ collect
//            └─→ check (email 3) ─┘
//
// - fetch:   find unread emails sent directly to you, and load earlier verdicts
// - check:   one copy runs per *new* email, in parallel (LangGraph's Send), asking Gemini
//            "does this need a reply?" and getting back structured data, not prose
// - collect: merge new and remembered verdicts, save them, and sort the list
//
// Unlike the Ask agent (where Gemini decides what to do next), the steps here are fixed;
// Gemini only answers one narrow question per email. That's what a graph is good for.

import { StateGraph, Annotation, Send, START, END } from "@langchain/langgraph";
import * as z from "zod";

const ReplyCheck = z.object({
  needsReply: z
    .boolean()
    .describe("True if the sender is waiting on a response or action from the recipient."),
  reason: z
    .string()
    .describe("One short line saying what they want, e.g. 'Asks you to review slides 8-12 before Monday'."),
  urgency: z
    .enum(["high", "normal", "low"])
    .describe("high = deadline within ~2 days or clearly time-sensitive; low = no rush."),
});

const PROMPT = `You decide whether an email needs a reply from the person who received it.
Needs a reply: direct questions, requests, invitations needing an RSVP, anything asking them to
confirm, send, decide, or do something.
Doesn't need a reply: FYIs, announcements, thank-yous, and emails where no response is expected.
Today's date is {today}. Keep the reason under 12 words, written to the recipient ("Asks you to…").`;

// The graph's shared state. `results` uses a reducer: each parallel `check` adds its
// verdict, and LangGraph combines them instead of overwriting.
const State = Annotation.Root({
  emails: Annotation(),   // unread direct emails (from fetch)
  verdicts: Annotation(), // remembered verdicts by message id (from fetch)
  results: Annotation({ reducer: (all, more) => all.concat(more), default: () => [] }),
  list: Annotation(),     // final sorted list (from collect)
});

const URGENCY_ORDER = { high: 0, normal: 1, low: 2 };

/**
 * Build the graph. Everything it touches is passed in, so it's easy to test:
 *   findEmails() → [{ id, from, subject, date, snippet }]
 *   readEmail(id) → { body } | null
 *   loadVerdicts() / saveVerdicts(verdicts, ids)
 *   model: any LangChain chat model
 */
export function buildRepliesGraph({ model, findEmails, readEmail, loadVerdicts, saveVerdicts }) {
  const checker = model.withStructuredOutput(ReplyCheck, { name: "reply_check", method: "jsonSchema" });
  const prompt = PROMPT.replace("{today}", new Date().toDateString());

  async function fetch() {
    const [emails, verdicts] = await Promise.all([findEmails(), loadVerdicts()]);
    return { emails, verdicts };
  }

  // Fan out: one `check` per email that hasn't been checked before.
  function fanOut(state) {
    const fresh = state.emails.filter((e) => !state.verdicts[e.id]);
    return fresh.length ? fresh.map((email) => new Send("check", { email })) : "collect";
  }

  // Runs once per email, in parallel. Receives just { email } from Send.
  async function check({ email }) {
    try {
      const full = await readEmail(email.id);
      const body = (full?.body || email.snippet || "").slice(0, 3000);
      const verdict = await checker.invoke([
        ["system", prompt],
        ["human", `From: ${email.from}\nSubject: ${email.subject}\nDate: ${email.date}\n\n${body}`],
      ]);
      return { results: [{ id: email.id, ...verdict, checkedAt: Date.now() }] };
    } catch (err) {
      // One email failing shouldn't sink the rest; it shows as "couldn't check".
      return { results: [{ id: email.id, error: String(err?.message ?? err) }] };
    }
  }

  async function collect(state) {
    const verdicts = { ...state.verdicts };
    for (const r of state.results) if (!r.error) verdicts[r.id] = r;
    await saveVerdicts(verdicts, state.emails.map((e) => e.id));

    const errors = Object.fromEntries(state.results.filter((r) => r.error).map((r) => [r.id, r.error]));
    const list = state.emails.map((email) => ({
      email,
      verdict: verdicts[email.id] ?? null,
      error: errors[email.id] ?? null,
    }));
    // Needs a reply first (most urgent first), then couldn't-check, then no reply needed.
    const rank = (x) => (x.verdict?.needsReply ? URGENCY_ORDER[x.verdict.urgency] ?? 1 : x.error ? 3 : 4);
    list.sort((a, b) => rank(a) - rank(b));
    return { list };
  }

  return new StateGraph(State)
    .addNode("fetch", fetch)
    .addNode("check", check)
    .addNode("collect", collect)
    .addEdge(START, "fetch")
    .addConditionalEdges("fetch", fanOut, ["check", "collect"])
    .addEdge("check", "collect")
    .addEdge("collect", END)
    .compile();
}
