// Path router on the History API: '/browse?q=naruto' -> { path: '/browse', params }.
// Every page has a real URL that search engines can index; the static host
// answers any path with index.html (render.yaml), except the pages the build
// wrote ahead of time, at their addresses ending in a slash (pageAddress.js).
// Links to the old hash URLs (#/anime/123, in emails, bookmarks and shared
// posts) still work: they are rewritten to the path form in place, without a
// request, so a token in one never reaches a server.
//
// Internal links are plain <a href="/..."> elements; a click on one is
// handled here without a page load. Pages that hold timers or key handlers
// listen for the 'routechange' event on window to clean up.

import { addressOf } from './pageAddress.js';

const routes = [];
let notFoundHandler = () => {};
// index.html's <title>, for pages that don't name themselves. Not read from
// the document: a page built ahead of time starts with its own title.
const DEFAULT_TITLE = 'AniNest — Your Anime & Manga Home Base';

export function route(pattern, handler) {
  // pattern like '/anime/:id'
  const paramNames = [];
  const regex = new RegExp(
    '^' + pattern.replace(/:[^/]+/g, (m) => { paramNames.push(m.slice(1)); return '([^/]+)'; }) + '$'
  );
  routes.push({ regex, paramNames, handler });
}

export function notFound(handler) { notFoundHandler = handler; }

export function currentQuery() {
  return new URLSearchParams(window.location.search);
}

const withoutSlash = (pathname) => pathname.replace(/(.)\/+$/, '$1');

// The page's path, without a trailing slash: /anime/1/ and /anime/1 are one page.
export function currentPath() {
  return withoutSlash(window.location.pathname || '/');
}

// Drops the query from the address bar, for pages that read a one-time token
// from it: the token then isn't kept in history or sent on as a Referer.
export function clearQuery() {
  window.history.replaceState(window.history.state, '', window.location.pathname);
}

// '/x', '#/x' (the old form) or a full same-origin URL -> the page's own
// address and query ('/x?query', or '/x/?query' for a page built ahead of
// time, see pageAddress.js), or null for anything that isn't a page of this app.
export function appPath(href) {
  if (typeof href !== 'string' || !href) return null;
  const raw = href.startsWith('#/') ? href.slice(1) : href;
  let url;
  try { url = new URL(raw, window.location.origin); } catch { return null; }
  if (url.origin !== window.location.origin || url.pathname.startsWith('/api/')) return null;
  return addressOf(withoutSlash(url.pathname)) + url.search;
}

// Each navigation renders into a fresh container inside the outlet. A page
// still loading when the user moves on then finishes into a detached
// element instead of overwriting the page they moved to.
let outlet = null;
// Asked before each page draws: a promise to wait for first (showing what it
// likes in the page's container meanwhile), or null to draw at once.
let waitFor = () => null;

async function dispatch({ restoreY = null } = {}) {
  const path = currentPath();
  const params = currentQuery();
  window.dispatchEvent(new Event('routechange'));
  if (restoreY == null) window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  document.body.classList.remove('nav-open');
  document.querySelectorAll('.nav-dropdown.is-open').forEach((d) => d.classList.remove('is-open'));
  highlightNav(path, params);
  // Pages that name themselves set document.title while rendering; the rest
  // would otherwise keep the previous page's title.
  document.title = DEFAULT_TITLE;
  // The address bar and search engines get the page's own address, even when
  // the visit began at the other form (an old link without the slash).
  const address = addressOf(path);
  if (address !== window.location.pathname) {
    window.history.replaceState(window.history.state, '', address + window.location.search + window.location.hash);
  }
  setCanonical(address + window.location.search);

  for (const r of routes) {
    const match = r.regex.exec(path);
    if (match) {
      const namedParams = {};
      r.paramNames.forEach((name, i) => { namedParams[name] = decodeURIComponent(match[i + 1]); });
      // A link built from a missing value (/manga/undefined, /anime/NaN) is
      // a broken link, not a page to fetch: show the not-found page instead of
      // a misleading "the API is rate-limited, retry" error.
      if (Object.values(namedParams).some((v) => /^(undefined|null|nan)$/i.test(v.trim()))) break;
      const root = document.createElement('div');
      outlet.replaceChildren(root);
      const gate = waitFor(path, root);
      if (gate) {
        await gate;
        if (!root.isConnected) return; // the visitor moved on meanwhile
      }
      await r.handler({ params, path: namedParams, root });
      // Wait a frame so the just-rendered page has its real layout height
      // before scrolling into it (images still load later, but a rough
      // restore beats none).
      if (restoreY != null) requestAnimationFrame(() => window.scrollTo({ top: restoreY, behavior: 'auto' }));
      return;
    }
  }
  notFoundHandler();
}

// One canonical address per page, for search engines.
function setCanonical(path) {
  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.append(link);
  }
  link.href = window.location.origin + path;
}

// Detail pages light up their section's link too (an anime page -> Anime).
const SECTION_OF = [['/anime/', '/browse'], ['/manga/', '/manga'], ['/novel/', '/novels'], ['/vn', '/novels'], ['/games/', '/games']];

function highlightNav(path, params) {
  const full = params.toString() ? `${path}?${params.toString()}` : path;
  const section = SECTION_OF.find(([prefix]) => path.startsWith(prefix))?.[1];
  document.querySelectorAll('.main-nav a[data-route]').forEach((a) => {
    const target = a.getAttribute('data-route');
    const isHome = target === '/' && path === '/';
    a.classList.toggle('active', isHome || target === full || target === section
      || (['/browse', '/manga', '/novels'].includes(target) && path === target));
  });
}

// The page's scroll position goes into its history entry, so Back and
// Forward return to where the visitor was (a fresh link click starts at the top).
function rememberScroll() {
  window.history.replaceState({ ...window.history.state, scrollY: window.scrollY }, '');
}

export function navigate(href, { replace = false } = {}) {
  const path = appPath(href);
  if (!path) { window.location.assign(href); return; }
  if (path === window.location.pathname + window.location.search && !replace) { dispatch(); return; }
  rememberScroll();
  window.history[replace ? 'replaceState' : 'pushState']({}, '', path);
  dispatch();
}

function onLinkClick(e) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href]');
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
  const href = a.getAttribute('href');
  // Links inside the page itself (#reviews) keep their default behaviour.
  if (href.startsWith('#') && !href.startsWith('#/')) return;
  const path = appPath(href);
  if (!path) return;
  e.preventDefault();
  navigate(path);
}

// An old #/ address, whether the page loads with it or it is pasted into an
// open tab (which changes only the fragment), becomes its path in place.
// Returns whether it did.
function upgradeOldAddress() {
  const path = window.location.hash.startsWith('#/') && appPath(window.location.hash);
  if (path) window.history.replaceState({}, '', path);
  return Boolean(path);
}

export function startRouter(el, options = {}) {
  outlet = el;
  if (options.waitFor) ({ waitFor } = options);
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
  upgradeOldAddress();
  document.addEventListener('click', onLinkClick);
  window.addEventListener('popstate', (e) => {
    upgradeOldAddress();
    dispatch({ restoreY: e.state?.scrollY ?? null });
  });
  window.addEventListener('hashchange', () => { if (upgradeOldAddress()) dispatch(); });
  dispatch();
}
