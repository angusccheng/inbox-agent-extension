// Scans the inbox for job-application emails since the last sync and updates matching rows in
// the tracker sheet. Written as plain async functions (not a LangGraph graph) — the fan-out here
// is simple enough with a manual concurrency cap, same ~3-at-a-time limit the Replies tab uses to
// stay within Gemini's free tier.
//
// Status only moves forward, judged by each row's Status-cell COLOR (not its text, which is
// freeform notes) against this rank order:
//   pending (yellow, 0) < interview_invite (cyan, 1) < waiting_results (purple, 2)
//   < offer / rejection (terminal, 3)
// A row already at rank 3 is never touched again. An unrecognized color is treated as pending.
// Anything ambiguous (low confidence, no matching row, several matching rows, or a would-be
// backward move) goes to the review list instead of being written.

import { googleFetch } from "../../shared/auth.js";
import { mapLimit } from "../../shared/concurrency.js";
import { UserError, findUserError } from "../../shared/errors.js";
import { GMAIL_API, decodeEntities, extractBody, headersOf } from "../../shared/gmail.js";
import { companiesMatch } from "./match.js";
import { loadTracker } from "./sheet.js";
import * as z from "zod";

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const LAST_SYNC_KEY = "jobsSyncLastRun";
const VERDICTS_KEY = "jobsSyncVerdicts"; // { [messageId]: classification + handled: true once acted on }
const REVIEW_KEY = "jobsSyncReview"; // [{ messageId, subject, from, date, company, category, reason }]
const MAX_BODY_CHARS = 3000;
const MAX_FAILURES_IN_A_ROW = 5;
const OVERLAP_MS = 3_600_000; // look back an extra hour, for emails Gmail was slow to index
const MAX_PARALLEL = 3;
const DEFAULT_LOOKBACK_DAYS = 60;

const SEARCH_TERMS = [
  '"thank you for applying"', '"application received"', '"we have received your application"',
  '"next steps"', '"move forward"', '"online assessment"', '"assessment"', '"interview"',
  '"unfortunately"', '"not moving forward"', '"regret to inform"', '"offer"',
  '"congratulations"', '"reviewing your"', '"under review"',
];

export async function lastSyncRun() {
  return (await chrome.storage.local.get(LAST_SYNC_KEY))[LAST_SYNC_KEY] ?? 0;
}

async function loadVerdicts() {
  return (await chrome.storage.local.get(VERDICTS_KEY))[VERDICTS_KEY] ?? {};
}
async function saveVerdicts(v) {
  await chrome.storage.local.set({ [VERDICTS_KEY]: v });
}

export async function loadReview() {
  return (await chrome.storage.local.get(REVIEW_KEY))[REVIEW_KEY] ?? [];
}
async function saveReview(list) {
  await chrome.storage.local.set({ [REVIEW_KEY]: list });
}
export async function dismissReview(messageId) {
  await saveReview((await loadReview()).filter((r) => r.messageId !== messageId));
}

/**
 * The start of the email's body as plain text. Links and invisible filler are dropped first, so
 * the limit is spent on real words. Very short bodies ("view this in a browser") get Gmail's
 * preview text too.
 */
function bodyText(msg) {
  const body = extractBody(msg.payload)
    .body.replace(/https?:\/\/\S+/g, " ")
    .replace(/[\u00AD\u034F\u200B-\u200F\u2060\uFEFF]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  const text = body.length < 200 ? `${decodeEntities(msg.snippet ?? "")}\n${body}`.trim() : body;
  return text.slice(0, MAX_BODY_CHARS);
}

/** Ids of every matching email since then (all pages), oldest first. */
async function findCandidateIds(settings, sinceMs) {
  const query = `in:inbox after:${Math.floor(sinceMs / 1000)} (${SEARCH_TERMS.join(" OR ")}) -category:promotions -category:social`;
  const ids = [];
  let pageToken;
  do {
    const params = new URLSearchParams({ q: query, maxResults: "500" });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await googleFetch(settings.clientId, `${GMAIL_API}/messages?${params}`, {});
    ids.push(...(page.messages ?? []).map((m) => m.id));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return ids.reverse(); // Gmail lists newest first
}

async function readEmail(settings, id) {
  const msg = await googleFetch(settings.clientId, `${GMAIL_API}/messages/${id}?format=full`, {});
  const h = headersOf(msg);
  return { id, from: h.from ?? "", subject: h.subject ?? "", date: h.date ?? "", receivedMs: Number(msg.internalDate), body: bodyText(msg) };
}

const Classification = z.object({
  isJobRelated: z.boolean().describe("True if this is about a job application the user submitted."),
  company: z.string().optional().describe("The hiring company's name, if identifiable."),
  category: z
    .enum(["confirmation", "interview_invite", "waiting_results", "offer", "rejection", "other"])
    .describe(
      "confirmation = application received; interview_invite = invited to an interview or asked to take an " +
        "assessment/OA; waiting_results = thanks for completing an interview/assessment, we're reviewing it; " +
        "offer = a job offer; rejection = not moving forward; other = anything else."
    ),
  confidence: z.enum(["high", "low"]).describe("low if you're guessing at the company or category."),
});

async function classifyEmail(model, email) {
  const classifier = model.withStructuredOutput(Classification, { name: "job_email_classification", method: "jsonSchema" });
  return classifier.invoke([
    [
      "system",
      "You read one email and decide if it's about a job application the user submitted, which company it's " +
        "from, and what stage it reflects.",
    ],
    ["human", `From: ${email.from}\nSubject: ${email.subject}\n\n${email.body}`],
  ]);
}

const COLOR = {
  pending: { red: 1, green: 0.8980392, blue: 0.6 },
  interview_invite: { red: 0.6, green: 1, blue: 1 },
  waiting_results: { red: 0.6, green: 0, blue: 1 },
  offer: { red: 0.7137, green: 0.8431, blue: 0.6588 },
  rejection: { red: 0.91764706, green: 0.6, blue: 0.6 },
};
const RANK = { pending: 0, confirmation: 0, interview_invite: 1, waiting_results: 2, offer: 3, rejection: 3 };
export const LABEL = { pending: "Applied", interview_invite: "Interview", waiting_results: "Waiting on results", offer: "Offer", rejection: "Rejected" };

function colorKeyOf(color) {
  if (!color) return "pending";
  const near = (a, b) => Math.abs(a - b) < 0.02;
  for (const [key, c] of Object.entries(COLOR)) {
    if (near(color.red ?? 0, c.red) && near(color.green ?? 0, c.green) && near(color.blue ?? 0, c.blue)) return key;
  }
  return "pending"; // an unrecognized color (a manual note's own highlight) = treat as the "applied" tier
}

/** Each row's Status-cell color, to know its real current stage (the text next to it is freeform). */
export async function loadStatusColors(settings, tracker) {
  const statusCol = tracker.headers.findIndex((h) => /status/i.test(h));
  if (statusCol < 0 || !tracker.rows.length) return [];
  const colLetter = String.fromCharCode(65 + statusCol);
  const range = `'${tracker.title.replace(/'/g, "''")}'!${colLetter}2:${colLetter}${tracker.rows.length + 1}`;
  const data = await googleFetch(
    settings.clientId,
    `${SHEETS_API}/${tracker.spreadsheetId}?ranges=${encodeURIComponent(range)}&fields=sheets.data.rowData.values.userEnteredFormat.backgroundColor`,
    {}
  );
  const rowData = data.sheets?.[0]?.data?.[0]?.rowData ?? [];
  return rowData.map((r) => colorKeyOf(r.values?.[0]?.userEnteredFormat?.backgroundColor));
}

async function writeStatus(settings, tracker, rowIndex0, category) {
  const statusCol = tracker.headers.findIndex((h) => /status/i.test(h));
  if (statusCol < 0) return;
  await googleFetch(settings.clientId, `${SHEETS_API}/${tracker.spreadsheetId}:batchUpdate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [
        {
          updateCells: {
            range: {
              sheetId: tracker.sheetId,
              startRowIndex: rowIndex0 + 1,
              endRowIndex: rowIndex0 + 2,
              startColumnIndex: statusCol,
              endColumnIndex: statusCol + 1,
            },
            rows: [{ values: [{ userEnteredValue: { stringValue: LABEL[category] }, userEnteredFormat: { backgroundColor: COLOR[category] } }] }],
            fields: "userEnteredValue,userEnteredFormat.backgroundColor",
          },
        },
      ],
    }),
  });
}

/**
 * Runs one sync pass. Returns { updatedCount, changes: [{ company, from, to }], reviewCount,
 * failedCount, lastError }. failedCount emails couldn't be read or classified; the last-sync time
 * stays before them, so the next sync picks them up again.
 */
export async function syncFromInbox(settings, model, onProgress = () => {}) {
  requireNameColumn(await loadTracker(settings)); // fail early, before reading any email

  const startedAt = Date.now();
  const since = (await lastSyncRun()) || startedAt - DEFAULT_LOOKBACK_DAYS * 86_400_000;
  const ids = await findCandidateIds(settings, since - OVERLAP_MS);
  const verdicts = await loadVerdicts();
  const todo = ids.filter((id) => !verdicts[id]?.handled);

  const emails = [];
  let retryFrom = Infinity; // when the oldest email we couldn't process arrived
  let failedCount = 0;
  let failuresInARow = 0;
  let lastError = null;
  let done = 0;
  await mapLimit(todo, MAX_PARALLEL, async (id) => {
    let email = null;
    try {
      // Many failures in a row means something is down or out of quota: leave the rest for next time.
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) throw lastError;
      email = await readEmail(settings, id);
      if (!verdicts[id]) {
        verdicts[id] = await classifyEmail(model, email);
        await saveVerdicts(verdicts); // as we go, so closing the panel doesn't waste Gemini calls
      }
      emails.push(email);
      failuresInARow = 0;
    } catch (err) {
      if (findUserError(err)) throw err; // e.g. signed out: stop and show how to fix it
      failedCount++;
      failuresInARow++;
      lastError = err;
      retryFrom = Math.min(retryFrom, email?.receivedMs || since);
    }
    onProgress(++done, todo.length);
  });
  emails.sort((a, b) => a.receivedMs - b.receivedMs); // apply stages in the order they happened

  // Reload the sheet: reading the emails can take minutes, and rows may have moved since.
  const tracker = await loadTracker(settings);
  const nameCol = requireNameColumn(tracker);
  const statusColors = await loadStatusColors(settings, tracker);
  const review = await loadReview();
  const reviewIds = new Set(review.map((r) => r.messageId));
  const changes = [];

  async function applyVerdict(email, verdict) {
    // Confirmations never change anything (blank/pending already represents that state), so
    // there's nothing for the user to act on — skip them entirely, not just when matched.
    if (!verdict.isJobRelated || verdict.category === "other" || verdict.category === "confirmation") return;
    if (reviewIds.has(email.id)) return; // already flagged — don't re-flag until dismissed

    const flag = (reason) =>
      review.push({ messageId: email.id, subject: email.subject, from: email.from, date: email.date, company: verdict.company, category: verdict.category, reason });

    if (verdict.confidence === "low" || !verdict.company) return flag("Low confidence");
    const matches = tracker.rows.map((row, i) => ({ row, i })).filter(({ row }) => companiesMatch(row[nameCol], verdict.company));
    if (matches.length === 0) return flag("No matching row — possible new application");
    if (matches.length > 1) return flag(`${matches.length} rows match "${verdict.company}"`);

    const { i } = matches[0];
    const prevKey = statusColors[i] ?? "pending";
    if (RANK[prevKey] >= 3) return; // terminal (rejected/offer) — never overwritten
    if (verdict.category === prevKey) return; // already reflects this stage
    if (RANK[verdict.category] < RANK[prevKey]) return flag(`Row is already at "${LABEL[prevKey]}"`);

    await writeStatus(settings, tracker, i, verdict.category);
    statusColors[i] = verdict.category;
    changes.push({ company: tracker.rows[i][nameCol], from: LABEL[prevKey], to: LABEL[verdict.category] });
  }

  try {
    for (const email of emails) {
      await applyVerdict(email, verdicts[email.id]);
      verdicts[email.id].handled = true;
    }
  } finally {
    // Even if a sheet write failed partway, remember what was already applied or flagged.
    await saveReview(review);
    await saveVerdicts(verdicts);
  }
  // Never move past an email that wasn't processed.
  await chrome.storage.local.set({ [LAST_SYNC_KEY]: Math.min(startedAt, retryFrom) });

  return { updatedCount: changes.length, changes, reviewCount: review.length, failedCount, lastError };
}

function requireNameColumn(tracker) {
  const nameCol = tracker.headers.findIndex((h) => /name|company/i.test(h));
  if (nameCol < 0) throw new UserError("Your tracker sheet needs a Name or Company column.");
  return nameCol;
}
