// Fills in a job application form using the user's own saved info (Settings → Autofill info).
// Two passes on the page: scan() reads the visible fields and tags each with a temporary id,
// then — after Gemini decides what goes where — fill() writes the values back by that id.
// Never touches password or file fields, and never submits anything.

import * as z from "zod";
import { UserError } from "../../shared/errors.js";

/** Runs in the page. Finds fillable fields, tags each with a data-autofill-id, and describes them. */
function scanFields() {
  const SKIP_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "file", "password"]);
  const out = [];
  let i = 0;
  document.querySelectorAll("input, textarea, select").forEach((el) => {
    const type = (el.type || "").toLowerCase();
    if (SKIP_TYPES.has(type) || el.disabled || el.readOnly) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return; // not visible

    const id = `af-${i++}`;
    el.setAttribute("data-autofill-id", id);
    const label =
      el.labels?.[0]?.innerText?.trim() ||
      el.getAttribute("aria-label") ||
      el.placeholder ||
      el.name ||
      el.id ||
      "";
    const entry = { id, tag: el.tagName.toLowerCase(), type, label: (label || "").trim(), value: el.value };
    if (el.tagName.toLowerCase() === "select") {
      entry.options = Array.from(el.options).map((o) => o.text || o.value);
    }
    out.push(entry);
  });
  return out;
}

/** Runs in the page. Writes { id, value } pairs back into their fields, React-safe. */
function applyFill(mapping) {
  let count = 0;
  for (const { id, value } of mapping) {
    const el = document.querySelector(`[data-autofill-id="${CSS.escape(id)}"]`);
    if (!el) continue;
    if (el.tagName.toLowerCase() === "select") {
      const opt = Array.from(el.options).find((o) => o.value === value || o.text === value);
      if (!opt) continue;
      el.value = opt.value;
    } else {
      const proto = el.tagName.toLowerCase() === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    count++;
  }
  return count;
}

const Mapping = z.object({
  fills: z.array(
    z.object({
      id: z.string().describe("The field's id, exactly as given."),
      value: z.string().describe("The value to put in it. For a select, use one of its exact given options."),
    })
  ),
});

const PROMPT = `You fill in a job application form using the person's own background info.
You're given their info, then a list of form fields found on the page (id, element type, label,
current value, and options for dropdowns).
For each field you can confidently answer from their info, include it with the right value.
Leave out any field you're not confident about — never guess at something you don't know, and
never fill in a field that already has a value you'd just be duplicating or might overwrite
something the person already entered on purpose.
For a dropdown (select), the value must be exactly one of the field's own listed options.`;

/** Scans the page, asks Gemini to map the user's info onto its fields, and fills them in. */
export async function autofillPage(model, settings) {
  if (!settings.autofillInfo?.trim()) {
    throw new UserError("Add your info in Settings → Autofill info first.");
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab.");

  const [{ result: fields }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: scanFields });
  if (!fields.length) return { filledCount: 0, fieldCount: 0 };

  const mapper = model.withStructuredOutput(Mapping, { name: "form_fill", method: "jsonSchema" });
  const { fills } = await mapper.invoke([
    ["system", PROMPT],
    ["human", `My info:\n${settings.autofillInfo}\n\nForm fields:\n${JSON.stringify(fields, null, 2)}`],
  ]);

  const [{ result: filledCount }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: applyFill,
    args: [fills],
  });
  return { filledCount, fieldCount: fields.length };
}
