// The Calendar tab: paste text, or pull in the current page, and add it to Google Calendar
// with a confirm step (and a conflict warning) before anything is created.
//
// This doesn't use a LangGraph graph with interrupt() — that needs Node's AsyncLocalStorage to
// track "is a graph currently running," which doesn't exist in a Chrome extension's browser
// runtime (it fails with "interrupt() outside the context of a graph" the moment it runs here).
// Instead the pending event is just saved to chrome.storage.local directly, same as the Jobs
// tab's confirm card — simpler, and it still survives closing and reopening the panel.

import { extractEvent } from "./extract.js";
import { listConflicts, insertEvent, listCalendars } from "./calendarApi.js";
import { makeModel } from "../../shared/model.js";
import { reportError, errorMessage } from "../../shared/errors.js";
import { html, escapeHtml, icon, showStatus } from "../../shared/ui.js";

const PENDING_KEY = "calendarPendingEvent";
const LAST_CALENDAR_KEY = "calendarLastCalendarId";
const MAX_PAGE_CHARS = 6000;
const UNIT_MINUTES = { minutes: 1, hours: 60, days: 1440, weeks: 10080 };

function userTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export default {
  id: "calendar",
  title: "Calendar",
  icon: "calendar",

  mount(container, app) {
    container.classList.add("calendar");
    container.append(
      html(`<textarea class="event-text" rows="4" placeholder="Paste an email, or type something like &quot;dinner with Dan Friday at 7 at Joe's&quot;" aria-label="Event details"></textarea>`),
      html(`<div class="calendar-actions">
        <button type="button" class="use-page-btn">${icon("page")}Use this page</button>
        <button type="button" class="add-event-btn primary">${icon("plus")}Add to calendar</button>
      </div>`),
      html(`<div class="calendar-status status-line" role="status"></div>`),
      html(`<div class="calendar-body"></div>`)
    );
    const els = {
      usePage: container.querySelector(".use-page-btn"),
      addEvent: container.querySelector(".add-event-btn"),
      status: container.querySelector(".calendar-status"),
      text: container.querySelector(".event-text"),
      body: container.querySelector(".calendar-body"),
    };
    let running = false;

    const setStatus = (text, isError) => showStatus(els.status, text, isError);

    async function renderConfirm(event, conflicts) {
      els.body.innerHTML = "";
      const card = html(`<div class="event-card card">
        <label>Title <input class="title" type="text"></label>
        <label class="checkbox"><input class="all-day" type="checkbox"> All day</label>
        <label>Start <input class="start" type="text"></label>
        <label>End <input class="end" type="text"></label>
        <div class="group">
        <label>Calendar <select class="calendar-select"><option value="primary">Loading…</option></select></label>
        <label>Location <input class="location" type="text"></label>
        <label>Description <textarea class="description" rows="3"></textarea></label>
        </div>
        <div class="group">
        <label>Notifications
          <select class="reminder-mode">
            <option value="default">Default</option>
            <option value="none">None</option>
            <option value="custom">Custom</option>
          </select>
        </label>
        <div class="reminder-list"></div>
        <button type="button" class="add-reminder-btn secondary" hidden>${icon("plus")}Add notification</button>
        <label>Guests <span class="hint">(comma-separated emails, optional)</span>
          <input class="guests" type="text" placeholder="dan@example.com, ...">
        </label>
        </div>
        ${event.zoneNote ? `<p class="zone-note">${escapeHtml(event.zoneNote)}</p>` : ""}
        <p class="conflict-warning" ${conflicts.length ? "" : "hidden"}></p>
        <div class="form-actions">
          <button type="button" class="add-btn primary">${conflicts.length ? "Add anyway" : "Add"}</button>
          <button type="button" class="cancel-btn secondary">Cancel</button>
        </div>
      </div>`);
      const els2 = {
        title: card.querySelector(".title"),
        allDay: card.querySelector(".all-day"),
        start: card.querySelector(".start"),
        end: card.querySelector(".end"),
        calendarSelect: card.querySelector(".calendar-select"),
        location: card.querySelector(".location"),
        description: card.querySelector(".description"),
        reminderMode: card.querySelector(".reminder-mode"),
        reminderList: card.querySelector(".reminder-list"),
        addReminder: card.querySelector(".add-reminder-btn"),
        guests: card.querySelector(".guests"),
      };

      // Custom notifications: a few rows of { method, amount, unit }, same as Google Calendar's own UI.
      let reminders =
        Array.isArray(event.reminders) && event.reminders.length
          ? event.reminders.map((r) => ({ ...r }))
          : [{ method: "popup", amount: 30, unit: "minutes" }];

      function renderReminderRows() {
        els2.reminderList.innerHTML = "";
        const show = els2.reminderMode.value === "custom";
        els2.reminderList.hidden = !show;
        els2.addReminder.hidden = !show;
        if (!show) return;
        reminders.forEach((r, i) => {
          const row = html(`<div class="reminder-row">
            <select class="method">
              <option value="popup">Pop-up</option>
              <option value="email">Email</option>
            </select>
            <input class="amount" type="number" min="0" step="1">
            <select class="unit">
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
              <option value="weeks">weeks</option>
            </select>
            <span class="hint">before</span>
            <button type="button" class="remove-reminder ghost icon-only" title="Remove" aria-label="Remove notification">${icon("close")}</button>
          </div>`);
          row.querySelector(".method").value = r.method;
          row.querySelector(".amount").value = r.amount;
          row.querySelector(".unit").value = r.unit;
          row.querySelector(".method").addEventListener("change", (e) => (reminders[i].method = e.target.value));
          row.querySelector(".amount").addEventListener("input", (e) => (reminders[i].amount = e.target.value));
          row.querySelector(".unit").addEventListener("change", (e) => (reminders[i].unit = e.target.value));
          row.querySelector(".remove-reminder").addEventListener("click", () => {
            reminders.splice(i, 1);
            if (!reminders.length) reminders.push({ method: "popup", amount: 30, unit: "minutes" });
            renderReminderRows();
          });
          els2.reminderList.append(row);
        });
      }

      els2.reminderMode.value = event.reminderMode ?? "default";
      renderReminderRows();
      els2.reminderMode.addEventListener("change", renderReminderRows);
      els2.addReminder.addEventListener("click", () => {
        reminders.push({ method: "popup", amount: 10, unit: "minutes" });
        renderReminderRows();
      });

      function setDateInputType(allDay) {
        els2.start.type = els2.end.type = allDay ? "date" : "datetime-local";
      }
      function fillDates(allDay) {
        els2.start.value = event.start.slice(0, allDay ? 10 : 16);
        els2.end.value = event.end.slice(0, allDay ? 10 : 16);
      }

      els2.title.value = event.title;
      els2.allDay.checked = Boolean(event.allDay);
      setDateInputType(event.allDay);
      fillDates(event.allDay);
      els2.location.value = event.location ?? "";
      els2.description.value = event.description ?? "";

      els2.allDay.addEventListener("change", () => {
        setDateInputType(els2.allDay.checked);
        // Re-derive date-only/datetime values from what's currently typed, not the original extraction.
        const start = els2.allDay.checked ? els2.start.value || event.start.slice(0, 10) : `${els2.start.value || event.start.slice(0, 10)}T09:00`;
        const end = els2.allDay.checked ? els2.end.value || event.end.slice(0, 10) : `${els2.end.value || event.end.slice(0, 10)}T10:00`;
        els2.start.value = els2.allDay.checked ? start.slice(0, 10) : start;
        els2.end.value = els2.allDay.checked ? end.slice(0, 10) : end;
      });

      const addBtn = () => card.querySelector(".add-btn");
      function renderConflicts(list) {
        const warning = card.querySelector(".conflict-warning");
        warning.hidden = !list.length;
        addBtn().textContent = list.length ? "Add anyway" : "Add";
        if (!list.length) return;
        warning.textContent = `Overlaps with ${list
          .map(
            (c) =>
              `${c.summary} (${new Date(c.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}–${new Date(
                c.end
              ).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})`
          )
          .join(", ")}`;
      }
      renderConflicts(conflicts);

      // Which calendars the user can add to (their own + any shared ones they can edit).
      let calendarId = event.calendarId ?? (await chrome.storage.local.get(LAST_CALENDAR_KEY))[LAST_CALENDAR_KEY] ?? "primary";
      try {
        const calendars = await listCalendars(app.settings);
        els2.calendarSelect.innerHTML = "";
        for (const c of calendars) {
          const opt = html(`<option value="${escapeHtml(c.id)}">${escapeHtml(c.primary ? "My calendar" : c.summary)}</option>`);
          els2.calendarSelect.append(opt);
        }
        els2.calendarSelect.value = calendars.some((c) => c.id === calendarId) ? calendarId : calendars[0]?.id ?? "primary";
        calendarId = els2.calendarSelect.value;
      } catch (err) {
        reportError(err);
        els2.calendarSelect.innerHTML = `<option value="primary">My calendar</option>`;
      }
      els2.calendarSelect.addEventListener("change", async () => {
        calendarId = els2.calendarSelect.value;
        if (els2.allDay.checked) return; // all-day events skip the overlap check
        try {
          renderConflicts(await listConflicts(app.settings, { ...event, start: els2.start.value, end: els2.end.value, allDay: false }, calendarId));
        } catch (err) {
          reportError(err);
        }
      });

      card.querySelector(".cancel-btn").addEventListener("click", async () => {
        await chrome.storage.local.remove(PENDING_KEY);
        els.body.innerHTML = `<p class="hint">Cancelled.</p>`;
      });
      card.querySelector(".add-btn").addEventListener("click", async () => {
        card.querySelectorAll("button").forEach((b) => (b.disabled = true));
        try {
          const edited = {
            ...event,
            title: els2.title.value.trim(),
            allDay: els2.allDay.checked,
            start: els2.start.value,
            end: els2.end.value,
            location: els2.location.value.trim(),
            description: els2.description.value.trim(),
            reminderMode: els2.reminderMode.value,
            reminders: reminders.map((r) => ({ method: r.method, minutes: Number(r.amount) * UNIT_MINUTES[r.unit] })),
            guests: els2.guests.value.trim(),
          };
          await insertEvent(app.settings, edited, userTimeZone(), calendarId);
          await chrome.storage.local.set({ [LAST_CALENDAR_KEY]: calendarId });
          await chrome.storage.local.remove(PENDING_KEY);
          els.body.innerHTML = `<p class="notice success">Added to your calendar. <a href="https://calendar.google.com/calendar/" target="_blank" rel="noopener">Open calendar</a></p>`;
        } catch (err) {
          reportError(err);
          setStatus(errorMessage(err), true);
          card.querySelectorAll("button").forEach((b) => (b.disabled = false));
        }
      });
      els.body.append(card);
    }

    async function addToCalendar() {
      if (running) return;
      const text = els.text.value.trim();
      if (!text) return setStatus("Paste some text, or click Use this page, first.", true);
      if (!app.settings.geminiKey) return setStatus("Add your Gemini API key in Settings first.", true);
      running = true;
      els.addEvent.disabled = true;
      els.body.innerHTML = "";
      try {
        setStatus("Reading the event…");
        const event = await extractEvent(makeModel(app.settings), { text, userTimeZone: userTimeZone() });

        setStatus("Checking your calendar…");
        const conflicts = await listConflicts(app.settings, event);

        await chrome.storage.local.set({ [PENDING_KEY]: { event, conflicts } });
        setStatus("");
        await renderConfirm(event, conflicts);
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      } finally {
        running = false;
        els.addEvent.disabled = false;
      }
    }

    async function usePage() {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) return;
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => document.body?.innerText ?? "",
        });
        els.text.value = result.slice(0, MAX_PAGE_CHARS);
      } catch (err) {
        reportError(err);
        setStatus(errorMessage(err), true);
      }
    }

    els.usePage.addEventListener("click", usePage);
    els.addEvent.addEventListener("click", addToCalendar);

    return {
      async onShow() {
        if (!els.body.innerHTML) {
          const { [PENDING_KEY]: pending } = await chrome.storage.local.get(PENDING_KEY);
          if (pending) await renderConfirm(pending.event, pending.conflicts);
        }
      },
    };
  },
};
