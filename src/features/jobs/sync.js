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
import { loadTracker } from "./sheet.js";
import * as z from "zod";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const LAST_SYNC_KEY = "jobsSyncLastRun";
const VERDICTS_KEY = "jobsSyncVerdicts"; // { [messageId]: classification }
const REVIEW_KEY = "jobsSyncReview"; // [{ messageId, subject, from, date, company, category, reason }]
const MAX_EMAILS = 40;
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

function headersOf(msg) {
  const out = {};
  for (const h of msg.payload?.headers ?? []) out[h.name.toLowerCase()] = h.value;
  return out;
}
function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/**
 * Normalizes a company name for matching: strips legal suffixes (Inc, LLC, Corp...) and
 * punctuation, so "Applied Materials, Inc." and "Applied Materials" line up.
 */
function normCompany(s) {
  return (s ?? "")
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\b(inc|llc|corp|corporation|co|ltd|company)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Same company, allowing one name to be a shorter form of the other (min 3 chars, to avoid noise). */
function companiesMatch(a, b) {
  const na = normCompany(a);
  const nb = normCompany(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [shorter, longer] = na.length <= nb.length ? [na, nb] : [nb, na];
  return shorter.length >= 3 && longer.includes(shorter);
}

async function findCandidateEmails(settings, sinceMs) {
  const get = (path) => googleFetch(settings.clientId, GMAIL_API + path, {});
  const days = Math.max(1, Math.ceil((Date.now() - sinceMs) / 86_400_000)) || DEFAULT_LOOKBACK_DAYS;
  const query = `in:inbox newer_than:${days}d (${SEARCH_TERMS.join(" OR ")}) -category:promotions -category:social`;
  const params = new URLSearchParams({ q: query, maxResults: String(MAX_EMAILS) });
  const refs = (await get(`/messages?${params}`)).messages ?? [];
  const headerNames = ["From", "Subject", "Date"];
  const hq = "format=metadata&" + headerNames.map((n) => `metadataHeaders=${n}`).join("&");
  const msgs = await mapLimit(refs, MAX_PARALLEL, (r) => get(`/messages/${r.id}?${hq}`));
  return msgs.map((msg) => {
    const h = headersOf(msg);
    return { id: msg.id, from: h.from ?? "", subject: h.subject ?? "", date: h.date ?? "", snippet: decodeEntities(msg.snippet ?? "") };
  });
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
    ["human", `From: ${email.from}\nSubject: ${email.subject}\n\n${email.snippet}`],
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
const LABEL = { pending: "Applied", interview_invite: "Interview", waiting_results: "Waiting on results", offer: "Offer", rejection: "Rejected" };

function colorKeyOf(color) {
  if (!color) return "pending";
  const near = (a, b) => Math.abs(a - b) < 0.02;
  for (const [key, c] of Object.entries(COLOR)) {
    if (near(color.red ?? 0, c.red) && near(color.green ?? 0, c.green) && near(color.blue ?? 0, c.blue)) return key;
  }
  return "pending"; // an unrecognized color (a manual note's own highlight) = treat as the "applied" tier
}

/** Each row's Status-cell color, to know its real current stage (the text next to it is freeform). */
async function loadStatusColors(settings, tracker) {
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
 * Runs one sync pass. Returns { updatedCount, changes: [{ company, from, to }], reviewCount }.
 */
export async function syncFromInbox(settings, model) {
  const tracker = await loadTracker(settings);
  const nameCol = tracker.headers.findIndex((h) => /name|company/i.test(h));
  if (nameCol < 0) throw new Error("Tracker sheet needs a Name/Company column.");

  const since = await lastSyncRun();
  const emails = await findCandidateEmails(settings, since || Date.now() - DEFAULT_LOOKBACK_DAYS * 86_400_000);
  const verdicts = await loadVerdicts();
  const fresh = emails.filter((e) => !verdicts[e.id]);

  const classified = await mapLimit(fresh, MAX_PARALLEL, async (email) => {
    try {
      return { email, verdict: await classifyEmail(model, email) };
    } catch {
      return { email, verdict: null };
    }
  });
  for (const { email, verdict } of classified) if (verdict) verdicts[email.id] = verdict;
  await saveVerdicts(verdicts);

  const statusColors = await loadStatusColors(settings, tracker);
  const review = await loadReview();
  const reviewIds = new Set(review.map((r) => r.messageId));
  const changes = [];

  for (const email of emails) {
    const verdict = verdicts[email.id];
    // Confirmations never change anything (blank/pending already represents that state), so
    // there's nothing for the user to act on — skip them entirely, not just when matched.
    if (!verdict || !verdict.isJobRelated || verdict.category === "other" || verdict.category === "confirmation") continue;
    if (reviewIds.has(email.id)) continue; // already flagged — don't re-flag until dismissed

    const flag = (reason) =>
      review.push({ messageId: email.id, subject: email.subject, from: email.from, date: email.date, company: verdict.company, category: verdict.category, reason });

    if (verdict.confidence === "low" || !verdict.company) {
      flag("Low confidence");
      continue;
    }
    const matches = tracker.rows.map((row, i) => ({ row, i })).filter(({ row }) => companiesMatch(row[nameCol], verdict.company));
    if (matches.length === 0) {
      flag("No matching row — possible new application");
      continue;
    }
    if (matches.length > 1) {
      flag(`${matches.length} rows match "${verdict.company}"`);
      continue;
    }

    const { i } = matches[0];
    const prevKey = statusColors[i] ?? "pending";
    if ((RANK[prevKey] ?? 0) >= 3) continue; // terminal (rejected/offer) — never overwritten
    if (verdict.category === prevKey) continue; // already reflects this stage

    await writeStatus(settings, tracker, i, verdict.category);
    statusColors[i] = verdict.category;
    changes.push({ company: tracker.rows[i][nameCol], from: LABEL[prevKey] ?? prevKey, to: LABEL[verdict.category] });
  }

  await saveReview(review);
  await chrome.storage.local.set({ [LAST_SYNC_KEY]: Date.now() });

  return { updatedCount: changes.length, changes, reviewCount: review.length };
}
