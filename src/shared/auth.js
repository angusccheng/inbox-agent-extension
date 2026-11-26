// Google sign-in for every feature, and a fetch helper for Google APIs.

import { UserError } from "./errors.js";

// Everything the extension's features need, approved once at sign-in:
// - Gmail: read-only (can't send, delete, or change email)
// - Sheets: read and update your spreadsheets (for the job tracker)
// - Calendar: view and create events (for adding events + conflict checks)
export const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/calendar.events",
];
const SCOPE_STRING = SCOPES.join(" ");

/** The address Google sends you back to after sign-in (registered in Google Cloud). */
export function redirectUrl() {
  return chrome.identity.getRedirectURL();
}

async function launchSignIn(clientId, interactive) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "token",
    redirect_uri: redirectUrl(),
    scope: SCOPE_STRING,
  }).toString();
  let result;
  try {
    result = await chrome.identity.launchWebAuthFlow({ url: url.href, interactive });
  } catch (e) {
    if (interactive) throw new UserError(`Google sign-in didn't finish: ${e.message}`);
    throw e;
  }
  const params = new URLSearchParams(new URL(result).hash.slice(1));
  if (params.get("error")) throw new UserError(`Google sign-in failed: ${params.get("error")}`);
  const token = params.get("access_token");
  if (!token) throw new UserError("Google sign-in didn't return an access token.");
  const expires = Date.now() + Number(params.get("expires_in") || 3600) * 1000;
  await chrome.storage.session.set({ googleToken: { token, expires, scopes: SCOPE_STRING } });
  return token;
}

/**
 * Get a Google access token. Uses the saved one if it's still valid, then tries
 * signing in silently, and only shows Google's window if that fails (or interactive=true
 * forces a fresh sign-in).
 */
export async function getToken({ clientId, interactive = true, force = false }) {
  if (!force) {
    const { googleToken } = await chrome.storage.session.get("googleToken");
    // A token from an older version with fewer permissions doesn't count.
    if (googleToken && googleToken.scopes === SCOPE_STRING && googleToken.expires > Date.now() + 60_000) {
      return googleToken.token;
    }
    try {
      return await launchSignIn(clientId, false);
    } catch (e) {
      if (!interactive) throw new UserError("Not signed in to Google. Open Settings and click Save.");
    }
  }
  return launchSignIn(clientId, true);
}

export async function signOut() {
  await chrome.storage.session.remove("googleToken");
}

const API_NAMES = {
  "gmail.googleapis.com": "Gmail API",
  "sheets.googleapis.com": "Google Sheets API",
  "www.googleapis.com": "Google Calendar API",
};

/**
 * fetch() for Google APIs: adds the token and turns common errors into clear messages.
 * Pass { interactive: false } from background code so it never pops up a sign-in window.
 */
export async function googleFetch(clientId, url, options = {}, { interactive = true } = {}) {
  const token = await getToken({ clientId, interactive });
  const res = await fetch(url, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    await signOut();
    throw new UserError("Your Google sign-in expired. Try again, and sign in when Google asks.");
  }
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 403 && /SERVICE_DISABLED|has not been used|is disabled/i.test(text)) {
      const api = API_NAMES[new URL(url).host] ?? "this Google API";
      throw new UserError(`Turn on the ${api} in Google Cloud (APIs & Services → Library), then try again.`);
    }
    throw new Error(`Google API error ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.status === 204 ? null : res.json();
}
