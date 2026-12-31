// Read-only Gmail access through the Gmail REST API.

import { googleFetch } from "./auth.js";

export const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";

function decodeBase64Url(data) {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8").decode(bytes);
}

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style").forEach((el) => el.remove());
  // This document is never displayed, so line breaks have to be added or words run together.
  doc.querySelectorAll("br, p, div, tr, td, th, li, h1, h2, h3, h4, h5, h6").forEach((el) => el.after("\n"));
  return (doc.body?.innerText || doc.body?.textContent || "").replace(/\n\s*\n+/g, "\n\n").trim();
}

function decodeHtmlEntities(s) {
  return new DOMParser().parseFromString(s, "text/html").documentElement.textContent ?? s;
}

/** Decodes the entities in Gmail's preview text without the DOM, so the background job can use it too. */
export function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** The email's headers, with lowercase names. */
export function headersOf(msg) {
  const out = {};
  for (const h of msg.payload?.headers ?? []) out[h.name.toLowerCase()] = h.value;
  return out;
}

/** Walk the email's parts: prefer plain text, fall back to HTML, and collect attachment names. */
export function extractBody(payload) {
  const plain = [], rich = [], attachments = [];
  (function walk(part) {
    const data = part.body?.data;
    if (part.filename) attachments.push(part.filename);
    else if (part.mimeType === "text/plain" && data) plain.push(decodeBase64Url(data));
    else if (part.mimeType === "text/html" && data) rich.push(decodeBase64Url(data));
    (part.parts ?? []).forEach(walk);
  })(payload ?? {});
  const body = plain.join("\n").trim() || htmlToText(rich.join("\n"));
  return { body, attachments };
}

export class GmailBackend {
  constructor({ clientId }) {
    this.clientId = clientId;
  }

  #get(path, params = {}) {
    const url = new URL(GMAIL_API + path);
    for (const [k, v] of Object.entries(params)) {
      (Array.isArray(v) ? v : [v]).forEach((x) => url.searchParams.append(k, x));
    }
    return googleFetch(this.clientId, url.href);
  }

  async search(query, maxResults) {
    const list = await this.#get("/messages", { q: query, maxResults });
    const refs = list.messages ?? [];
    // Fetch the headers of each result in parallel.
    const msgs = await Promise.all(
      refs.map((r) =>
        this.#get(`/messages/${r.id}`, { format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date"] })
      )
    );
    return msgs.map((msg) => {
      const h = headersOf(msg);
      return {
        id: msg.id,
        from: h.from ?? "",
        subject: h.subject ?? "",
        date: h.date ?? "",
        snippet: decodeHtmlEntities(msg.snippet ?? ""),
      };
    });
  }

  async read(messageId) {
    let msg;
    try {
      msg = await this.#get(`/messages/${encodeURIComponent(messageId)}`, { format: "full" });
    } catch (e) {
      if (String(e.message).includes("404")) return null;
      throw e;
    }
    const h = headersOf(msg);
    const { body, attachments } = extractBody(msg.payload);
    return { id: msg.id, from: h.from ?? "", to: h.to ?? "", subject: h.subject ?? "", date: h.date ?? "", body, attachments };
  }
}
