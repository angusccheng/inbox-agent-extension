// Remembers Gemini's verdict for each email, so it never checks the same email twice.
// Stored in chrome.storage.local as { [messageId]: { needsReply, reason, urgency, checkedAt } }.
// No DOM here: the background badge check uses it too.

const KEY = "repliesChecked";
const LAST_RUN_KEY = "repliesLastRun";
const DISMISSED_KEY = "repliesDismissed";

export async function loadVerdicts() {
  return (await chrome.storage.local.get(KEY))[KEY] ?? {};
}

/** Save verdicts, keeping only emails that are still unread (the rest were handled). */
export async function saveVerdicts(verdicts, stillUnreadIds) {
  const keep = {};
  for (const id of stillUnreadIds) if (verdicts[id]) keep[id] = verdicts[id];
  await chrome.storage.local.set({ [KEY]: keep, [LAST_RUN_KEY]: Date.now() });

  // Dismissals only matter for emails still in the "waiting on you" list — once an email
  // drops out of it (replied to, or no longer unread), forget it so the set doesn't grow forever.
  const dismissed = await loadDismissed();
  const prunedDismissed = {};
  for (const id of stillUnreadIds) if (dismissed[id]) prunedDismissed[id] = true;
  await chrome.storage.local.set({ [DISMISSED_KEY]: prunedDismissed });
}

export async function lastRun() {
  return (await chrome.storage.local.get(LAST_RUN_KEY))[LAST_RUN_KEY] ?? 0;
}

/** Message ids the user has already checked off as "replied". */
export async function loadDismissed() {
  return (await chrome.storage.local.get(DISMISSED_KEY))[DISMISSED_KEY] ?? {};
}

export async function dismissReply(messageId) {
  const dismissed = await loadDismissed();
  dismissed[messageId] = true;
  await chrome.storage.local.set({ [DISMISSED_KEY]: dismissed });
}
