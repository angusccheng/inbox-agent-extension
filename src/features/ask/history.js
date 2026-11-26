// The list of saved chats (titles and dates). The conversations themselves live in the
// LangGraph checkpointer (shared/checkpointer.js); this is just the table of contents.

const INDEX_KEY = "askChats";     // [{ id, title, updatedAt }], newest first
const LAST_KEY = "askLastChatId"; // the chat to reopen when the panel opens
export const MAX_CHATS = 50;

export async function listChats() {
  return (await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY] ?? [];
}

async function writeIndex(chats) {
  await chrome.storage.local.set({ [INDEX_KEY]: chats });
}

export async function getLastChatId() {
  return (await chrome.storage.local.get(LAST_KEY))[LAST_KEY] ?? null;
}

export async function setLastChatId(id) {
  await chrome.storage.local.set({ [LAST_KEY]: id });
}

/**
 * Record activity in a chat: adds it to the list (titled with its first question) or
 * moves it to the top. Returns the ids of old chats dropped past MAX_CHATS, so their
 * saved conversations can be deleted too.
 */
export async function touchChat(id, firstQuestion) {
  const chats = await listChats();
  const existing = chats.find((c) => c.id === id);
  const rest = chats.filter((c) => c.id !== id);
  const title = existing?.title ?? shorten(firstQuestion);
  const updated = [{ id, title, updatedAt: Date.now() }, ...rest];
  const dropped = updated.slice(MAX_CHATS).map((c) => c.id);
  await writeIndex(updated.slice(0, MAX_CHATS));
  return dropped;
}

export async function removeChat(id) {
  await writeIndex((await listChats()).filter((c) => c.id !== id));
  if ((await getLastChatId()) === id) await chrome.storage.local.remove(LAST_KEY);
}

export async function removeAllChats() {
  const ids = (await listChats()).map((c) => c.id);
  await chrome.storage.local.remove([INDEX_KEY, LAST_KEY]);
  return ids;
}

function shorten(text) {
  const t = (text || "New chat").replace(/\s+/g, " ").trim();
  return t.length > 60 ? t.slice(0, 57) + "…" : t;
}

/** "Today", "Yesterday", or a short date like "Nov 23". */
export function friendlyDate(ms) {
  const d = new Date(ms), now = new Date();
  const days = Math.round((new Date(now.toDateString()) - new Date(d.toDateString())) / 86_400_000);
  if (days === 0) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
