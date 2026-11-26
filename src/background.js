// The extension's background worker. Runs even when the side panel is closed.
//
// Features with background jobs list them here, like FEATURES in sidepanel.js.
// No DOM is available here, and nothing in this file calls Gemini.

import { loadSettings } from "./shared/settings.js";
import replies from "./features/replies/background.js";

const BACKGROUND_JOBS = [replies];

// Open the side panel when you click the toolbar icon.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

function scheduleJobs() {
  for (const job of BACKGROUND_JOBS) {
    chrome.alarms.create(job.alarm, { periodInMinutes: job.periodMinutes, delayInMinutes: 0.1 });
  }
}

chrome.runtime.onInstalled.addListener(scheduleJobs);
chrome.runtime.onStartup.addListener(scheduleJobs);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const job = BACKGROUND_JOBS.find((j) => j.alarm === alarm.name);
  if (job) await job.run(await loadSettings());
});
