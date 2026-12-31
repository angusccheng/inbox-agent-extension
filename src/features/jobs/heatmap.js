// Draws the application graph at the top of the Jobs tab: one square per day, darker for
// busier days, like GitHub's contribution graph. The counting is in activity.js.

import { level, dayToDate, todayNumber } from "./activity.js";
import { html, icon } from "../../shared/ui.js";

const WEEKS = 22; // about five months, which fits the side panel's width
const CELL = 14;  // square + gap, in SVG units
const TOP = 18;   // room for the month names

const format = (day, options) => dayToDate(day).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** summary is what summarize() returns. Reports open/close through onToggle so it can be remembered. */
export function renderHeatmap(summary, { open, onToggle }) {
  const today = todayNumber();
  const start = today - dayToDate(today).getUTCDay() - (WEEKS - 1) * 7; // the Sunday of the first week

  let svg = "", lastMonth = -1, shown = 0;
  for (let day = start; day <= today; day++) {
    const x = Math.floor((day - start) / 7) * CELL;
    const weekday = (day - start) % 7;
    const month = dayToDate(day).getUTCMonth();
    if (weekday === 0 && month !== lastMonth) {
      // Skip a month name with no room before the next one or the edge.
      const roomy = dayToDate(day + 7).getUTCMonth() === month && x <= (WEEKS - 2) * CELL;
      if (roomy) svg += `<text x="${x}" y="10">${format(day, { month: "short" })}</text>`;
      lastMonth = month;
    }
    const count = summary.counts.get(day) ?? 0;
    shown += count;
    const label = `${format(day, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}: ${plural(count, "application")}`;
    svg += `<rect class="l${level(count)}" x="${x}" y="${TOP + weekday * CELL}" width="12" height="12" rx="3" data-label="${label}"/>`;
  }

  const el = html(`<details class="activity"${open ? " open" : ""}>
    <summary>
      <span><strong>${summary.total.toLocaleString()}</strong> application${summary.total === 1 ? "" : "s"}</span>
      <span class="activity-meta">${summary.streak ? `${summary.streak}-day streak` : `${summary.week} this week`}</span>
      ${icon("chevron")}
    </summary>
    <svg viewBox="0 0 ${WEEKS * CELL - 2} ${TOP + 7 * CELL - 2}" role="img"
      aria-label="${plural(shown, "application")} since ${format(start, { month: "long", day: "numeric" })}, ${summary.week} in the last 7 days.">${svg}</svg>
    <div class="activity-foot">
      <span class="activity-tip"></span>
      <span class="activity-legend" aria-hidden="true">Less ${[0, 1, 2, 3, 4].map((l) => `<i class="l${l}"></i>`).join("")} More</span>
    </div>
  </details>`);

  const tip = el.querySelector(".activity-tip");
  const resting = `${summary.week} in the last 7 days${summary.undated ? ` · ${summary.undated} undated` : ""}`;
  tip.textContent = resting;
  const graph = el.querySelector('svg[role="img"]'); // not the arrow icon in the summary
  graph.addEventListener("pointerover", (e) => (tip.textContent = e.target.dataset?.label ?? resting));
  graph.addEventListener("pointerleave", () => (tip.textContent = resting));
  el.addEventListener("toggle", () => onToggle(el.open));
  return el;
}
