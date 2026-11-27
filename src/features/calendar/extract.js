// Pulls calendar event details out of free text (an email, a page, or something typed),
// using Gemini structured output.

import * as z from "zod";

const Extraction = z.object({
  title: z.string().describe("A short event title."),
  start: z
    .string()
    .describe("Start date-time, local to the user's time zone, as YYYY-MM-DDTHH:mm:ss (no offset). Date-only (YYYY-MM-DD) if allDay."),
  end: z
    .string()
    .describe("End date-time, same format as start. If no end is stated, 1 hour after start (or the next day if allDay)."),
  allDay: z.boolean().describe("True for an all-day event with no specific time (a holiday, a trip)."),
  location: z.string().optional().describe("Address or place name, if any."),
  description: z.string().optional().describe("Any other relevant details, kept short."),
  zoneNote: z
    .string()
    .optional()
    .describe(
      "Only set if the source stated a different time zone than the user's own (e.g. '3 PM PT' while the user is in " +
        "Eastern): a short note showing both, like '3:00 PM PT (6:00 PM your time)'. Otherwise leave unset."
    ),
});

const PROMPT = `You read a description of an event (an email, a web page, or something the user
typed) and extract calendar event details.
Today is {today} ({weekday}). The user's time zone is {tz} — write start/end in that zone's local
wall-clock time, with no UTC offset.
Resolve relative dates ("Friday", "next Tuesday") against today.
If the source states a different time zone than the user's own (e.g. "3 PM PT"), convert start/end
into the user's zone, and set zoneNote to show both times. Otherwise leave zoneNote unset.
If no end time is given, make the event 1 hour long.`;

export async function extractEvent(model, { text, userTimeZone }) {
  const extractor = model.withStructuredOutput(Extraction, { name: "calendar_event", method: "jsonSchema" });
  const now = new Date();
  const prompt = PROMPT.replace("{today}", now.toDateString())
    .replace("{weekday}", now.toLocaleDateString(undefined, { weekday: "long" }))
    .replace("{tz}", userTimeZone);
  return extractor.invoke([
    ["system", prompt],
    ["human", (text || "").slice(0, 6000)],
  ]);
}
