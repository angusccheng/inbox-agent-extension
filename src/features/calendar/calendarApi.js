// Google Calendar REST calls: checking for overlaps and creating the event, both on the
// user's primary calendar.

import { googleFetch } from "../../shared/auth.js";

const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

function toGoogleTime(value, allDay, timeZone) {
  if (allDay) return { date: value };
  // datetime-local inputs give "YYYY-MM-DDTHH:mm" with no seconds; the API needs full RFC3339.
  const dateTime = /T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  return { dateTime, timeZone };
}

/** Events on primary that overlap the given (timed) event. All-day events skip this check. */
export async function listConflicts(settings, event) {
  if (event.allDay) return [];
  const params = new URLSearchParams({
    timeMin: new Date(event.start).toISOString(),
    timeMax: new Date(event.end).toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
  });
  const { items = [] } = await googleFetch(settings.clientId, `${API}?${params}`, {});
  return items.map((e) => ({
    summary: e.summary || "(untitled)",
    start: e.start?.dateTime || e.start?.date,
    end: e.end?.dateTime || e.end?.date,
  }));
}

/**
 * event.reminderMode: "default" (leave unset — Google applies the calendar's own defaults),
 * "none", or "custom" with event.reminders: [{ method: "popup" | "email", minutes }, ...]
 * (Calendar allows several, same as its own UI).
 */
function buildReminders(event) {
  if (!event.reminderMode || event.reminderMode === "default") return undefined;
  if (event.reminderMode === "none") return { useDefault: false, overrides: [] };
  return {
    useDefault: false,
    overrides: (event.reminders || []).map((r) => ({ method: r.method, minutes: Number(r.minutes) })),
  };
}

export async function insertEvent(settings, event, userTimeZone) {
  const attendees = (event.guests || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((email) => ({ email }));

  const body = {
    summary: event.title,
    location: event.location || undefined,
    description: event.description || undefined,
    start: toGoogleTime(event.start, event.allDay, userTimeZone),
    end: toGoogleTime(event.end, event.allDay, userTimeZone),
    reminders: buildReminders(event),
    attendees: attendees.length ? attendees : undefined,
  };
  const params = attendees.length ? "?sendUpdates=all" : "";
  return googleFetch(settings.clientId, `${API}${params}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
