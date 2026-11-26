// The number on the toolbar icon. Gmail search only, no AI.
// Emails Gemini already checked count only if they need a reply; unchecked ones count too,
// so the number never hides something new.

import { findDirectUnread } from "./source.js";
import { loadVerdicts } from "./cache.js";

export async function updateBadge(settings, { emails, interactive = true } = {}) {
  const list = emails ?? (await findDirectUnread(settings, { interactive }));
  const verdicts = await loadVerdicts();
  const count = list.filter((e) => verdicts[e.id]?.needsReply ?? true).length;
  await chrome.action.setBadgeBackgroundColor({ color: "#d93025" });
  await chrome.action.setBadgeText({ text: count ? String(count) : "" });
  return count;
}

export async function clearBadge() {
  await chrome.action.setBadgeText({ text: "" });
}
