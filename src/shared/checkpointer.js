// A LangGraph checkpointer that survives closing the panel and restarting Chrome.
//
// LangGraph saves the agent's state (the whole conversation, including tool calls and
// results) as "checkpoints" after every step. The built-in MemorySaver keeps them in
// memory only. This class reuses MemorySaver's logic and adds two things:
//   - after every save, the conversation's checkpoints are copied to chrome.storage.local
//   - before reading a conversation, its checkpoints are loaded back from storage
// Each conversation ("thread") is stored under its own key: "lgthread:<thread id>".
// Only the newest checkpoint per conversation is kept (see #prune), which means no
// "time travel" to earlier steps; this app doesn't use that.

import { MemorySaver } from "@langchain/langgraph";

const PREFIX = "lgthread:";
const decoder = new TextDecoder();

// MemorySaver stores checkpoints as JSON bytes (Uint8Array). Chrome storage needs plain
// JSON, so bytes become strings here. MemorySaver reads strings back just as well.
const toText = (v) => (v instanceof Uint8Array ? decoder.decode(v) : v);

function nullProto(obj) {
  return Object.assign(Object.create(null), obj);
}

export class ChromeStorageSaver extends MemorySaver {
  #loading = new Map(); // thread id → promise that resolves once it's loaded
  #saving = Promise.resolve();

  #ensureLoaded(threadId) {
    if (!threadId) return Promise.resolve();
    if (!this.#loading.has(threadId)) this.#loading.set(threadId, this.#load(threadId));
    return this.#loading.get(threadId);
  }

  async #load(threadId) {
    const key = PREFIX + threadId;
    const saved = (await chrome.storage.local.get(key))[key];
    if (!saved) return;
    const namespaces = Object.create(null);
    for (const [ns, checkpoints] of Object.entries(saved.storage ?? {})) namespaces[ns] = nullProto(checkpoints);
    this.storage[threadId] = namespaces;
    for (const [k, v] of Object.entries(saved.writes ?? {})) this.writes[k] = nullProto(v);
  }

  // LangGraph saves a checkpoint after every step, and each one holds the whole
  // conversation so far. Only the newest is needed to continue a chat, so older ones
  // (and their pending writes) are dropped. This keeps a chat around 10x smaller.
  #prune(threadId) {
    const keep = {}; // namespace → newest checkpoint id
    for (const [ns, checkpoints] of Object.entries(this.storage[threadId] ?? {})) {
      const ids = Object.keys(checkpoints).sort();
      keep[ns] = ids.at(-1);
      for (const id of ids.slice(0, -1)) delete checkpoints[id];
    }
    for (const k of Object.keys(this.writes)) {
      const [tid, ns, checkpointId] = JSON.parse(k);
      if (tid === threadId && keep[ns ?? ""] !== checkpointId) delete this.writes[k];
    }
  }

  #persist(threadId) {
    this.#prune(threadId);
    const storage = {};
    for (const [ns, checkpoints] of Object.entries(this.storage[threadId] ?? {})) {
      storage[ns] = {};
      for (const [id, [cp, meta, parent]] of Object.entries(checkpoints)) {
        storage[ns][id] = [toText(cp), toText(meta), parent];
      }
    }
    const writes = {};
    for (const [k, records] of Object.entries(this.writes)) {
      if (JSON.parse(k)[0] !== threadId) continue;
      writes[k] = {};
      for (const [inner, [taskId, channel, value, path]] of Object.entries(records)) {
        writes[k][inner] = [taskId, channel, toText(value), path];
      }
    }
    // Save one at a time, in order, so a slow save can't overwrite a newer one.
    this.#saving = this.#saving.then(() => chrome.storage.local.set({ [PREFIX + threadId]: { storage, writes } }));
    return this.#saving;
  }

  async getTuple(config) {
    await this.#ensureLoaded(config.configurable?.thread_id);
    return super.getTuple(config);
  }

  async *list(config, options) {
    await this.#ensureLoaded(config.configurable?.thread_id);
    yield* super.list(config, options);
  }

  async getDeltaChannelHistory(options) {
    await this.#ensureLoaded(options?.config?.configurable?.thread_id);
    return super.getDeltaChannelHistory(options);
  }

  async put(config, checkpoint, metadata, newVersions) {
    const threadId = config.configurable?.thread_id;
    await this.#ensureLoaded(threadId);
    const result = await super.put(config, checkpoint, metadata, newVersions);
    await this.#persist(threadId);
    return result;
  }

  async putWrites(config, writes, taskId, taskPath) {
    const threadId = config.configurable?.thread_id;
    await this.#ensureLoaded(threadId);
    await super.putWrites(config, writes, taskId, taskPath);
    await this.#persist(threadId);
  }

  async deleteThread(threadId) {
    await super.deleteThread(threadId);
    this.#loading.delete(threadId);
    await chrome.storage.local.remove(PREFIX + threadId);
  }
}
