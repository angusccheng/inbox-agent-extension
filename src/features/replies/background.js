// The Replies feature's background job: refresh the badge every 30 minutes.
// Registered in src/background.js. Uses Gmail only (no Gemini), and never shows a sign-in window.

import { updateBadge } from "./badge.js";

export default {
  alarm: "replies-badge",
  periodMinutes: 30,
  async run(settings) {
    try {
      await updateBadge(settings, { interactive: false });
    } catch {
      // Not signed in yet, offline, etc. Leave the badge as it is and try again next time.
    }
  },
};
