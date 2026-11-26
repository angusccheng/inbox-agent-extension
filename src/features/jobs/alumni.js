// Gets the user to LinkedIn's real alumni-filtered results for a company with as little manual
// work as possible. LinkedIn has no public search API, and its "search associated members" box
// only reacts to a genuine keystroke (a basic anti-bot measure — a script-dispatched keydown
// doesn't trigger it), so this automates everything up to that point and leaves the final Enter
// to the user: it finds the company, opens its People tab, and pre-fills the school name.

import { UserError } from "../../shared/errors.js";

function schoolSlug(input) {
  const m = /linkedin\.com\/school\/([^/?#]+)/.exec(input || "");
  return (m ? m[1] : input || "").trim();
}

function schoolName(slug) {
  return slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function waitForTabLoad(tabId) {
  return new Promise((resolve) => {
    function listener(id, info) {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function navigateTab(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await waitForTabLoad(tabId);
  await new Promise((r) => setTimeout(r, 2000)); // LinkedIn renders content client-side after load
}

/** The first company result's LinkedIn slug, read from the companies-search results page. */
function firstCompanySlug() {
  const main = document.querySelector("main") || document.body;
  const a = main.querySelector('a[href*="/company/"]');
  const m = a && /\/company\/([^/?#]+)/.exec(a.href);
  return m ? m[1] : null;
}

/**
 * Fills the People tab's "Search associated members by keyword" box with the school name, so
 * the user only has to press Enter. Doesn't submit it — LinkedIn only acts on a real keystroke.
 */
function fillEmployeeSearch(query) {
  const main = document.querySelector("main") || document.body;
  const input = Array.from(main.querySelectorAll('input[type="text"], input[type="search"]')).find(
    (el) => el.offsetParent !== null
  );
  if (!input) return false;
  const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set;
  input.focus();
  setValue.call(input, query);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

/**
 * Finds the company on LinkedIn, opens its People tab, and fills in the school name. The user
 * presses Enter themselves to run the actual search. Returns the tab so the caller can bring it
 * to the front.
 */
export async function openAlumniSearch(linkedinSchool, { company }) {
  const slug = schoolSlug(linkedinSchool);
  if (!slug) throw new UserError("Add your school's LinkedIn page in Settings first.");
  const school = schoolName(slug);

  const tab = await chrome.tabs.create({ url: "about:blank", active: true });
  await navigateTab(tab.id, `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(company)}`);
  const [{ result: companySlug }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: firstCompanySlug });
  if (!companySlug) throw new UserError(`Couldn't find "${company}" on LinkedIn.`);

  await navigateTab(tab.id, `https://www.linkedin.com/company/${companySlug}/people/`);
  const [{ result: filled }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: fillEmployeeSearch,
    args: [school],
  });
  if (!filled) throw new UserError("Couldn't find the employee search box on LinkedIn's People tab. Search it yourself from there.");
  await chrome.windows.update((await chrome.tabs.get(tab.id)).windowId, { focused: true });
}
