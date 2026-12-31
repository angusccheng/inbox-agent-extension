// Turns the tracker's "Date Applied" column into numbers for the application graph.
// Just counting: no Gemini, and no page (DOM) access, so it's easy to test.

const DAY_MS = 86_400_000;

// Older rows were typed without a year ("9/4") and are all from 2026. New rows always have one.
const YEAR_WHEN_MISSING = 2026;

// Days are whole numbers counted in UTC, so daylight saving can't shift a date.
const dayNumber = (year, month, day) => Date.UTC(year, month - 1, day) / DAY_MS;

/** A day number → Date. Format it with timeZone "UTC". */
export const dayToDate = (day) => new Date(day * DAY_MS);

/** Today in the user's own time zone. */
export function todayNumber(now = new Date()) {
  return dayNumber(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** "8/7/26", "8/7/2026", "9/4", or "2026-08-07" → day number. Anything else → null. */
export function parseDay(text) {
  const s = String(text ?? "").trim();
  let year, month, day, m;
  if ((m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?$/.exec(s))) {
    [month, day] = [Number(m[1]), Number(m[2])];
    year = m[3] ? Number(m[3]) : YEAR_WHEN_MISSING;
    if (year < 100) year += 2000;
  } else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) {
    [year, month, day] = m.slice(1).map(Number);
  } else return null;
  const n = dayNumber(year, month, day);
  const d = dayToDate(n);
  // Reject impossible dates like 2/30, which JavaScript would roll over to March.
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? n : null;
}

/**
 * Count applications per day.
 * undated = rows with a company but no readable date, or a date in the future (likely a typo).
 */
export function summarize({ headers, rows }, today = todayNumber()) {
  const nameCol = headers.findIndex((h) => /name|company/i.test(h));
  const dateCol = headers.findIndex((h) => /date/i.test(h));
  const counts = new Map();
  let total = 0, undated = 0;
  for (const row of rows) {
    const day = parseDay(row[dateCol]);
    if (day !== null && day <= today) {
      counts.set(day, (counts.get(day) ?? 0) + 1);
      total += 1;
    } else if (String(row[nameCol] ?? "").trim()) undated += 1;
  }

  let week = 0;
  for (let i = 0; i < 7; i++) week += counts.get(today - i) ?? 0;

  // A streak isn't broken until the day is over, so start from yesterday if today is empty.
  let streak = 0;
  for (let d = counts.has(today) ? today : today - 1; counts.has(d); d--) streak += 1;

  return { hasDateColumn: dateCol >= 0, counts, total, undated, week, streak };
}

/** How dark a day's square is: 0 (none) to 4 (20 or more). */
export function level(count) {
  if (!count) return 0;
  return count < 4 ? 1 : count < 10 ? 2 : count < 20 ? 3 : 4;
}
