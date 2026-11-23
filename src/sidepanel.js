// The side panel page: settings, chat, and wiring to the agent.

import { makeAgent, ask } from "./agent.js";
import { GmailBackend, getToken, signOut, redirectUrl } from "./gmail.js";
import { SampleBackend } from "./sample.js";

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const TIMEOUT_MS = 120_000;

const $ = (id) => document.getElementById(id);
const els = {
  chat: $("chat"), form: $("askForm"), question: $("question"), askBtn: $("askBtn"),
  settings: $("settings"), settingsBtn: $("settingsBtn"), newChatBtn: $("newChatBtn"),
  geminiKey: $("geminiKey"), modelName: $("modelName"), clientId: $("clientId"),
  useSample: $("useSample"), redirect: $("redirectUrl"), copyRedirect: $("copyRedirect"),
  saveBtn: $("saveBtn"), signInBtn: $("signInBtn"), signOutBtn: $("signOutBtn"),
  status: $("status"), mode: $("mode"),
};

let settings = {};
let agent = null;
let threadId = crypto.randomUUID();

// ---------- Settings ----------

async function loadSettings() {
  settings = await chrome.storage.local.get(["geminiKey", "modelName", "clientId", "useSample"]);
  settings.modelName ||= DEFAULT_MODEL;
  settings.useSample ??= true;
  els.geminiKey.value = settings.geminiKey ?? "";
  els.modelName.value = settings.modelName;
  els.clientId.value = settings.clientId ?? "";
  els.useSample.checked = settings.useSample;
  els.redirect.value = redirectUrl();
  updateMode();
}

async function saveSettings() {
  settings = {
    geminiKey: els.geminiKey.value.trim(),
    modelName: els.modelName.value.trim() || DEFAULT_MODEL,
    clientId: els.clientId.value.trim(),
    useSample: els.useSample.checked,
  };
  await chrome.storage.local.set(settings);
  resetChat();
  updateMode();
  setStatus("Saved.");
  if (settings.geminiKey) els.settings.hidden = true;
}

function updateMode() {
  els.mode.textContent = settings.useSample ? "Sample inbox (fake emails)" : "Your Gmail (read-only)";
}

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle("error", isError);
}

// ---------- Chat ----------

function resetChat() {
  agent = null;
  threadId = crypto.randomUUID();
  els.chat.innerHTML = "";
  showWelcome();
}

function showWelcome() {
  const div = document.createElement("div");
  div.className = "welcome";
  div.innerHTML = settings.geminiKey
    ? `Ask about your inbox. Try: <em>When's my flight?</em> · <em>What bills are due soon?</em> · <em>Anything from work I haven't read?</em>`
    : `Open <strong>Settings</strong> (⚙) and add your Gemini API key to get started.`;
  els.chat.append(div);
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Tiny markdown: **bold**, *italic*, `code`, and bullet lists. */
function renderMarkdown(text) {
  const inline = (s) =>
    escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, "$1<em>$2</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  let html = "", inList = false;
  for (const line of text.split("\n")) {
    const bullet = /^\s*[*-]\s+(.*)/.exec(line);
    if (bullet) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(bullet[1])}</li>`;
    } else {
      if (inList) { html += "</ul>"; inList = false; }
      if (line.trim()) html += `<p>${inline(line)}</p>`;
    }
  }
  if (inList) html += "</ul>";
  return html;
}

function addMessage(role) {
  els.chat.querySelector(".welcome")?.remove();
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  els.chat.append(div);
  return div;
}

function scrollDown() {
  els.chat.scrollTop = els.chat.scrollHeight;
}

function getAgent() {
  if (agent) return agent;
  const backend = settings.useSample ? new SampleBackend() : new GmailBackend({ clientId: settings.clientId });
  agent = makeAgent({ backend, apiKey: settings.geminiKey, modelName: settings.modelName });
  return agent;
}

async function onAsk(event) {
  event.preventDefault();
  const question = els.question.value.trim();
  if (!question) return;
  if (!settings.geminiKey) {
    els.settings.hidden = false;
    setStatus("Add your Gemini API key first.", true);
    return;
  }

  els.question.value = "";
  els.askBtn.disabled = true;
  addMessage("user").textContent = question;

  const reply = addMessage("assistant");
  const steps = document.createElement("details");
  steps.className = "steps";
  steps.innerHTML = `<summary>Searching…</summary><ul></ul>`;
  const answer = document.createElement("div");
  answer.className = "answer";
  reply.append(steps, answer);
  scrollDown();

  let count = 0;
  try {
    // Make sure we're signed in to Gmail before the agent starts (shows Google's window if needed).
    if (!settings.useSample) await getToken({ clientId: settings.clientId });

    const text = await ask(getAgent(), question, {
      threadId,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      onToolCall: (desc) => {
        count += 1;
        const li = document.createElement("li");
        li.textContent = desc;
        steps.querySelector("ul").append(li);
        steps.querySelector("summary").textContent = `Searching… (${count} steps)`;
        scrollDown();
      },
    });
    answer.innerHTML = renderMarkdown(text);
  } catch (err) {
    console.error(err);
    const msg =
      err?.name === "TimeoutError" || err?.name === "AbortError"
        ? "Gemini took too long to answer. Try a lighter model in Settings, or a different network."
        : `Something went wrong: ${err?.message ?? err}`;
    answer.innerHTML = `<p class="error">${escapeHtml(msg)}</p>`;
  } finally {
    steps.querySelector("summary").textContent = count ? `${count} searches` : "No searches";
    if (!count) steps.remove();
    els.askBtn.disabled = false;
    els.question.focus();
    scrollDown();
  }
}

// ---------- Wire up ----------

els.form.addEventListener("submit", onAsk);
els.question.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) els.form.requestSubmit(); // Enter sends, Shift+Enter = new line
});
els.settingsBtn.addEventListener("click", () => (els.settings.hidden = !els.settings.hidden));
els.newChatBtn.addEventListener("click", resetChat);
els.saveBtn.addEventListener("click", saveSettings);
els.copyRedirect.addEventListener("click", async () => {
  await navigator.clipboard.writeText(els.redirect.value);
  setStatus("Redirect URL copied.");
});
els.signInBtn.addEventListener("click", async () => {
  try {
    await saveSettings();
    await signOut();
    await getToken({ clientId: settings.clientId, interactive: true });
    setStatus("Signed in to Gmail.");
  } catch (err) {
    setStatus(err.message, true);
  }
});
els.signOutBtn.addEventListener("click", async () => {
  await signOut();
  setStatus("Signed out.");
});

await loadSettings();
showWelcome();
if (!settings.geminiKey) els.settings.hidden = false;
els.question.focus();
