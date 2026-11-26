// Remembers Gemini's verdict for each email, so it never checks the same email twice.
// Stored in chrome.storage.local as { [messageId]: { needsReply, reason, urgency, checkedAt } }.
// No DOM here: the background badge check uses it too.

const KEY = "repliesChecked";
const LAST_RUN_KEY = "repliesLastRun";

export async function loadVerdicts() {
  return (await chrome.storage.local.get(KEY))[KEY] ?? {};
}

/** Save verdicts, keeping only emails that are still unread (the rest were handled). */
export async function saveVerdicts(verdicts, stillUnreadIds) {
  const keep = {};
  for (const id of stillUnreadIds) if (verdicts[id]) keep[id] = verdicts[id];
  await chrome.storage.local.set({ [KEY]: keep, [LAST_RUN_KEY]: Date.now() });
}

export async function lastRun() {
  return (await chrome.storage.local.get(LAST_RUN_KEY))[LAST_RUN_KEY] ?? 0;
}
