import test from "node:test";
import assert from "node:assert/strict";
import { parseDay, summarize, level, dayToDate } from "./activity.js";

const iso = (text) => { const n = parseDay(text); return n === null ? null : dayToDate(n).toISOString().slice(0, 10); };

test("parseDay reads the tracker's date formats", () => {
  assert.equal(iso("8/7/26"), "2026-08-07");
  assert.equal(iso(" 12/31/2026 "), "2026-12-31");
  assert.equal(iso("9/4"), "2026-09-04"); // no year: 2026
  assert.equal(iso("1/2/27"), "2027-01-02");
  assert.equal(iso("2026-08-07"), "2026-08-07");
});

test("parseDay rejects blanks, text, and impossible dates", () => {
  for (const bad of ["", undefined, "soon", "2/30/26", "13/1/26", "8/7/226"]) assert.equal(parseDay(bad), null);
});

const headers = ["Name", "Role", "Date Applied", "Status"];
const tracker = (...dates) => ({ headers, rows: dates.map((d, i) => [`Co ${i}`, "SWE", d]) });

test("summarize counts days, the last 7 days, and undated rows", () => {
  const t = tracker("12/31/26", "12/31/26", "12/25/26", "12/24/26", "", "1/5/27");
  t.rows.push([], ["", "", ""]); // empty rows aren't applications
  const s = summarize(t, parseDay("12/31/26"));
  assert.equal(s.total, 4);
  assert.equal(s.counts.get(parseDay("12/31/26")), 2);
  assert.equal(s.week, 3); // 12/25 is the 7th day back; 12/24 isn't included
  assert.equal(s.undated, 2); // the blank date and the future one
});

test("a streak crosses the new year and survives a day that isn't over", () => {
  const t = tracker("12/30/26", "12/31/26", "1/1/27");
  assert.equal(summarize(t, parseDay("1/1/27")).streak, 3);
  assert.equal(summarize(t, parseDay("1/2/27")).streak, 3);
  assert.equal(summarize(t, parseDay("1/3/27")).streak, 0);
});

test("a sheet without a date column is reported, not a crash", () => {
  const s = summarize({ headers: ["Name"], rows: [["Stripe"]] }, 0);
  assert.equal(s.hasDateColumn, false);
  assert.equal(s.total, 0);
});

test("level buckets", () => assert.deepEqual([0, 1, 3, 4, 9, 10, 19, 20, 38].map(level), [0, 1, 1, 2, 2, 3, 3, 4, 4]));
