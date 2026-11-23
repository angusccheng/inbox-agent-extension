// Read-only Gmail access from the extension, using Google sign-in and the Gmail REST API.

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly"; // read-only: can't send or delete
const API = "https://gmail.googleapis.com/gmail/v1/users/me";

/** The address Google sends you back to after sign-in. Paste it into Google Cloud. */
export function redirectUrl() {
  return chrome.identity.getRedirectURL();
}

async function launchSignIn(clientId, interactive) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "token",
    redirect_uri: redirectUrl(),
    scope: SCOPE,
  }).toString();
  const result = await chrome.identity.launchWebAuthFlow({ url: url.href, interactive });
  const params = new URLSearchParams(new URL(result).hash.slice(1));
  if (params.get("error")) throw new Error(`Google sign-in failed: ${params.get("error")}`);
  const token = params.get("access_token");
  if (!token) throw new Error("Google sign-in didn't return an access token.");
  const expires = Date.now() + Number(params.get("expires_in") || 3600) * 1000;
  await chrome.storage.session.set({ gmailToken: { token, expires } });
  return token;
}

/**
 * Get a Gmail access token. Tries silently first (works if you've signed in before),
 * and only shows Google's sign-in window if needed.
 */
export async function getToken({ clientId, interactive = true }) {
  const { gmailToken } = await chrome.storage.session.get("gmailToken");
  if (gmailToken && gmailToken.expires > Date.now() + 60_000) return gmailToken.token;
  if (!clientId) throw new Error("Add your Google client ID in Settings first.");
  try {
    return await launchSignIn(clientId, false);
  } catch (e) {
    if (!interactive) throw e;
    return await launchSignIn(clientId, true);
  }
}

export async function signOut() {
  await chrome.storage.session.remove("gmailToken");
}

function decodeBase64Url(data) {
  const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8").decode(bytes);
}

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style").forEach((el) => el.remove());
  return (doc.body?.innerText || doc.body?.textContent || "").replace(/\n\s*\n+/g, "\n\n").trim();
}

function decodeHtmlEntities(s) {
  const t = document.createElement("textarea");
  t.innerHTML = s;
  return t.value;
}

function headersOf(msg) {
  const out = {};
  for (const h of msg.payload?.headers ?? []) out[h.name.toLowerCase()] = h.value;
  return out;
}

/** Walk the email's parts: prefer plain text, fall back to HTML, and collect attachment names. */
function extractBody(payload) {
  const plain = [], rich = [], attachments = [];
  (function walk(part) {
    const data = part.body?.data;
    if (part.filename) attachments.push(part.filename);
    else if (part.mimeType === "text/plain" && data) plain.push(decodeBase64Url(data));
    else if (part.mimeType === "text/html" && data) rich.push(decodeBase64Url(data));
    (part.parts ?? []).forEach(walk);
  })(payload ?? {});
  const body = plain.length ? plain.join("\n").trim() : htmlToText(rich.join("\n"));
  return { body, attachments };
}

export class GmailBackend {
  constructor({ clientId }) {
    this.clientId = clientId;
  }

  async #get(path, params = {}) {
    const token = await getToken({ clientId: this.clientId });
    const url = new URL(API + path);
    for (const [k, v] of Object.entries(params)) {
      (Array.isArray(v) ? v : [v]).forEach((x) => url.searchParams.append(k, x));
    }
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) {
      await signOut();
      throw new Error("Your Gmail sign-in expired. Click Sign in and try again.");
    }
    if (!res.ok) throw new Error(`Gmail API error ${res.status}: ${await res.text()}`);
    return res.json();
  }

  async search(query, maxResults) {
    const list = await this.#get("/messages", { q: query, maxResults });
    const refs = list.messages ?? [];
    // Fetch the headers of each result in parallel.
    const msgs = await Promise.all(
      refs.map((r) =>
        this.#get(`/messages/${r.id}`, {
          format: "metadata",
          metadataHeaders: ["From", "To", "Subject", "Date"],
        })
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
