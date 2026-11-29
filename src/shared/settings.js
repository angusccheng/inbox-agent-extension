// Settings saved in Chrome's storage on this computer.

// The Google sign-in client for this extension. Not a secret: it only identifies the app.
// Friends use the same one, so they only need to paste their own Gemini key.
export const BUILT_IN_CLIENT_ID =
  "629021325380-o8m2nj6kjtab9dj41obj87qqctt0p62f.apps.googleusercontent.com";

export const DEFAULTS = {
  geminiKey: "",
  modelName: "gemini-3.5-flash-lite",
  clientId: BUILT_IN_CLIENT_ID,
  useSample: true,
  jobsSheetUrl: "",
  linkedinSchool: "",
  autofillInfo: "",
};

const KEYS = Object.keys(DEFAULTS);

export async function loadSettings() {
  const saved = await chrome.storage.local.get(KEYS);
  const s = { ...DEFAULTS };
  for (const k of KEYS) {
    // Empty strings fall back to the default (e.g. a blank client ID → the built-in one).
    if (saved[k] !== undefined && saved[k] !== "") s[k] = saved[k];
  }
  return s;
}

export async function saveSettings(settings) {
  const clean = {};
  for (const k of KEYS) clean[k] = settings[k];
  await chrome.storage.local.set(clean);
  return loadSettings();
}
