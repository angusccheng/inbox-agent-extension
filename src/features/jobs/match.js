// Decides whether two company names, or two job titles, mean the same thing even when they're
// worded differently. Shared by "Add this job", "Check tracker", and "Sync from inbox".
// Pure functions with no imports. Tests: match.test.js (run `npm test`).

/**
 * Normalizes a company name for matching: strips legal suffixes (Inc, LLC, Corp...) and
 * punctuation, so "Applied Materials, Inc." and "Applied Materials" line up.
 */
export function normCompany(s) {
  return (s ?? "")
    .toLowerCase()
    .replace(/\.com\b/g, "")
    .replace(/[.,'’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(inc|llc|corp|corporation|co|ltd|company)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Same company, allowing one name to be a shorter form of the other ("Applied" / "Applied
 * Materials"; min 3 chars, to avoid noise). Whole words only, so "Meta" isn't "Metabase".
 */
export function companiesMatch(a, b) {
  const na = normCompany(a);
  const nb = normCompany(b);
  if (!na || !nb) return false;
  if (na.replace(/ /g, "") === nb.replace(/ /g, "")) return true; // "Scale AI" / "ScaleAI"
  const [shorter, longer] = na.length <= nb.length ? [na, nb] : [nb, na];
  return shorter.length >= 3 && ` ${longer} `.includes(` ${shorter} `);
}

// Different spellings of the same thing, rewritten to one form before comparing words.
const REWRITES = [
  [/\bfront end\b/g, "frontend"],
  [/\bback end\b/g, "backend"],
  [/\bfull stack\b/g, "fullstack"],
  [/\bco op\b/g, "intern"],
  [/\b(new|recent|university|college) (grad|graduate)s?\b|\bearly career\b|\bentry level\b/g, "grad"],
  [/\b(full|part) time\b/g, " "],
  [/\bswe\b/g, "software engineer"],
  [/\bsde\b/g, "software development engineer"],
  [/\bml\b/g, "machine learning"],
];
const SAME_WORD = {
  internship: "intern", interns: "intern", internships: "intern", coop: "intern",
  graduate: "grad", graduates: "grad", grads: "grad",
  engineering: "engineer", engineers: "engineer", eng: "engineer",
  developer: "development", developers: "development", dev: "development",
  scientist: "science", scientists: "science",
  sr: "senior", jr: "junior", mgr: "manager",
  i: "1", ii: "2", iii: "3", iv: "4",
};
// Words that say who the job is for. These must agree: an internship isn't the full-time job.
const LEVELS = new Set(["intern", "grad", "junior", "senior", "staff", "principal", "lead", "phd", "1", "2", "3", "4"]);
const IGNORED = new Set([
  "summer", "fall", "autumn", "winter", "spring", "season", // seasons (years are dropped below)
  "a", "an", "and", "at", "for", "in", "of", "or", "the", "to", "with",
  "job", "position", "role", "opportunity", "program", "remote", "hybrid", "onsite", "bs", "ms",
]);

/** Splits a job title into { levels, words }, ignoring punctuation, seasons, years, and job numbers. */
function roleParts(s) {
  let text = (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();
  for (const [pattern, replacement] of REWRITES) text = text.replace(pattern, replacement);
  const levels = new Set();
  const words = new Set();
  for (const raw of text.split(" ")) {
    const word = Object.hasOwn(SAME_WORD, raw) ? SAME_WORD[raw] : raw;
    if (!word || IGNORED.has(word) || /^[a-z]*\d{3,}$/.test(word)) continue;
    (LEVELS.has(word) ? levels : words).add(word);
  }
  return { levels, words };
}

/**
 * Same role: the level (intern, new grad, senior...) agrees, and most of the remaining words are
 * shared. "Software Engineer Intern - Summer 2027" matches "SWE Intern", but not "Data Science
 * Intern" (different words) or "Software Engineer" (different level).
 */
export function rolesMatch(a, b) {
  const ra = roleParts(a);
  const rb = roleParts(b);
  if (ra.levels.size !== rb.levels.size || [...ra.levels].some((l) => !rb.levels.has(l))) return false;
  if (!ra.words.size && !rb.words.size) return ra.levels.size > 0; // e.g. "Intern" / "Internship 2027"
  const shared = [...ra.words].filter((w) => rb.words.has(w)).length;
  const total = ra.words.size + rb.words.size - shared;
  return shared / total > 0.5;
}
