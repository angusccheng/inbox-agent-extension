// Small helpers for building the panel's HTML.

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Tiny markdown: **bold**, *italic*, `code`, and bullet lists. */
export function renderMarkdown(text) {
  const inline = (s) =>
    escapeHtml(s)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\s][^*]*?)\*/g, "$1<em>$2</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  let html = "", inList = false;
  for (const line of String(text).split("\n")) {
    const bullet = /^\s*[*-]\s+(.*)/.exec(line);
    if (bullet) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(bullet[1])}</li>`;
    } else {
      if (inList) { html += "</ul>"; inList = false; }
      if (line.trim()) html += `<p>${inline(line)}</p>`;
    }
  }
  if (inList) html += "</ul>";
  return html;
}

/** Create an element from an HTML string. */
export function html(markup) {
  const t = document.createElement("template");
  t.innerHTML = markup.trim();
  return t.content.firstElementChild;
}

// Line icons on a 24x24 grid, drawn in the current text color.
const ICONS = {
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16.2v.1"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  chat: '<path d="M20.5 11.5a8 8 0 0 1-11.7 7.1L4 20l1.4-4.6A8 8 0 1 1 20.5 11.5z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5M4 4v4.5h4.5M12 8v4.3l3 1.7"/>',
  jobs: '<rect x="3.5" y="7.5" width="17" height="12.5" rx="2.5"/><path d="M8.5 7.5V6A2 2 0 0 1 10.5 4h3A2 2 0 0 1 15.5 6v1.500M3.5 13h17"/>',
  key: '<circle cx="8" cy="15.5" r="4"/><path d="M11 12.500L19.5 4M16 7.500l3 3"/>',
  page: '<path d="M14 3.500H7.500a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8zM14 3.500V8h4.500M9 13h6M9 16.500h4"/>',
  pencil: '<path d="M4 20l1-4.500L16 4.500a2.1 2.1 0 0 1 3 3L8.5 18.500zM14 6.500l3 3"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.800a3.5 3.5 0 0 1 0 6.400M18 14.200a6.5 6.5 0 0 1 3.5 5.8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.6-5.900L20 8.500M20 4v4.500h-4.5"/>',
  reply: '<path d="M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6v1"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.8"/><circle cx="8" cy="17" r="2.8"/>',
};

/** An icon as an SVG string. Decorative: the button around it needs its own text or aria-label. */
export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

/** A centered message for when there's nothing to show. The text is plain text, not HTML. */
export function emptyState(iconName, title, text = "") {
  return html(`<div class="empty-state">
    <div class="badge">${icon(iconName)}</div>
    <h2>${escapeHtml(title)}</h2>
    <p>${escapeHtml(text)}</p>
  </div>`);
}

/** The "add your API key" message, with a button that opens Settings. */
export function needsKeyState(app) {
  const el = emptyState("key", "Add your Gemini API key", "You need a key before the assistant can read your inbox.");
  const button = html(`<button type="button" class="primary">Open Settings</button>`);
  button.addEventListener("click", () => app.openSettings());
  el.append(button);
  return el;
}

/** Update a .status-line. Text ending in "…" means work is in progress, so it gets a spinner. */
export function showStatus(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle("error", isError);
  el.classList.toggle("busy", !isError && text.endsWith("…"));
}
