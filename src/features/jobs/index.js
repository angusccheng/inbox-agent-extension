// The Jobs tab: read the job posting on the active tab, then either
// - pull out company + role and append a row to your tracker sheet, or
// - open a LinkedIn alumni search for that company + role.

import { extractJob } from "./extract.js";
import { loadTracker, findDuplicate, buildRow, appendRow, highlightStatus, sheetLink, todayMDY } from "./sheet.js";
import { openAlumniSearch } from "./alumni.js";
import { syncFromInbox, loadReview, dismissReview } from "./sync.js";
import { autofillPage } from "./autofill.js";
import { makeModel } from "../../shared/model.js";
import { reportError, errorMessage } from "../../shared/errors.js";
import { html, escapeHtml } from "../../shared/ui.js";

const MAX_PAGE_CHARS = 6000;

export default {
  id: "jobs",
  title: "Jobs",

  mount(container, app) {
    container.classList.add("jobs");
    container.append(
      html(`<div class="toolbar">
        <button type="button" class="add-job-btn primary">Add this job</button>
        <button type="button" class="alumni-btn">Find alumni</button>
        <button type="button" class="sync-btn">Sync from inbox</button>
        <button type="button" class="fill-btn">Fill this page</button>
        <span class="jobs-status"></span>
      </div>`),
      html(`<div class="jobs-body"></div>`),
      html(`<div class="jobs-review"></div>`)
    );
    const els = {
      addJob: container.querySelector(".add-job-btn"),
      alumni: container.querySelector(".alumni-btn"),
      sync: container.querySelector(".sync-btn"),
      fill: container.querySelector(".fill-btn"),
      status: container.querySelector(".jobs-status"),
      body: container.querySelector(".jobs-body"),
      review: container.querySelector(".jobs-review"),
    };
    let running = false;

    function setStatus(text, isError = false) {
      els.status.textContent = text;
      els.status.classList.toggle("error", isError);
    }

    function setRunning(value) {
      running = value;
      els.addJob.disabled = value;
      els.alumni.disabled = value;
      els.sync.disabled = value;
      els.fill.disabled = value;
    }

    async function renderReview() {
      const review = await loadReview();
      els.review.innerHTML = "";
      if (!review.length) return;
      els.review.append(html(`<h2>Needs review · ${review.length}</h2>`));
      const ul = html(`<ul class="review-list"></ul>`);
      for (const item of review) {
        const li = html(`<li class="review-item">
          <div class="review-top"><span class="who">${escapeHtml(item.company || item.from)}</span><span class="reason">${escapeHtml(item.reason)}</span></div>
          <div class="subject">${escapeHtml(item.subject)}</div>
          <button type="button" class="dismiss-btn secondary">Dismiss</button>
        </li>`);
        li.querySelector(".dismiss-btn").addEventListener("click", async () => {
          await dismissReview(item.messageId);
          renderReview();
        });
        ul.append(li);
      }
      els.review.append(ul);
    }

    /** Read the active tab's page text and ask Gemini for the company + role. */
    async function extractCurrentJob() {
      setStatus("Reading this tab…");
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error("No active tab.");
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => ({ title: document.title, text: document.body?.innerText ?? "" }),
      });

      setStatus("Asking Gemini…");
      const model = makeModel(app.settings);
      return extractJob(model, { url: tab.url, title: result.title, text: result.text.slice(0, MAX_PAGE_CHARS) });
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

    async function addThisJob() {
      if (running) return;
      if (!app.settings.geminiKey) return setStatus("Add your Gemini API key in Settings first.", true);
      if (!app.settings.jobsSheetUrl) return setStatus("Add your job tracker sheet's URL in Settings first.", true);
      setRunning(true);
      els.body.innerHTML = "";
      try {
        const job = await extractCurrentJob();
        setStatus("Checking your tracker sheet…");
        const tracker = await loadTracker(app.settings);
        const dup = findDuplicate(tracker, job.company, job.role);
        setStatus("");
        renderPreview(tracker, job, dup);
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      } finally {
        setRunning(false);
      }
    }

    async function onFindAlumni() {
      if (running) return;
      if (!app.settings.geminiKey) return setStatus("Add your Gemini API key in Settings first.", true);
      if (!app.settings.linkedinSchool) return setStatus("Add your school's LinkedIn page in Settings first.", true);
      setRunning(true);
      try {
        const job = await extractCurrentJob();
        setStatus("Opening LinkedIn…");
        await openAlumniSearch(app.settings.linkedinSchool, job);
        setStatus("Press Enter in LinkedIn's search box to see alumni at this company.");
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      } finally {
        setRunning(false);
      }
    }

    async function onSync() {
      if (running) return;
      if (!app.settings.geminiKey) return setStatus("Add your Gemini API key in Settings first.", true);
      if (!app.settings.jobsSheetUrl) return setStatus("Add your job tracker sheet's URL in Settings first.", true);
      setRunning(true);
      els.body.innerHTML = "";
      try {
        setStatus("Scanning your inbox…");
        const result = await syncFromInbox(app.settings, makeModel(app.settings));
        setStatus("");
        const parts = [`+${result.updatedCount} updated`];
        if (result.reviewCount) parts.push(`${result.reviewCount} to review`);
        els.body.innerHTML = `<p class="success">${parts.join(", ")}.${
          result.changes.length ? "<br>" + result.changes.map((c) => `${escapeHtml(c.company)}: ${escapeHtml(c.from)} → ${escapeHtml(c.to)}`).join("<br>") : ""
        }</p>`;
        await renderReview();
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      } finally {
        setRunning(false);
      }
    }

    async function onFillPage() {
      if (running) return;
      if (!app.settings.geminiKey) return setStatus("Add your Gemini API key in Settings first.", true);
      setRunning(true);
      try {
        setStatus("Reading this page…");
        const model = makeModel(app.settings);
        setStatus("Asking Gemini…");
        const { filledCount, fieldCount } = await autofillPage(model, app.settings);
        setStatus(
          fieldCount === 0
            ? "No fillable fields found on this page."
            : `Filled ${filledCount} of ${fieldCount} fields. Review before submitting.`
        );
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      } finally {
        setRunning(false);
      }
    }

    els.addJob.addEventListener("click", addThisJob);
    els.alumni.addEventListener("click", onFindAlumni);
    els.sync.addEventListener("click", onSync);
    els.fill.addEventListener("click", onFillPage);
    renderReview();

    return {};
  },
};
