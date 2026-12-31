// Reads from and appends to the user's job tracker Google Sheet.
// Columns come from the sheet's own header row (e.g. Name, Role, Date Applied, Status, Alumni),
// so this works with whatever columns the user already has.

import { googleFetch } from "../../shared/auth.js";
import { UserError } from "../../shared/errors.js";
import { companiesMatch, rolesMatch } from "./match.js";

const API = "https://sheets.googleapis.com/v4/spreadsheets";

/** Pull the spreadsheet id and gid (tab) out of a Google Sheets URL. */
export function parseSheetUrl(url) {
  const idMatch = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(url || "");
  if (!idMatch) {
    throw new UserError("That doesn't look like a Google Sheets link. Open Settings and paste the tracker sheet's URL.");
  }
  const gidMatch = /[?&#]gid=(\d+)/.exec(url);
  return { spreadsheetId: idMatch[1], gid: gidMatch ? Number(gidMatch[1]) : 0 };
}

function quote(title) {
  return `'${title.replace(/'/g, "''")}'`;
}

/** The sheet (tab)'s title and numeric id for a gid; the API addresses ranges by title, formatting by id. */
async function sheetInfo(settings, spreadsheetId, gid) {
  const meta = await googleFetch(settings.clientId, `${API}/${spreadsheetId}?fields=sheets.properties`, {});
  const sheet = meta.sheets.find((s) => s.properties.sheetId === gid) ?? meta.sheets[0];
  return { title: sheet.properties.title, sheetId: sheet.properties.sheetId };
}

/** { spreadsheetId, sheetId, title, headers, rows } — rows are the existing data rows (no header). */
export async function loadTracker(settings) {
  if (!settings.jobsSheetUrl) throw new UserError("Add your job tracker sheet's URL in Settings first.");
  const { spreadsheetId, gid } = parseSheetUrl(settings.jobsSheetUrl);
  const { title, sheetId } = await sheetInfo(settings, spreadsheetId, gid);
  const range = `${quote(title)}!A1:Z`;
  const { values = [] } = await googleFetch(settings.clientId, `${API}/${spreadsheetId}/values/${encodeURIComponent(range)}`, {});
  const [headers = [], ...rows] = values;
  return { spreadsheetId, sheetId, title, headers, rows };
}

/** Which columns hold the company, role, and date (-1 if the sheet doesn't have one). */
function columnsOf(headers) {
  return {
    name: headers.findIndex((h) => /name|company/i.test(h)),
    role: headers.findIndex((h) => /role|title|position/i.test(h)),
    date: headers.findIndex((h) => /date/i.test(h)),
  };
}

/**
 * Every tracker row for this company: [{ company, role, date, statusKey, sameRole }].
 * statusKeys is what loadStatusColors() returns: one status per row, in row order.
 */
export function companyRows({ headers, rows }, statusKeys, company, role) {
  const col = columnsOf(headers);
  if (col.name < 0) return [];
  return rows
    .map((row, i) => ({
      company: row[col.name] ?? "",
      role: row[col.role] ?? "",
      date: row[col.date] ?? "",
      statusKey: statusKeys[i] ?? null,
      sameRole: rolesMatch(row[col.role], role),
    }))
    .filter((r) => companiesMatch(r.company, company));
}

/**
 * The first row that looks like this same job, even if it's worded differently, or null. Applying
 * to the same company for a different role (common — e.g. two Amazon rows) is not a duplicate.
 */
export function findDuplicate(tracker, company, role) {
  return companyRows(tracker, [], company, role).find((r) => r.sameRole) ?? null;
}

/** Build one row matching the sheet's own column order. Unrecognized columns (Status, Alumni...) are left blank. */
export function buildRow(headers, { company, role, dateApplied }) {
  return headers.map((h) => {
    const key = h.trim().toLowerCase();
    if (/name|company/.test(key)) return company;
    if (/role|title|position/.test(key)) return role;
    if (/date/.test(key)) return dateApplied;
    return "";
  });
}

/** Appends the row and returns its 0-based row index, for formatting afterward. */
export async function appendRow({ spreadsheetId, title }, settings, row) {
  const range = `${quote(title)}!A1`;
  const res = await googleFetch(
    settings.clientId,
    `${API}/${spreadsheetId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [row] }) }
  );
  const rowMatch = /![A-Z]+(\d+)/.exec(res?.updates?.updatedRange ?? "");
  return rowMatch ? Number(rowMatch[1]) - 1 : null;
}

// The light-orange fill the tracker already uses for a row that's still waiting on a response.
const WAITING_COLOR = { red: 1, green: 0.8980392, blue: 0.6 };

/** Color the new row's Status cell to match the sheet's own "still waiting" convention. */
export async function highlightStatus({ spreadsheetId, sheetId, headers }, settings, rowIndex) {
  if (rowIndex == null) return;
  const statusCol = headers.findIndex((h) => /status/i.test(h));
  if (statusCol < 0) return;
  await googleFetch(settings.clientId, `${API}/${spreadsheetId}:batchUpdate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: [
        {
          repeatCell: {
            range: { sheetId, startRowIndex: rowIndex, endRowIndex: rowIndex + 1, startColumnIndex: statusCol, endColumnIndex: statusCol + 1 },
            cell: { userEnteredFormat: { backgroundColor: WAITING_COLOR } },
            fields: "userEnteredFormat.backgroundColor",
          },
        },
      ],
    }),
  });
}

export function sheetLink(spreadsheetId) {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}

/** Today's date as M/D/YY, matching the format most rows in the tracker use. */
export function todayMDY() {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`;
}
