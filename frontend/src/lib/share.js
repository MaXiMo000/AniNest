import { API_BASE } from './http.js';
import { showToast } from './ui.js';

// Share links point at the backend's preview pages (/api/share/...), which
// carry per-page og: tags for WhatsApp/Discord/X and then open the real
// page. See backend/src/routes/share.js. A title with a page built ahead of
// time (scripts/prebuild.mjs lists them in index.html) is shared as that page
// instead: it carries its own preview and opens at once, even while the
// server sleeps.
function hasPrebuiltPage(id) {
  const list = document.getElementById('title-pages');
  return Boolean(list) && JSON.parse(list.textContent).includes(Number(id));
}

export function shareUrl(kind, id, query = null) {
  if (kind === 'anime' && !query && hasPrebuiltPage(id)) return `${window.location.origin}/anime/${Number(id)}`;
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  return `${API_BASE}/api/share/${kind}/${encodeURIComponent(id)}${qs}`;
}

// Native share sheet, else copy the link, else show it.
export async function shareLink(url, title) {
  if (navigator.share) {
    try { await navigator.share({ title, url }); return; } catch (err) { if (err?.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast('Link copied!');
  } catch {
    window.prompt('Copy this link:', url);
  }
}

export function shareButtonHTML(label = '📤 SHARE') {
  return `<button type="button" class="btn-pow btn-pow--outline" data-share>${label}</button>`;
}

export function wireShare(root, { kind, id, title, query = null }) {
  root.querySelectorAll('[data-share]').forEach((btn) => btn.addEventListener('click', () => shareLink(shareUrl(kind, id, query), title)));
}
