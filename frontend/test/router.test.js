import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { appPath, route, startRouter, navigate, clearQuery } from '../src/lib/router.js';

// One router for the whole file: startRouter wires window-level listeners once.
const seen = [];
route('/anime/:id', ({ path, params, root }) => { seen.push(`anime ${path.id} ${params.toString()}`); root.textContent = `anime ${path.id}`; });
route('/browse', ({ params }) => { seen.push(`browse ${params.get('q') || ''}`); });

describe('router', () => {
  beforeEach(() => { seen.length = 0; });

  it('reads app links in path or old hash form, and leaves the API and other sites alone', () => {
    expect(appPath('/anime/1?x=2')).toBe('/anime/1?x=2');
    expect(appPath('#/anime/1')).toBe('/anime/1');
    expect(appPath(`${window.location.origin}/browse?q=a`)).toBe('/browse?q=a');
    expect(appPath('/api/share/anime/1')).toBeNull();
    expect(appPath('https://example.org/anime/1')).toBeNull();
    expect(appPath('')).toBeNull();
  });

  it('turns an old #/ address into its path without a reload, then follows link clicks', async () => {
    window.history.replaceState({}, '', '/#/anime/5?tab=reviews');
    const outlet = document.createElement('main');
    document.body.replaceChildren(outlet);
    startRouter(outlet);
    await Promise.resolve();
    expect(window.location.pathname + window.location.search).toBe('/anime/5?tab=reviews');
    expect(window.location.hash).toBe('');
    expect(seen).toEqual(['anime 5 tab=reviews']);
    expect(document.querySelector('link[rel="canonical"]').href).toBe(`${window.location.origin}/anime/5?tab=reviews`);

    const a = document.createElement('a');
    a.href = '/browse?q=frieren';
    outlet.append(a);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(window.location.pathname + window.location.search).toBe('/browse?q=frieren');
    expect(seen.at(-1)).toBe('browse frieren');
  });

  it('an old #/ address pasted into an open tab opens that page', async () => {
    window.location.hash = '#/anime/12';
    await new Promise((r) => { setTimeout(r, 0); });
    expect(window.location.pathname + window.location.hash).toBe('/anime/12');
    expect(seen.at(-1)).toBe('anime 12 ');
  });

  it('lets the browser handle new-tab clicks, downloads and API links', () => {
    const outlet = document.querySelector('main');
    for (const [href, extra] of [['/anime/9', { ctrlKey: true }], ['/api/auth/export', {}], ['/anime/9', { download: true }]]) {
      const a = document.createElement('a');
      a.href = href;
      if (extra.download) a.setAttribute('download', '');
      outlet.append(a);
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: Boolean(extra.ctrlKey) });
      a.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(false);
    }
  });

  it("gives pages that don't name themselves index.html's title, not the title of the page the visit began on", () => {
    const appTitle = /<title>([^<]*)<\/title>/.exec(readFileSync(resolve(__dirname, '../index.html'), 'utf8'))[1].replace(/&amp;/g, '&');
    document.title = 'Attack on Titan — AniNest';
    navigate('/browse');
    expect(document.title).toBe(appTitle);
  });

  it('navigate() goes to app paths; clearQuery() drops a token from the address', () => {
    navigate('/anime/7');
    expect(window.location.pathname).toBe('/anime/7');
    window.history.replaceState({}, '', '/reset-password?token=abc');
    clearQuery();
    expect(window.location.pathname + window.location.search).toBe('/reset-password');
  });
});

// The host serves a page built ahead of time only at its address with a slash
// (src/lib/pageAddress.js); index.html lists which pages those are.
describe('addresses of pages built ahead of time', () => {
  const canonical = () => document.querySelectorAll('link[rel="canonical"]');
  beforeEach(() => {
    seen.length = 0;
    document.head.insertAdjacentHTML('beforeend', '<script type="application/json" id="prebuilt-pages">["/anime/16498","/games/daily"]</script>');
  });
  afterEach(() => document.getElementById('prebuilt-pages').remove());

  it('shows and names a built page at its address with a slash, whichever form the link used', () => {
    navigate('/anime/16498');
    expect(window.location.pathname).toBe('/anime/16498/');
    expect(seen.at(-1)).toBe('anime 16498 ');
    expect(canonical()).toHaveLength(1);
    expect(canonical()[0].href).toBe(`${window.location.origin}/anime/16498/`);
  });

  it('moves a visit that began at the old address to the slash one in place: no reload, no new history entry', () => {
    // What the host serves for an old link without the slash: the app, at that address.
    window.history.replaceState({}, '', '/anime/16498?tab=reviews');
    const entries = window.history.length;
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(window.location.pathname + window.location.search).toBe('/anime/16498/?tab=reviews');
    expect(window.history.length).toBe(entries);
    expect(seen).toEqual(['anime 16498 tab=reviews']);
    expect(canonical()[0].href).toBe(`${window.location.origin}/anime/16498/?tab=reviews`);
  });

  it('keeps a page without a built copy at its address without the slash', () => {
    navigate('/anime/3/');
    expect(window.location.pathname).toBe('/anime/3');
    expect(seen.at(-1)).toBe('anime 3 ');
    expect(canonical()[0].href).toBe(`${window.location.origin}/anime/3`);
  });

  it('treats a link to the page already open as that page, in either form', () => {
    navigate('/anime/16498/');
    const entries = window.history.length;
    navigate('/anime/16498');
    expect(window.history.length).toBe(entries);
    expect(window.location.pathname).toBe('/anime/16498/');
  });
});
