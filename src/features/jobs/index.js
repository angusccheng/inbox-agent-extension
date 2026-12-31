// The Jobs tab: read the job posting on the active tab, then either
// - pull out company + role and append a row to your tracker sheet,
// - show the rows your tracker already has for that company, or
// - open a LinkedIn alumni search for that company + role.
// A graph of applications per day sits at the top, read from the same tracker sheet.

import { extractJob } from "./extract.js";
import { loadTracker, findDuplicate, companyRows, buildRow, appendRow, highlightStatus, sheetLink, todayMDY } from "./sheet.js";
import { openAlumniSearch } from "./alumni.js";
import { syncFromInbox, loadReview, dismissReview, loadStatusColors, LABEL } from "./sync.js";
import { autofillPage } from "./autofill.js";
import { summarize } from "./activity.js";
import { renderHeatmap } from "./heatmap.js";
import { makeModel } from "../../shared/model.js";
import { getToken } from "../../shared/auth.js";
import { UserError, reportError, errorMessage } from "../../shared/errors.js";
import { html, escapeHtml, icon, showStatus } from "../../shared/ui.js";

const MAX_PAGE_CHARS = 6000;

export default {
  id: "jobs",
  title: "Jobs",
  icon: "jobs",

  mount(container, app) {
    container.classList.add("jobs");
    container.append(
      html(`<div class="jobs-activity"></div>`),
      html(`<div class="jobs-actions">
        <button type="button" class="add-job-btn primary">${icon("plus")}Add this job</button>
        <button type="button" class="check-btn">${icon("search")}Check tracker</button>
        <button type="button" class="alumni-btn">${icon("people")}Find alumni</button>
        <button type="button" class="sync-btn">${icon("refresh")}Sync from inbox</button>
        <button type="button" class="fill-btn">${icon("pencil")}Fill this page</button>
      </div>`),
      html(`<div class="jobs-status status-line" role="status"></div>`),
      html(`<div class="jobs-body"></div>`),
      html(`<div class="jobs-review"></div>`)
    );
    const els = {
      activity: container.querySelector(".jobs-activity"),
      addJob: container.querySelector(".add-job-btn"),
      check: container.querySelector(".check-btn"),
      alumni: container.querySelector(".alumni-btn"),
      sync: container.querySelector(".sync-btn"),
      fill: container.querySelector(".fill-btn"),
      status: container.querySelector(".jobs-status"),
      body: container.querySelector(".jobs-body"),
      review: container.querySelector(".jobs-review"),
    };
    let running = false;

    const setStatus = (text, isError) => showStatus(els.status, text, isError);

    function setRunning(value) {
      running = value;
      els.addJob.disabled = value;
      els.check.disabled = value;
      els.alumni.disabled = value;
      els.sync.disabled = value;
      els.fill.disabled = value;
    }

    /** Draw the application graph. Pass a tracker that was just loaded to avoid reading the sheet again. */
    let activityRequest = 0;
    async function refreshActivity(tracker) {
      const request = ++activityRequest;
      if (!app.settings.jobsSheetUrl) return els.activity.replaceChildren();
      try {
        if (!tracker) {
          // Just opening the tab shouldn't pop up Google's sign-in window.
          await getToken({ clientId: app.settings.clientId, interactive: false });
          tracker = await loadTracker(app.settings);
        }
        const summary = summarize(tracker);
        const { jobsActivityOpen = true } = await chrome.storage.local.get("jobsActivityOpen");
        if (request !== activityRequest) return; // a newer refresh started meanwhile
        if (!summary.hasDateColumn || !summary.total) return els.activity.replaceChildren();
        els.activity.replaceChildren(
          renderHeatmap(summary, {
            open: jobsActivityOpen,
            onToggle: (open) => chrome.storage.local.set({ jobsActivityOpen: open }),
          })
        );
      } catch (err) {
        // The graph is a bonus: keep the last one on screen rather than blocking the tab.
        reportError(err);
      }
    }

    async function renderReview() {
      const review = await loadReview();
      const wasOpen = els.review.querySelector("details")?.open ?? false;
      els.review.innerHTML = "";
      if (!review.length) return;
      const details = html(`<details class="review-details"${wasOpen ? " open" : ""}>
        <summary>Needs review <span class="count">${review.length}</span>${icon("chevron")}</summary>
      </details>`);
      const ul = html(`<ul class="review-list"></ul>`);
      for (const item of review) {
        const li = html(`<li class="review-item">
          <div class="review-text">
            <div class="review-top">
              <span class="who">${escapeHtml(item.company || item.from)}</span>
              ${LABEL[item.category] ? `<span class="job-stage ${item.category}">${LABEL[item.category]}</span>` : ""}
            </div>
            <div class="subject">${escapeHtml(item.subject)}</div>
            <div class="reason">${escapeHtml(item.reason)}</div>
          </div>
          <button type="button" class="dismiss-btn ghost icon-only" title="Dismiss" aria-label="Dismiss">${icon("close")}</button>
        </li>`);
        li.querySelector(".dismiss-btn").addEventListener("click", async () => {
          await dismissReview(item.messageId);
          renderReview();
        });
        ul.append(li);
      }
      details.append(ul);
      els.review.append(details);
    }

    /** Collapse the review list so it can't cover the job card. */
    function collapseReview() {
      const details = els.review.querySelector("details");
      if (details) details.open = false;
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

    /** The tracker's rows plus each row's status (read from its Status cell color). */
    async function loadTrackerWithStatus() {
      const tracker = await loadTracker(app.settings);
      return { tracker, statusKeys: await loadStatusColors(app.settings, tracker) };
    }

    /** The list of rows already in the tracker for this company, marking the same role. */
    function renderHistory({ tracker, statusKeys }, { company, role }) {
      const hasStatus = tracker.headers.some((h) => /status/i.test(h));
      const rows = companyRows(tracker, statusKeys, company, role);
      if (!rows.length) return html(`<p class="empty">No rows for ${escapeHtml(company)} in your tracker.</p>`);
      const items = rows.map((r) => {
        const key = r.statusKey ?? "pending"; // uncolored cells count as Applied, same as sync
        return `<li class="history-row${r.sameRole ? " same-role" : ""}">
          <div class="history-top">
            <span class="who">${escapeHtml(r.role || "(no role)")}</span>
            ${hasStatus ? `<span class="job-stage ${key}">${LABEL[key]}</span>` : ""}
          </div>
          <div class="history-meta">${escapeHtml(r.company)} · ${r.date ? `Applied ${escapeHtml(r.date)}` : "No date"}${
            r.sameRole ? ` · <strong>Looks like this role</strong>` : ""
          }</div>
        </li>`;
      });
      return html(`<div class="tracker-history">
        <h2 class="section-title">In your tracker <span class="count">${rows.length}</span></h2>
        <ul>${items.join("")}</ul>
      </div>`);
    }

    function renderPreview(loaded, { company, role }) {
      collapseReview();
      els.body.innerHTML = "";
      const card = html(`<div class="job-card card">
        <label>Company <input class="company" type="text"></label>
        <label>Role <input class="role" type="text"></label>
        <div class="job-date"></div>
        <p class="dup-warning" hidden>You already have a row that looks like this job.</p>
        <div class="form-actions">
          <button type="button" class="add-btn primary">Add to sheet</button>
          <button type="button" class="cancel-btn secondary">Cancel</button>
        </div>
        <div class="history-slot"></div>
      </div>`);
      const companyInput = card.querySelector(".company");
      const roleInput = card.querySelector(".role");
      const addBtn = card.querySelector(".add-btn");
      const warning = card.querySelector(".dup-warning");
      companyInput.value = company;
      roleInput.value = role;
      card.querySelector(".job-date").textContent = `Date applied: ${todayMDY()}`;

      const currentJob = () => ({ company: companyInput.value.trim(), role: roleInput.value.trim() });

      /** Shows past rows and the duplicate warning for what's in the fields now. Returns whether it's a duplicate. */
      function refresh() {
        const job = currentJob();
        const isDup = Boolean(findDuplicate(loaded.tracker, job.company, job.role));
        warning.hidden = !isDup;
        addBtn.textContent = isDup ? "Add anyway" : "Add to sheet";
        card.querySelector(".history-slot").replaceChildren(...(job.company ? [renderHistory(loaded, job)] : []));
        return isDup;
      }
      function setBusy(value) {
        for (const el of [companyInput, roleInput, addBtn]) el.disabled = value;
      }

      companyInput.addEventListener("input", refresh);
      roleInput.addEventListener("input", refresh);
      card.querySelector(".cancel-btn").addEventListener("click", () => card.remove());
      addBtn.addEventListener("click", async () => {
        const alreadyWarned = !warning.hidden; // the button said "Add anyway" for exactly these values
        setBusy(true);
        try {
          // Check again against the sheet as it is now, in case it changed since the preview opened.
          setStatus("Checking your tracker sheet…");
          loaded = await loadTrackerWithStatus();
          setStatus("");
          if (!card.isConnected) return; // cancelled while checking
          if (refresh() && !alreadyWarned) return setBusy(false);

          const { tracker } = loaded;
          card.querySelector(".cancel-btn").disabled = true; // too late to cancel
          const row = buildRow(tracker.headers, { ...currentJob(), dateApplied: todayMDY() });
          const rowIndex = await appendRow(tracker, app.settings, row);
          refreshActivity({ ...tracker, rows: [...tracker.rows, row] }); // count the new row right away
          await highlightStatus(tracker, app.settings, rowIndex);
          card.replaceWith(
            html(`<p class="notice success">Added to your tracker. <a href="${sheetLink(tracker.spreadsheetId)}" target="_blank" rel="noopener">Open sheet</a></p>`)
          );
        } catch (err) {
          reportError(err);
          setStatus(errorMessage(err), true);
          card.querySelector(".cancel-btn").disabled = false;
          setBusy(false);
        }
      });
      refresh();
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
        const loaded = await loadTrackerWithStatus();
        setStatus("");
        renderPreview(loaded, job);
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      } finally {
        setRunning(false);
      }
    }

    async function onCheckTracker() {
      if (running) return;
      if (!app.settings.geminiKey) return setStatus("Add your Gemini API key in Settings first.", true);
      if (!app.settings.jobsSheetUrl) return setStatus("Add your job tracker sheet's URL in Settings first.", true);
      setRunning(true);
      els.body.innerHTML = "";
      try {
        const job = await extractCurrentJob();
        setStatus("Checking your tracker sheet…");
        const loaded = await loadTrackerWithStatus();
        if (!loaded.tracker.headers.some((h) => /name|company/i.test(h))) {
          throw new UserError("Your tracker sheet needs a Name or Company column.");
        }
        setStatus("");
        collapseReview();
        els.body.append(renderHistory(loaded, job));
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
        const result = await syncFromInbox(app.settings, makeModel(app.settings), (done, total) =>
          setStatus(`Reading emails… ${done} of ${total}`)
        );
        setStatus("");
        if (result.failedCount) {
          reportError(result.lastError);
          setStatus(`${result.failedCount} email${result.failedCount === 1 ? "" : "s"} couldn't be read. Sync again later to retry them. (${errorMessage(result.lastError)})`, true);
        }
        const parts = [`${result.updatedCount} updated`];
        if (result.reviewCount) parts.push(`${result.reviewCount} to review`);
        els.body.innerHTML = `<p class="notice success">${parts.join(", ")}.${
          result.changes.length ? "<br>" + result.changes.map((c) => `${escapeHtml(c.company)}: ${escapeHtml(c.from)} → ${escapeHtml(c.to)}`).join("<br>") : ""
        }</p>`;
        await renderReview();
        const details = els.review.querySelector("details");
        if (details) details.open = true;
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
    els.check.addEventListener("click", onCheckTracker);
    els.alumni.addEventListener("click", onFindAlumni);
    els.sync.addEventListener("click", onSync);
    els.fill.addEventListener("click", onFillPage);
    renderReview();

    return {
      onShow: () => refreshActivity(),
      onSettingsChanged() {
        els.activity.replaceChildren(); // the sheet may have changed
        if (!container.hidden) refreshActivity();
      },
    };
  },
};
