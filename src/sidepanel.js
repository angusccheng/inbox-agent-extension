// The side panel: header, settings, tabs, and the list of features.
//
// Each feature lives in src/features/<name>/ and exports { id, title, icon, mount }.
// To add or remove a feature, edit the FEATURES list below. Features don't
// depend on each other, only on src/shared/.

import ask from "./features/ask/index.js";
import replies from "./features/replies/index.js";
import jobs from "./features/jobs/index.js";
import calendar from "./features/calendar/index.js";
import { loadSettings, saveSettings, BUILT_IN_CLIENT_ID } from "./shared/settings.js";
import { getToken, signOut, redirectUrl } from "./shared/auth.js";
import { ChromeStorageSaver } from "./shared/checkpointer.js";
import { reportError, errorMessage } from "./shared/errors.js";
import { icon } from "./shared/ui.js";

const FEATURES = [ask, replies, jobs, calendar];

const $ = (id) => document.getElementById(id);
const els = {
  settings: $("settings"), settingsBtn: $("settingsBtn"), closeSettings: $("closeSettings"), mode: $("mode"),
  geminiKey: $("geminiKey"), modelName: $("modelName"), clientId: $("clientId"),
  useSample: $("useSample"), jobsSheetUrl: $("jobsSheetUrl"), linkedinSchool: $("linkedinSchool"),
  autofillInfo: $("autofillInfo"),
  redirect: $("redirectUrl"), copyRedirect: $("copyRedirect"),
  saveBtn: $("saveBtn"), signInBtn: $("signInBtn"), signOutBtn: $("signOutBtn"),
  status: $("status"), tabs: $("tabs"), features: $("features"),
};

// Shared by every feature.
const app = {
  settings: null,
  checkpointer: new ChromeStorageSaver(), // saved conversations for any LangGraph agent or graph
  openSettings(message, isError = false) {
    els.settings.hidden = false;
    if (message) setStatus(message, isError);
  },
};

const mounted = []; // { feature, panel, tabButton, hooks }

// ---------- Settings ----------

function fillSettingsForm(s) {
  els.geminiKey.value = s.geminiKey;
  els.modelName.value = s.modelName;
  els.clientId.value = s.clientId === BUILT_IN_CLIENT_ID ? "" : s.clientId;
  els.clientId.placeholder = "Built in (leave blank)";
  els.useSample.checked = s.useSample;
  els.jobsSheetUrl.value = s.jobsSheetUrl;
  els.linkedinSchool.value = s.linkedinSchool;
  els.autofillInfo.value = s.autofillInfo;
  els.redirect.value = redirectUrl();
  els.mode.textContent = s.useSample ? "Sample inbox (fake emails)" : "Your Gmail";
}

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle("error", isError);
}

async function onSave() {
  els.saveBtn.disabled = true;
  try {
    app.settings = await saveSettings({
      geminiKey: els.geminiKey.value.trim(),
      modelName: els.modelName.value.trim(),
      clientId: els.clientId.value.trim(),
      useSample: els.useSample.checked,
      jobsSheetUrl: els.jobsSheetUrl.value.trim(),
      linkedinSchool: els.linkedinSchool.value.trim(),
      autofillInfo: els.autofillInfo.value.trim(),
    });
    fillSettingsForm(app.settings);
    mounted.forEach((m) => m.hooks?.onSettingsChanged?.());

    // Using your real Gmail: sign in now, so the first question just works.
    if (!app.settings.useSample) {
      setStatus("Signing in to Google…");
      await getToken({ clientId: app.settings.clientId });
      setStatus("Saved and signed in to Google.");
    } else {
      setStatus("Saved.");
    }
    if (app.settings.geminiKey) setTimeout(() => (els.settings.hidden = true), 800);
  } catch (err) {
    reportError(err);
    setStatus(errorMessage(err), true);
  } finally {
    els.saveBtn.disabled = false;
  }
}

// ---------- Tabs ----------

function showFeature(id) {
  for (const m of mounted) {
    const active = m.feature.id === id;
    m.panel.hidden = !active;
    m.tabButton.classList.toggle("active", active);
    m.tabButton.setAttribute("aria-selected", String(active));
    if (active) m.hooks?.onShow?.();
  }
  chrome.storage.local.set({ lastFeature: id });
}

function mountFeatures(lastFeature) {
  for (const feature of FEATURES) {
    const panel = document.createElement("section");
    panel.className = "feature";
    panel.hidden = true;
    els.features.append(panel);

    const tabButton = document.createElement("button");
    tabButton.type = "button";
    tabButton.className = "tab";
    tabButton.setAttribute("role", "tab");
    tabButton.innerHTML = icon(feature.icon) + feature.title;
    tabButton.addEventListener("click", () => showFeature(feature.id));
    els.tabs.append(tabButton);

    const entry = { feature, panel, tabButton, hooks: null };
    mounted.push(entry);
    entry.hooks = feature.mount(panel, app) ?? null;
  }
  els.tabs.hidden = FEATURES.length < 2; // no tab bar until there's more than one feature
  const first = FEATURES.find((f) => f.id === lastFeature) ?? FEATURES[0];
  showFeature(first.id);
}

// ---------- Start ----------

els.settingsBtn.innerHTML = icon("settings");
els.closeSettings.innerHTML = icon("close");
els.settingsBtn.addEventListener("click", () => {
  els.settings.hidden = !els.settings.hidden;
  setStatus("");
});
els.closeSettings.addEventListener("click", () => (els.settings.hidden = true));
els.saveBtn.addEventListener("click", onSave);
els.copyRedirect.addEventListener("click", async () => {
  await navigator.clipboard.writeText(els.redirect.value);
  setStatus("Redirect URL copied.");
});
els.signInBtn.addEventListener("click", async () => {
  try {
    await getToken({ clientId: app.settings.clientId, force: true });
    setStatus("Signed in to Google.");
  } catch (err) {
    reportError(err);
    setStatus(errorMessage(err), true);
  }
});
els.signOutBtn.addEventListener("click", async () => {
  await signOut();
  setStatus("Signed out.");
});

app.settings = await loadSettings();
fillSettingsForm(app.settings);
const { lastFeature } = await chrome.storage.local.get("lastFeature");
mountFeatures(lastFeature);
if (!app.settings.geminiKey) els.settings.hidden = false;
