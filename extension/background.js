(() => {
  // src/shared/settings.js
  var BUILT_IN_CLIENT_ID = "629021325380-o8m2nj6kjtab9dj41obj87qqctt0p62f.apps.googleusercontent.com";
  var DEFAULTS = {
    geminiKey: "",
    modelName: "gemini-3.5-flash-lite",
    clientId: BUILT_IN_CLIENT_ID,
    useSample: true,
    jobsSheetUrl: "",
    linkedinSchool: "",
    autofillInfo: ""
  };
  var KEYS = Object.keys(DEFAULTS);
  async function loadSettings() {
    const saved = await chrome.storage.local.get(KEYS);
    const s = { ...DEFAULTS };
    for (const k of KEYS) {
      if (saved[k] !== void 0 && saved[k] !== "") s[k] = saved[k];
    }
    return s;
  }

  // src/shared/errors.js
  var UserError = class extends Error {
    constructor(message) {
      super(message);
      this.name = "UserError";
    }
  };

  // src/shared/auth.js
  var SCOPES = [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/calendar.events"
  ];
  var SCOPE_STRING = SCOPES.join(" ");
  function redirectUrl() {
    return chrome.identity.getRedirectURL();
  }
  async function launchSignIn(clientId, interactive) {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: clientId,
      response_type: "token",
      redirect_uri: redirectUrl(),
      scope: SCOPE_STRING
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
    const expires = Date.now() + Number(params.get("expires_in") || 3600) * 1e3;
    await chrome.storage.session.set({ googleToken: { token, expires, scopes: SCOPE_STRING } });
    return token;
  }
  async function getToken({ clientId, interactive = true, force = false }) {
    if (!force) {
      const { googleToken } = await chrome.storage.session.get("googleToken");
      if (googleToken && googleToken.scopes === SCOPE_STRING && googleToken.expires > Date.now() + 6e4) {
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
  async function signOut() {
    await chrome.storage.session.remove("googleToken");
  }
  var API_NAMES = {
    "gmail.googleapis.com": "Gmail API",
    "sheets.googleapis.com": "Google Sheets API",
    "www.googleapis.com": "Google Calendar API"
  };
  async function googleFetch(clientId, url, options = {}, { interactive = true } = {}) {
    const token = await getToken({ clientId, interactive });
    const res = await fetch(url, {
      ...options,
      headers: { ...options.headers || {}, Authorization: `Bearer ${token}` }
    });
    if (res.status === 401) {
      await signOut();
      throw new UserError("Your Google sign-in expired. Try again, and sign in when Google asks.");
    }
    if (!res.ok) {
      const text = await res.text();
      if (res.status === 403 && /SERVICE_DISABLED|has not been used|is disabled/i.test(text)) {
        const api = API_NAMES[new URL(url).host] ?? "this Google API";
        throw new UserError(`Turn on the ${api} in Google Cloud (APIs & Services \u2192 Library), then try again.`);
      }
      throw new Error(`Google API error ${res.status}: ${text.slice(0, 300)}`);
    }
    return res.status === 204 ? null : res.json();
  }

  // src/shared/concurrency.js
  async function mapLimit(items, limit, fn) {
    const results = new Array(items.length);
    let i = 0;
    async function worker() {
      while (i < items.length) {
        const idx = i++;
        results[idx] = await fn(items[idx]);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
  }

  // src/shared/gmail.js
  var GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
  function decodeEntities(s) {
    return s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  }
  function headersOf(msg) {
    const out = {};
    for (const h of msg.payload?.headers ?? []) out[h.name.toLowerCase()] = h.value;
    return out;
  }

  // src/shared/sample-inbox.js
  var ME = "you@example.com";
  function daysAgo(n) {
    const d = /* @__PURE__ */ new Date();
    d.setDate(d.getDate() - n);
    d.setHours(9, 0, 0, 0);
    return d;
  }
  var EMAILS = [
    [
      "m01",
      "Delta Air Lines <noreply@delta.com>",
      "Your trip confirmation: BOS to DEN",
      12,
      [],
      false,
      "Confirmation #HX7QPL. Flight DL1442 departs Boston (BOS) Thursday Dec 18 at 7:05 AM, arrives Denver (DEN) 10:12 AM. Return DL1189 Sunday Dec 21 at 5:40 PM. Seat 14C."
    ],
    [
      "m02",
      "Amazon.com <shipment-tracking@amazon.com>",
      "Your package has shipped",
      3,
      [],
      true,
      "Your order #112-5532871 (Anker USB-C charger, 2-pack) has shipped via UPS. Tracking number 1Z999AA10123456784. Estimated delivery: Tuesday."
    ],
    [
      "m03",
      "Mike Russo <mike@russoplumbing.com>",
      "Invoice for bathroom work",
      20,
      ["Invoice_1047.pdf"],
      false,
      "Hi, attached is invoice #1047 for the bathroom sink and valve replacement. Total is $640, due within 30 days. Venmo or check is fine. Thanks, Mike"
    ],
    [
      "m04",
      "Parkside Properties <leasing@parksideprops.com>",
      "Lease renewal notice",
      35,
      ["Renewal_Offer.pdf"],
      false,
      "Your current lease at 22 Elm St, Apt 3B ends January 31. We're offering a 12-month renewal at $2,150/month (up from $2,050). Please respond by December 15."
    ],
    [
      "m05",
      "Priya Shah <priya.shah@acmecorp.com>",
      "Q4 deck - can you review slides 8-12?",
      2,
      ["Q4_Review_v3.pptx"],
      true,
      "Hey, could you look over the revenue slides (8-12) before Monday's meeting with leadership? Mostly want a sanity check on the churn numbers. Thanks!"
    ],
    [
      "m06",
      "Bright Smiles Dental <appointments@brightsmiles.com>",
      "Appointment reminder",
      1,
      [],
      true,
      "This is a reminder of your cleaning with Dr. Lee on Wednesday, Dec 3 at 2:30 PM. Reply C to confirm or call 617-555-0182 to reschedule."
    ],
    [
      "m07",
      "Chase <no-reply@chase.com>",
      "Your statement is ready",
      8,
      [],
      false,
      "Your Sapphire card statement is available. New balance: $1,284.17. Minimum payment $35.00 due December 8."
    ],
    [
      "m08",
      "The Morning Brew <crew@morningbrew.com>",
      "Markets wobble, AI stocks rally",
      0,
      [],
      true,
      "Good morning. Here's what's moving markets today..."
    ],
    [
      "m09",
      "Dan Okafor <dan.okafor@gmail.com>",
      "Re: ski trip in January?",
      6,
      [],
      false,
      "I'm in! Jess found a cabin near Killington for Jan 16-19, about $180/person. Can you send her your share by end of next week?"
    ],
    [
      "m10",
      "HR Team <hr@acmecorp.com>",
      "Open enrollment closes Friday",
      10,
      ["2027_Benefits_Guide.pdf"],
      false,
      "Reminder: benefits open enrollment for 2027 closes this Friday. If you don't make changes, your current medical and dental plans will roll over."
    ],
    [
      "m11",
      "UPS <mcinfo@ups.com>",
      "UPS Update: Package scheduled for delivery",
      1,
      [],
      false,
      "Tracking 1Z999AA10123456784 is scheduled for delivery Tuesday by end of day."
    ],
    [
      "m12",
      "Comcast Xfinity <online.communications@xfinity.com>",
      "Your bill is ready",
      15,
      [],
      false,
      "Your Xfinity bill of $89.99 is ready. Autopay will charge your card on December 1."
    ],
    [
      "m13",
      "Mike Russo <mike@russoplumbing.com>",
      "Quote: water heater replacement",
      95,
      ["Quote_WH.pdf"],
      false,
      "As discussed, a 50-gallon gas water heater installed would be $1,850 including haul-away."
    ],
    [
      "m14",
      "Jess Park <jess.park@gmail.com>",
      "Cabin deposit for Killington",
      1,
      [],
      true,
      "Hey! I put down the deposit for the cabin (Jan 16-19). Could you Venmo me your $180 share by Friday? Also, are you okay sharing a room with Dan?"
    ],
    [
      "m15",
      "Mom <linda.cheng@gmail.com>",
      "Thanksgiving?",
      2,
      [],
      true,
      "Hi sweetie, are you coming home for Thanksgiving this year? Let me know by Sunday so I can plan how much food to make. Love you!"
    ],
    [
      "m16",
      "Marcus Lee <marcus.lee@acmecorp.com>",
      "Standup moved to 3pm today",
      0,
      [],
      true,
      "FYI, today's standup is moved to 3pm because of the all-hands. No action needed, same link."
    ],
    [
      "m17",
      "Priya Shah <priya.shah@acmecorp.com>",
      "Re: offsite planning",
      1,
      [],
      true,
      "Adding a few people for visibility. Team leads, please send me your headcount for the offsite by Thursday."
    ]
  ].map(([id, from, subject, days, attachments, unread, body]) => ({
    id,
    from,
    to: ME,
    cc: "",
    subject,
    dt: daysAgo(days),
    attachments,
    unread,
    body
  }));
  var BY_ID = Object.fromEntries(EMAILS.map((e) => [e.id, e]));
  Object.assign(BY_ID.m17, { to: "team-leads@acmecorp.com", cc: ME });
  for (const id of ["m01", "m02", "m06", "m07", "m08", "m10", "m11", "m12"]) BY_ID[id].automated = true;
  var AGE_DAYS = { d: 1, w: 7, m: 30, y: 365 };
  function ageMs(s) {
    const m = /^(\d+)([dwmy])$/.exec(s);
    return m ? Number(m[1]) * AGE_DAYS[m[2]] * 864e5 : 0;
  }
  function parseDate(s) {
    const [y, mo, d] = s.split(/[/-]/).map(Number);
    return new Date(y, mo - 1, d);
  }
  function termMatches(e, term) {
    const t = term.toLowerCase();
    const i = t.indexOf(":");
    if (i > 0) {
      const key = t.slice(0, i), val = t.slice(i + 1);
      switch (key) {
        case "from":
          return e.from.toLowerCase().includes(val);
        case "to":
          return e.to.toLowerCase().includes(val);
        case "subject":
          return e.subject.toLowerCase().includes(val);
        case "filename":
          return e.attachments.some((a) => a.toLowerCase().includes(val));
        case "has":
          return val === "attachment" ? e.attachments.length > 0 : true;
        case "is":
          return val === "unread" ? e.unread : val === "read" ? !e.unread : true;
        case "after":
          return e.dt >= parseDate(val);
        case "before":
          return e.dt < parseDate(val);
        case "newer_than":
          return e.dt >= new Date(Date.now() - ageMs(val));
        case "older_than":
          return e.dt < new Date(Date.now() - ageMs(val));
        case "label":
        case "in":
        case "category":
          return true;
      }
    }
    const text = [e.from, e.subject, e.body, ...e.attachments].join(" ").toLowerCase();
    return text.includes(t);
  }
  function tokenize(query) {
    return [...query.replace(/[()]/g, " ").matchAll(/-?"[^"]*"|\S+/g)].map((m) => m[0].replace(/"/g, ""));
  }
  function matches(e, query) {
    const clauses = [];
    let joinNext = false;
    for (const tok of tokenize(query)) {
      if (tok.toUpperCase() === "OR") {
        joinNext = true;
        continue;
      }
      if (joinNext && clauses.length) clauses[clauses.length - 1].push(tok);
      else clauses.push([tok]);
      joinNext = false;
    }
    return clauses.every(
      (alts) => alts.some((tok) => {
        const negate = tok.startsWith("-") && tok.length > 1;
        return termMatches(e, negate ? tok.slice(1) : tok) !== negate;
      })
    );
  }
  function summary(e) {
    return {
      id: e.id,
      from: e.from,
      subject: e.subject,
      date: e.dt.toDateString(),
      snippet: e.body.slice(0, 120)
    };
  }
  var SampleBackend = class {
    /** Unread emails addressed to you (not just CC'd) from real people. Used by the Replies tab. */
    async directUnread() {
      return EMAILS.filter((e) => e.unread && e.to.includes(ME) && !e.automated).sort((a, b) => b.dt - a.dt).map(summary);
    }
    async search(query, maxResults) {
      return EMAILS.filter((e) => matches(e, query)).sort((a, b) => b.dt - a.dt).slice(0, maxResults).map(summary);
    }
    async read(messageId) {
      const e = EMAILS.find((x) => x.id === messageId);
      return e ? { ...summary(e), to: e.to, body: e.body, attachments: e.attachments } : null;
    }
  };

  // src/features/replies/source.js
  var DIRECT_UNREAD_QUERY = "is:unread in:inbox to:me newer_than:30d -category:promotions -category:social -category:updates -category:forums";
  var MAX_EMAILS = 25;
  var AUTOMATED_SENDER = /(no-?reply|do-?not-?reply|notifications?@|notify@|mailer-daemon|newsletter|alerts?@|updates?@|marketing@|news@|digest@|careers?@|recruiting@|talent@|jobs?@|applications?@|ta@|hr@|@[a-z0-9.-]*(myworkday|greenhouse|lever\.co|smartrecruiters|icims|taleo|successfactors|jobvite|workable|ashbyhq|bamboohr)\.)/i;
  function looksAutomated(h) {
    return Boolean(
      h["list-unsubscribe"] || h["list-id"] || /bulk|list|junk/i.test(h["precedence"] ?? "") || h["auto-submitted"] && h["auto-submitted"] !== "no" || AUTOMATED_SENDER.test(h["from"] ?? "")
    );
  }
  async function findDirectUnread(settings, { interactive = true } = {}) {
    if (settings.useSample) return new SampleBackend().directUnread();
    const get = (path) => googleFetch(settings.clientId, GMAIL_API + path, {}, { interactive });
    const me = (await get("/profile")).emailAddress.toLowerCase();
    const params = new URLSearchParams({ q: DIRECT_UNREAD_QUERY, maxResults: String(MAX_EMAILS) });
    const refs = (await get(`/messages?${params}`)).messages ?? [];
    const headerNames = ["From", "To", "Cc", "Subject", "Date", "List-Unsubscribe", "List-Id", "Precedence", "Auto-Submitted"];
    const query = "format=metadata&" + headerNames.map((n) => `metadataHeaders=${n}`).join("&");
    const msgs = await mapLimit(refs, 5, (r) => get(`/messages/${r.id}?${query}`));
    return msgs.map((msg) => ({ msg, h: headersOf(msg) })).filter(({ h }) => (h.to ?? "").toLowerCase().includes(me) && !looksAutomated(h)).map(({ msg, h }) => ({
      id: msg.id,
      from: h.from ?? "",
      subject: h.subject ?? "(no subject)",
      date: h.date ?? "",
      snippet: decodeEntities(msg.snippet ?? "")
    }));
  }

  // src/features/replies/cache.js
  var KEY = "repliesChecked";
  var DISMISSED_KEY = "repliesDismissed";
  async function loadVerdicts() {
    return (await chrome.storage.local.get(KEY))[KEY] ?? {};
  }
  async function loadDismissed() {
    return (await chrome.storage.local.get(DISMISSED_KEY))[DISMISSED_KEY] ?? {};
  }

  // src/features/replies/badge.js
  async function updateBadge(settings, { emails, interactive = true } = {}) {
    const list = emails ?? await findDirectUnread(settings, { interactive });
    const verdicts = await loadVerdicts();
    const dismissed = await loadDismissed();
    const count = list.filter((e) => (verdicts[e.id]?.needsReply ?? true) && !dismissed[e.id]).length;
    await chrome.action.setBadgeBackgroundColor({ color: "#d93025" });
    await chrome.action.setBadgeText({ text: count ? String(count) : "" });
    return count;
  }

  // src/features/replies/background.js
  var background_default = {
    alarm: "replies-badge",
    periodMinutes: 30,
    async run(settings) {
      try {
        await updateBadge(settings, { interactive: false });
      } catch {
      }
    }
  };

  // src/background.js
  var BACKGROUND_JOBS = [background_default];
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
})();
