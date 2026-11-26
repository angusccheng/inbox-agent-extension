// The Jobs tab: read the job posting on the active tab, pull out company + role, and append
// a row to your tracker sheet.

import { extractJob } from "./extract.js";
import { loadTracker, findDuplicate, buildRow, appendRow, highlightStatus, sheetLink, todayMDY } from "./sheet.js";
import { makeModel } from "../../shared/model.js";
import { reportError, errorMessage } from "../../shared/errors.js";
import { html } from "../../shared/ui.js";

const MAX_PAGE_CHARS = 6000;

export default {
  id: "jobs",
  title: "Jobs",

  mount(container, app) {
    container.classList.add("jobs");
    container.append(
      html(`<div class="toolbar">
        <button type="button" class="read-btn primary">Add this job</button>
        <span class="jobs-status"></span>
      </div>`),
      html(`<div class="jobs-body"></div>`)
    );
    const els = {
      read: container.querySelector(".read-btn"),
      status: container.querySelector(".jobs-status"),
      body: container.querySelector(".jobs-body"),
    };
    let running = false;

    function setStatus(text, isError = false) {
      els.status.textContent = text;
      els.status.classList.toggle("error", isError);
    }

    function renderPreview(tracker, { company, role }, dup) {
      els.body.innerHTML = "";
      const card = html(`<div class="job-card">
        <label>Company <input class="company" type="text"></label>
        <label>Role <input class="role" type="text"></label>
        <div class="job-date"></div>
        ${dup ? `<p class="dup-warning">You already have a row for this company and role.</p>` : ""}
        <div class="row">
          <button type="button" class="add-btn primary">${dup ? "Add anyway" : "Add to sheet"}</button>
          <button type="button" class="cancel-btn secondary">Cancel</button>
        </div>
      </div>`);
      card.querySelector(".company").value = company;
      card.querySelector(".role").value = role;
      card.querySelector(".job-date").textContent = `Date applied: ${todayMDY()}`;
      card.querySelector(".cancel-btn").addEventListener("click", () => (els.body.innerHTML = ""));
      card.querySelector(".add-btn").addEventListener("click", async () => {
        const addBtn = card.querySelector(".add-btn");
        addBtn.disabled = true;
        try {
          const row = buildRow(tracker.headers, {
            company: card.querySelector(".company").value.trim(),
            role: card.querySelector(".role").value.trim(),
            dateApplied: todayMDY(),
          });
          const rowIndex = await appendRow(tracker, app.settings, row);
          await highlightStatus(tracker, app.settings, rowIndex);
          els.body.innerHTML = `<p class="success">Added to your tracker. <a href="${sheetLink(tracker.spreadsheetId)}" target="_blank" rel="noopener">Open sheet</a></p>`;
        } catch (err) {
          reportError(err);
          setStatus(errorMessage(err), true);
          addBtn.disabled = false;
        }
      });
      els.body.append(card);
    }

    async function readTab() {
      if (running) return;
      if (!app.settings.geminiKey) {
        setStatus("Add your Gemini API key in Settings first.", true);
        return;
      }
      if (!app.settings.jobsSheetUrl) {
        setStatus("Add your job tracker sheet's URL in Settings first.", true);
        return;
      }
      running = true;
      els.read.disabled = true;
      els.body.innerHTML = "";
      try {
        setStatus("Reading this tab…");
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("No active tab.");
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => ({ title: document.title, text: document.body?.innerText ?? "" }),
        });

        setStatus("Checking your tracker sheet…");
        const tracker = await loadTracker(app.settings);

        setStatus("Asking Gemini…");
        const model = makeModel(app.settings);
        const job = await extractJob(model, {
          url: tab.url,
          title: result.title,
          text: result.text.slice(0, MAX_PAGE_CHARS),
        });

        const dup = findDuplicate(tracker, job.company, job.role);
        setStatus("");
        renderPreview(tracker, job, dup);
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      } finally {
        running = false;
        els.read.disabled = false;
      }
    }

    els.read.addEventListener("click", readTab);

    return {};
  },
};
