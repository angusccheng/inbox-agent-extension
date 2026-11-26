// A fake inbox for trying the extension without signing in to Gmail.
// Same emails as the Python version. Understands a useful subset of Gmail search syntax.

const ME = "you@example.com";

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(9, 0, 0, 0);
  return d;
}

const EMAILS = [
  ["m01", "Delta Air Lines <noreply@delta.com>", "Your trip confirmation: BOS to DEN", 12, [], false,
    "Confirmation #HX7QPL. Flight DL1442 departs Boston (BOS) Thursday Dec 18 at 7:05 AM, arrives Denver (DEN) 10:12 AM. Return DL1189 Sunday Dec 21 at 5:40 PM. Seat 14C."],
  ["m02", "Amazon.com <shipment-tracking@amazon.com>", "Your package has shipped", 3, [], true,
    "Your order #112-5532871 (Anker USB-C charger, 2-pack) has shipped via UPS. Tracking number 1Z999AA10123456784. Estimated delivery: Tuesday."],
  ["m03", "Mike Russo <mike@russoplumbing.com>", "Invoice for bathroom work", 20, ["Invoice_1047.pdf"], false,
    "Hi, attached is invoice #1047 for the bathroom sink and valve replacement. Total is $640, due within 30 days. Venmo or check is fine. Thanks, Mike"],
  ["m04", "Parkside Properties <leasing@parksideprops.com>", "Lease renewal notice", 35, ["Renewal_Offer.pdf"], false,
    "Your current lease at 22 Elm St, Apt 3B ends January 31. We're offering a 12-month renewal at $2,150/month (up from $2,050). Please respond by December 15."],
  ["m05", "Priya Shah <priya.shah@acmecorp.com>", "Q4 deck - can you review slides 8-12?", 2, ["Q4_Review_v3.pptx"], true,
    "Hey, could you look over the revenue slides (8-12) before Monday's meeting with leadership? Mostly want a sanity check on the churn numbers. Thanks!"],
  ["m06", "Bright Smiles Dental <appointments@brightsmiles.com>", "Appointment reminder", 1, [], true,
    "This is a reminder of your cleaning with Dr. Lee on Wednesday, Dec 3 at 2:30 PM. Reply C to confirm or call 617-555-0182 to reschedule."],
  ["m07", "Chase <no-reply@chase.com>", "Your statement is ready", 8, [], false,
    "Your Sapphire card statement is available. New balance: $1,284.17. Minimum payment $35.00 due December 8."],
  ["m08", "The Morning Brew <crew@morningbrew.com>", "Markets wobble, AI stocks rally", 0, [], true,
    "Good morning. Here's what's moving markets today..."],
  ["m09", "Dan Okafor <dan.okafor@gmail.com>", "Re: ski trip in January?", 6, [], false,
    "I'm in! Jess found a cabin near Killington for Jan 16-19, about $180/person. Can you send her your share by end of next week?"],
  ["m10", "HR Team <hr@acmecorp.com>", "Open enrollment closes Friday", 10, ["2027_Benefits_Guide.pdf"], false,
    "Reminder: benefits open enrollment for 2027 closes this Friday. If you don't make changes, your current medical and dental plans will roll over."],
  ["m11", "UPS <mcinfo@ups.com>", "UPS Update: Package scheduled for delivery", 1, [], false,
    "Tracking 1Z999AA10123456784 is scheduled for delivery Tuesday by end of day."],
  ["m12", "Comcast Xfinity <online.communications@xfinity.com>", "Your bill is ready", 15, [], false,
    "Your Xfinity bill of $89.99 is ready. Autopay will charge your card on December 1."],
  ["m13", "Mike Russo <mike@russoplumbing.com>", "Quote: water heater replacement", 95, ["Quote_WH.pdf"], false,
    "As discussed, a 50-gallon gas water heater installed would be $1,850 including haul-away."],
  ["m14", "Jess Park <jess.park@gmail.com>", "Cabin deposit for Killington", 1, [], true,
    "Hey! I put down the deposit for the cabin (Jan 16-19). Could you Venmo me your $180 share by Friday? Also, are you okay sharing a room with Dan?"],
  ["m15", "Mom <linda.cheng@gmail.com>", "Thanksgiving?", 2, [], true,
    "Hi sweetie, are you coming home for Thanksgiving this year? Let me know by Sunday so I can plan how much food to make. Love you!"],
  ["m16", "Marcus Lee <marcus.lee@acmecorp.com>", "Standup moved to 3pm today", 0, [], true,
    "FYI, today's standup is moved to 3pm because of the all-hands. No action needed, same link."],
  ["m17", "Priya Shah <priya.shah@acmecorp.com>", "Re: offsite planning", 1, [], true,
    "Adding a few people for visibility. Team leads, please send me your headcount for the offsite by Thursday."],
].map(([id, from, subject, days, attachments, unread, body]) => ({
  id, from, to: ME, cc: "", subject, dt: daysAgo(days), attachments, unread, body,
}));

// Extra details for testing the Replies tab: who's CC'd, and which senders are automated.
const BY_ID = Object.fromEntries(EMAILS.map((e) => [e.id, e]));
Object.assign(BY_ID.m17, { to: "team-leads@acmecorp.com", cc: ME }); // you're only CC'd
for (const id of ["m01", "m02", "m06", "m07", "m08", "m10", "m11", "m12"]) BY_ID[id].automated = true;

const AGE_DAYS = { d: 1, w: 7, m: 30, y: 365 };

function ageMs(s) {
  const m = /^(\d+)([dwmy])$/.exec(s);
  return m ? Number(m[1]) * AGE_DAYS[m[2]] * 86_400_000 : 0;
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
      case "from": return e.from.toLowerCase().includes(val);
      case "to": return e.to.toLowerCase().includes(val);
      case "subject": return e.subject.toLowerCase().includes(val);
      case "filename": return e.attachments.some((a) => a.toLowerCase().includes(val));
      case "has": return val === "attachment" ? e.attachments.length > 0 : true;
      case "is": return val === "unread" ? e.unread : val === "read" ? !e.unread : true;
      case "after": return e.dt >= parseDate(val);
      case "before": return e.dt < parseDate(val);
      case "newer_than": return e.dt >= new Date(Date.now() - ageMs(val));
      case "older_than": return e.dt < new Date(Date.now() - ageMs(val));
      case "label": case "in": case "category": return true; // not modeled
    }
  }
  const text = [e.from, e.subject, e.body, ...e.attachments].join(" ").toLowerCase();
  return text.includes(t);
}

function tokenize(query) {
  // Split on spaces, keeping "quoted phrases" together.
  return [...query.replace(/[()]/g, " ").matchAll(/-?"[^"]*"|\S+/g)].map((m) => m[0].replace(/"/g, ""));
}

function matches(e, query) {
  const clauses = []; // each clause = list of alternatives joined by OR
  let joinNext = false;
  for (const tok of tokenize(query)) {
    if (tok.toUpperCase() === "OR") { joinNext = true; continue; }
    if (joinNext && clauses.length) clauses[clauses.length - 1].push(tok);
    else clauses.push([tok]);
    joinNext = false;
  }
  return clauses.every((alts) =>
    alts.some((tok) => {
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
    snippet: e.body.slice(0, 120),
  };
}

export class SampleBackend {
  /** Unread emails addressed to you (not just CC'd) from real people. Used by the Replies tab. */
  async directUnread() {
    return EMAILS.filter((e) => e.unread && e.to.includes(ME) && !e.automated)
      .sort((a, b) => b.dt - a.dt)
      .map(summary);
  }

  async search(query, maxResults) {
    return EMAILS.filter((e) => matches(e, query))
      .sort((a, b) => b.dt - a.dt)
      .slice(0, maxResults)
      .map(summary);
  }

  async read(messageId) {
    const e = EMAILS.find((x) => x.id === messageId);
    return e ? { ...summary(e), to: e.to, body: e.body, attachments: e.attachments } : null;
  }
}
