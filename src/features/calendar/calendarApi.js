// Google Calendar REST calls: checking for overlaps and creating the event, both on the
// user's primary calendar.

import { googleFetch } from "../../shared/auth.js";

const eventsApi = (calendarId) => `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
const CALENDAR_LIST_API = "https://www.googleapis.com/calendar/v3/users/me/calendarList";

function toGoogleTime(value, allDay, timeZone) {
  if (allDay) return { date: value };
  // datetime-local inputs give "YYYY-MM-DDTHH:mm" with no seconds; the API needs full RFC3339.
  const dateTime = /T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  return { dateTime, timeZone };
}

/** Calendars the user can add events to, primary first. */
export async function listCalendars(settings) {
  const params = new URLSearchParams({ minAccessRole: "writer", fields: "items(id,summary,primary)" });
  const { items = [] } = await googleFetch(settings.clientId, `${CALENDAR_LIST_API}?${params}`, {});
  return items
    .map((c) => ({ id: c.id, summary: c.summary || c.id, primary: Boolean(c.primary) }))
    .sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0));
}

/** Events on this calendar that overlap the given (timed) event. All-day events skip this check. */
export async function listConflicts(settings, event, calendarId = "primary") {
  if (event.allDay) return [];
  const params = new URLSearchParams({
    timeMin: new Date(event.start).toISOString(),
    timeMax: new Date(event.end).toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
  });
  const { items = [] } = await googleFetch(settings.clientId, `${eventsApi(calendarId)}?${params}`, {});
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
  // Calendar rejects minutes outside 0–40320 (4 weeks) and non-integers, and allows at most 5.
  const overrides = (event.reminders || [])
    .map((r) => ({ method: r.method, minutes: Math.round(Number(r.minutes)) }))
    .filter((r) => Number.isFinite(r.minutes) && r.minutes >= 0 && r.minutes <= 40320)
    .slice(0, 5);
  return { useDefault: false, overrides };
}

export async function insertEvent(settings, event, userTimeZone, calendarId = "primary") {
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
  return googleFetch(settings.clientId, `${eventsApi(calendarId)}${params}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
