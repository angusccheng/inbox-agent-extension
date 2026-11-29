// The Replies tab: unread emails sent directly to you, and which ones need an answer.

import { buildRepliesGraph } from "./graph.js";
import { findDirectUnread, gmailLink } from "./source.js";
import { loadVerdicts, saveVerdicts, lastRun, loadDismissed, dismissReply } from "./cache.js";
import { updateBadge } from "./badge.js";
import { makeModel, makeInbox } from "../../shared/model.js";
import { reportError, errorMessage } from "../../shared/errors.js";
import { html, escapeHtml } from "../../shared/ui.js";

const AUTO_REFRESH_MS = 2 * 60_000; // re-check when you open the tab, at most every 2 minutes
const MAX_PARALLEL = 3;             // emails checked at once (keeps within Gemini's free limits)

/** "Priya Shah <priya@x.com>" → "Priya Shah" */
function senderName(from) {
  const m = /^\s*"?([^"<]+?)"?\s*</.exec(from);
  return (m ? m[1] : from.split("@")[0]).trim();
}

function shortDate(dateStr) {
  const d = new Date(dateStr);
  if (isNaN(d)) return "";
  const days = Math.round((new Date(new Date().toDateString()) - new Date(d.toDateString())) / 86_400_000);
  if (days === 0) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export default {
  id: "replies",
  title: "Replies",

  mount(container, app) {
    container.classList.add("replies");
    container.append(
      html(`<div class="toolbar">
        <span class="replies-status"></span>
        <button type="button" class="refresh-btn" title="Check again">↻ Refresh</button>
      </div>`),
      html(`<div class="replies-body"></div>`)
    );
    const els = {
      status: container.querySelector(".replies-status"),
      refresh: container.querySelector(".refresh-btn"),
      body: container.querySelector(".replies-body"),
    };
    let running = false;
    let shownOnce = false;

    let currentList = []; // the last full list from refresh(), re-filtered by dismissed on each render

    function item({ email, verdict, error }) {
      const li = html(`<li class="reply-item ${verdict?.urgency ?? ""}">
        <label class="reply-done" title="Mark as replied"><input type="checkbox" class="done-check"></label>
        <a class="reply-link" target="_blank" rel="noopener">
          <div class="reply-top"><span class="who"></span><span class="when"></span></div>
          <div class="subject"></div>
          <div class="reason"></div>
        </a>
      </li>`);
      li.querySelector(".who").textContent = senderName(email.from);
      li.querySelector(".when").textContent = shortDate(email.date);
      li.querySelector(".subject").textContent = email.subject;
      li.querySelector(".reason").textContent = error ? "Couldn't check this one. Try Refresh." : verdict?.reason ?? "";
      const link = li.querySelector(".reply-link");
      if (app.settings.useSample) link.removeAttribute("target"); // sample emails aren't in Gmail
      else link.href = gmailLink(email.id);
      li.querySelector(".done-check").addEventListener("change", async () => {
        await dismissReply(email.id);
        render(currentList);
        updateBadge(app.settings, { emails: currentList.map((x) => x.email) }).catch(() => {});
      });
      return li;
    }

    async function render(list) {
      currentList = list;
      const dismissed = await loadDismissed();
      els.body.innerHTML = "";
      const needs = list.filter((x) => (x.verdict?.needsReply || x.error) && !dismissed[x.email.id]);

      if (!list.length) {
        els.body.append(html(`<div class="empty">🎉 You're all caught up. No unread emails sent directly to you.</div>`));
        return;
      }
      if (needs.length) {
        const ul = html(`<ul class="reply-list"></ul>`);
        needs.forEach((x) => ul.append(item(x)));
        els.body.append(html(`<h2>Waiting on you · ${needs.length}</h2>`), ul);
      } else {
        els.body.append(html(`<div class="empty">🎉 Nothing needs a reply right now.</div>`));
      }
      if (app.settings.useSample) els.body.append(html(`<p class="hint">Sample inbox: these are fake emails.</p>`));
    }

    async function refresh() {
      if (running) return;
      if (!app.settings.geminiKey) {
        els.body.innerHTML = `<div class="empty">Open <strong>Settings</strong> (⚙) and add your Gemini API key to get started.</div>`;
        return;
      }
      running = true;
      els.refresh.disabled = true;
      els.status.textContent = "Looking for unread emails…";
      try {
        const inbox = makeInbox(app.settings);
        let emails = [];
        const graph = buildRepliesGraph({
          model: makeModel(app.settings),
          findEmails: async () => (emails = await findDirectUnread(app.settings)),
          readEmail: (id) => inbox.read(id),
          loadVerdicts,
          saveVerdicts,
        });
        // Stream the graph so the status can show progress as each email is checked.
        let checked = 0, list = [];
        const stream = await graph.stream({}, { streamMode: "updates", maxConcurrency: MAX_PARALLEL });
        for await (const update of stream) {
          if (update.fetch) {
            const verdicts = update.fetch.verdicts;
            const fresh = update.fetch.emails.filter((e) => !verdicts[e.id]).length;
            els.status.textContent = fresh ? `Checking ${fresh} new email${fresh > 1 ? "s" : ""}…` : "Up to date";
          }
          if (update.check) els.status.textContent = `Checked ${++checked}…`;
          if (update.collect) list = update.collect.list;
        }
        await render(list);
        await updateBadge(app.settings, { emails });
        els.status.textContent = `Checked ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
      } catch (err) {
        reportError(err);
        els.status.textContent = "";
        els.body.innerHTML = `<p class="error">${escapeHtml(errorMessage(err))}</p>`;
      } finally {
        running = false;
        els.refresh.disabled = false;
      }
    }

    els.refresh.addEventListener("click", refresh);

    return {
      async onShow() {
        // Gemini only runs when you open this tab, and at most every couple of minutes.
        if (!shownOnce || Date.now() - (await lastRun()) > AUTO_REFRESH_MS) {
          shownOnce = true;
          refresh();
        }
      },
      onSettingsChanged() {
        shownOnce = false;
        els.body.innerHTML = "";
        els.status.textContent = "";
        updateBadge(app.settings, { interactive: false }).catch(() => {});
        if (!container.hidden) this.onShow();
      },
    };
  },
};
