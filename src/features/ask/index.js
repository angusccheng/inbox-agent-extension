// The Ask tab: chat with the inbox agent, with saved chat history.

import { makeAgent, ask, loadTurns } from "./agent.js";
import * as history from "./history.js";
import { makeModel, makeInbox } from "../../shared/model.js";
import { getToken } from "../../shared/auth.js";
import { UserError, reportError, errorMessage } from "../../shared/errors.js";
import { escapeHtml, renderMarkdown, html, icon, emptyState, needsKeyState } from "../../shared/ui.js";

const TIMEOUT_MS = 120_000;
const SUGGESTIONS = [
  { icon: "search", text: "When's my flight?" },
  { icon: "alert", text: "What bills are due soon?" },
  { icon: "calendar", text: "Add my dentist appointment to my calendar" },
];

const searchCount = (n) => `${n} search${n === 1 ? "" : "es"}`;

export default {
  id: "ask",
  title: "Ask",
  icon: "chat",

  mount(container, app) {
    container.classList.add("ask");
    container.append(
      html(`<div class="toolbar">
        <button type="button" class="history-btn ghost icon-only" title="Past chats" aria-label="Past chats">${icon("history")}</button>
        <span class="chat-title"></span>
        <button type="button" class="new-btn ghost icon-only" title="New chat" aria-label="New chat">${icon("plus")}</button>
      </div>`),
      html(`<div class="history" hidden>
        <ul class="history-list"></ul>
        <div class="history-footer"><button type="button" class="clear-btn ghost">Clear all chats</button></div>
      </div>`),
      html(`<div class="chat"></div>`),
      html(`<form class="ask-form">
        <textarea rows="1" placeholder="Ask about your inbox…" aria-label="Ask about your inbox"></textarea>
        <button type="submit" class="primary icon-only" title="Send" aria-label="Send">${icon("send")}</button>
      </form>`)
    );
    const $ = (sel) => container.querySelector(sel);
    const els = {
      chat: $(".chat"), form: $(".ask-form"), question: $("textarea"), askBtn: $(".ask-form button"),
      historyBtn: $(".history-btn"), newBtn: $(".new-btn"), title: $(".chat-title"),
      history: $(".history"), historyList: $(".history-list"), clearBtn: $(".clear-btn"),
    };

    let agent = null;
    let chatId = null; // null until the first question of a new chat
    let busy = false;

    const getAgent = () =>
      (agent ??= makeAgent({ inbox: makeInbox(app.settings), model: makeModel(app.settings), checkpointer: app.checkpointer, settings: app.settings }));

    // ---------- Rendering ----------

    function showWelcome() {
      els.chat.innerHTML = "";
      if (!app.settings.geminiKey) return els.chat.append(needsKeyState(app));
      const welcome = emptyState("chat", "Ask about your inbox", "Find anything in your email, or add events to your calendar.");
      const list = html(`<div class="suggestions"></div>`);
      for (const s of SUGGESTIONS) {
        const button = html(`<button type="button">${icon(s.icon)}<span>${escapeHtml(s.text)}</span></button>`);
        button.addEventListener("click", () => {
          els.question.value = s.text;
          els.form.requestSubmit();
        });
        list.append(button);
      }
      welcome.append(list);
      els.chat.append(welcome);
    }

    function addBubble(role) {
      els.chat.querySelector(".empty-state")?.remove();
      const div = html(`<div class="msg ${role}"></div>`);
      els.chat.append(div);
      return div;
    }

    function stepsList(steps, open = false) {
      const d = html(`<details class="steps"${open ? " open" : ""}><summary></summary><ul></ul></details>`);
      for (const s of steps) d.querySelector("ul").append(Object.assign(document.createElement("li"), { textContent: s }));
      d.querySelector("summary").textContent = searchCount(steps.length);
      return d;
    }

    function renderTurns(turns) {
      els.chat.innerHTML = "";
      for (const t of turns) {
        const bubble = addBubble(t.role);
        if (t.role === "user") bubble.textContent = t.text;
        else {
          if (t.steps?.length) bubble.append(stepsList(t.steps));
          bubble.append(Object.assign(html(`<div class="answer"></div>`), { innerHTML: renderMarkdown(t.text) }));
        }
      }
      if (!turns.length) showWelcome();
      scrollDown();
    }

    const scrollDown = () => (els.chat.scrollTop = els.chat.scrollHeight);

    async function setTitle() {
      const chat = chatId && (await history.listChats()).find((c) => c.id === chatId);
      els.title.textContent = chat ? chat.title : "New chat";
    }

    // ---------- Chats ----------

    async function openChat(id) {
      chatId = id;
      await history.setLastChatId(id);
      hideHistory();
      try {
        renderTurns(await loadTurns(getAgent(), id));
      } catch (err) {
        reportError(err);
        els.chat.innerHTML = `<p class="notice error">Couldn't load this chat: ${escapeHtml(errorMessage(err))}</p>`;
      }
      await setTitle();
    }

    async function newChat() {
      chatId = null;
      await history.setLastChatId(null);
      hideHistory();
      showWelcome();
      await setTitle();
      els.question.focus();
    }

    async function showHistory() {
      const chats = await history.listChats();
      els.historyList.innerHTML = "";
      if (!chats.length) els.historyList.append(html(`<li class="empty">No saved chats yet.</li>`));
      for (const c of chats) {
        const li = html(`<li class="history-item${c.id === chatId ? " current" : ""}">
          <button type="button" class="open"><span class="t"></span><span class="d"></span></button>
          <button type="button" class="delete ghost icon-only" title="Delete this chat" aria-label="Delete this chat">${icon("close")}</button>
        </li>`);
        li.querySelector(".t").textContent = c.title;
        li.querySelector(".d").textContent = history.friendlyDate(c.updatedAt);
        li.querySelector(".open").addEventListener("click", () => openChat(c.id));
        li.querySelector(".delete").addEventListener("click", async () => {
          await deleteChats([c.id]);
          await history.removeChat(c.id);
          if (c.id === chatId) { chatId = null; showWelcome(); await setTitle(); }
          showHistory();
        });
        els.historyList.append(li);
      }
      els.clearBtn.hidden = !chats.length;
      els.history.hidden = false;
      els.chat.hidden = true;
      els.historyBtn.classList.add("active");
    }

    function hideHistory() {
      els.history.hidden = true;
      els.chat.hidden = false;
      els.historyBtn.classList.remove("active");
    }

    async function deleteChats(ids) {
      for (const id of ids) await app.checkpointer.deleteThread(id);
    }

    // ---------- Asking ----------

    async function onAsk(event) {
      event.preventDefault();
      const question = els.question.value.trim();
      if (!question || busy) return;
      if (!app.settings.geminiKey) {
        app.openSettings("Add your Gemini API key first.", true);
        return;
      }
      hideHistory();
      busy = true;
      els.question.value = "";
      els.askBtn.disabled = true;

      const isNew = !chatId;
      if (isNew) chatId = crypto.randomUUID();
      addBubble("user").textContent = question;
      const reply = addBubble("assistant");
      const steps = html(`<details class="steps running"><summary>Thinking…</summary><ul></ul></details>`);
      const answer = html(`<div class="answer"></div>`);
      reply.append(steps, answer);
      scrollDown();

      let count = 0;
      try {
        // Sign in to Google first if needed (normally already done when you clicked Save).
        if (!app.settings.useSample) await getToken({ clientId: app.settings.clientId });
        const text = await ask(getAgent(), question, {
          threadId: chatId,
          signal: AbortSignal.timeout(TIMEOUT_MS),
          onToolCall: (desc) => {
            count += 1;
            steps.querySelector("ul").append(Object.assign(document.createElement("li"), { textContent: desc }));
            steps.querySelector("summary").textContent = `Searching… (${count} step${count === 1 ? "" : "s"})`;
            scrollDown();
          },
        });
        answer.innerHTML = renderMarkdown(text);
      } catch (err) {
        reportError(err);
        answer.innerHTML = `<p class="error">${escapeHtml(errorMessage(err))}</p>`;
      } finally {
        steps.querySelector("summary").textContent = searchCount(count);
        steps.classList.remove("running");
        if (!count) steps.remove();
        // Save the chat in the history list, but only if the agent actually started it
        // (e.g. not when Google sign-in was cancelled before anything happened).
        const started = (await getAgent().getState({ configurable: { thread_id: chatId } }))?.values?.messages?.length;
        if (started) {
          await deleteChats(await history.touchChat(chatId, question));
          await history.setLastChatId(chatId);
        } else if (isNew) {
          chatId = null;
        }
        await setTitle();
        busy = false;
        els.askBtn.disabled = false;
        els.question.focus();
        scrollDown();
      }
    }

    // ---------- Wire up ----------

    els.form.addEventListener("submit", onAsk);
    els.question.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        els.form.requestSubmit(); // Enter sends, Shift+Enter = new line
      }
    });
    els.newBtn.addEventListener("click", newChat);
    els.historyBtn.addEventListener("click", () => (els.history.hidden ? showHistory() : hideHistory()));
    // "Clear all" asks for a second click instead of a pop-up.
    let clearArmed = null;
    els.clearBtn.addEventListener("click", async () => {
      if (!clearArmed) {
        els.clearBtn.textContent = "Click again to delete all chats";
        els.clearBtn.classList.add("danger");
        clearArmed = setTimeout(() => {
          clearArmed = null;
          els.clearBtn.textContent = "Clear all chats";
          els.clearBtn.classList.remove("danger");
        }, 4000);
        return;
      }
      clearTimeout(clearArmed);
      clearArmed = null;
      els.clearBtn.textContent = "Clear all chats";
      els.clearBtn.classList.remove("danger");
      await deleteChats(await history.removeAllChats());
      await newChat();
    });

    // Reopen the last chat, if there is one.
    (async () => {
      const last = await history.getLastChatId();
      const exists = last && (await history.listChats()).some((c) => c.id === last);
      if (exists) await openChat(last);
      else await newChat();
    })();

    return {
      onSettingsChanged() {
        agent = null; // rebuilt with the new model / inbox on the next question
        if (!chatId) showWelcome();
      },
      onShow() {
        els.question.focus();
      },
    };
  },
};
