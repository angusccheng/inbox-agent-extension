// Finds unread emails sent directly to you by real people. Gmail only, no AI.
// Also used by the background badge check, so nothing here may use the page (DOM).

import { googleFetch } from "../../shared/auth.js";
import { mapLimit } from "../../shared/concurrency.js";
import { SampleBackend } from "../../shared/sample-inbox.js";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

// Unread, in the inbox, addressed to you, from the last 30 days, skipping Gmail's
// Promotions / Social / Updates / Forums tabs.
export const DIRECT_UNREAD_QUERY =
  "is:unread in:inbox to:me newer_than:30d -category:promotions -category:social -category:updates -category:forums";

const MAX_EMAILS = 25;

// Senders that are almost always machines, not people.
const AUTOMATED_SENDER =
  /(no-?reply|do-?not-?reply|notifications?@|notify@|mailer-daemon|newsletter|alerts?@|updates?@|marketing@|news@|digest@|careers?@|recruiting@|talent@|jobs?@|applications?@|ta@|hr@|@[a-z0-9.-]*(myworkday|greenhouse|lever\.co|smartrecruiters|icims|taleo|successfactors|jobvite|workable|ashbyhq|bamboohr)\.)/i;

function headersOf(msg) {
  const out = {};
  for (const h of msg.payload?.headers ?? []) out[h.name.toLowerCase()] = h.value;
  return out;
}

/** Bulk mail (newsletters, mailing lists, auto-replies) marks itself with these headers. */
function looksAutomated(h) {
  return Boolean(
    h["list-unsubscribe"] ||
      h["list-id"] ||
      /bulk|list|junk/i.test(h["precedence"] ?? "") ||
      (h["auto-submitted"] && h["auto-submitted"] !== "no") ||
      AUTOMATED_SENDER.test(h["from"] ?? "")
  );
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/**
 * Unread emails where you're on the To line (not only CC'd), from real people.
 * Returns [{ id, from, subject, date, snippet }], newest first.
 */
export async function findDirectUnread(settings, { interactive = true } = {}) {
  if (settings.useSample) return new SampleBackend().directUnread();

  const get = (path) => googleFetch(settings.clientId, API + path, {}, { interactive });
  const me = (await get("/profile")).emailAddress.toLowerCase();

  const params = new URLSearchParams({ q: DIRECT_UNREAD_QUERY, maxResults: String(MAX_EMAILS) });
  const refs = (await get(`/messages?${params}`)).messages ?? [];

  const headerNames = ["From", "To", "Cc", "Subject", "Date", "List-Unsubscribe", "List-Id", "Precedence", "Auto-Submitted"];
  const query = "format=metadata&" + headerNames.map((n) => `metadataHeaders=${n}`).join("&");
  const msgs = await mapLimit(refs, 5, (r) => get(`/messages/${r.id}?${query}`));

  return msgs
    .map((msg) => ({ msg, h: headersOf(msg) }))
    .filter(({ h }) => (h.to ?? "").toLowerCase().includes(me) && !looksAutomated(h))
    .map(({ msg, h }) => ({
      id: msg.id,
      from: h.from ?? "",
      subject: h.subject ?? "(no subject)",
      date: h.date ?? "",
      snippet: decodeEntities(msg.snippet ?? ""),
    }));
}

/** Link that opens an email in Gmail. */
export function gmailLink(id) {
  return `https://mail.google.com/mail/u/0/#all/${id}`;
}
