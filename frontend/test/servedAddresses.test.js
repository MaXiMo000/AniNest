import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { prebuild } from '../scripts/prebuild.mjs';
import { shareUrl } from '../src/lib/share.js';
import { addressOf } from '../src/lib/pageAddress.js';

// The site as the build writes it, by the real plugin, from a stubbed AniList answer.
const media = (idMal, extra = {}) => ({
  idMal, siteUrl: `https://anilist.co/anime/${idMal}`, title: { english: `Show ${idMal}`, romaji: `Show ${idMal} (romaji)` },
  coverImage: { extraLarge: `https://s4.anilist.co/cover/${idMal}.jpg`, large: `https://s4.anilist.co/cover/small/${idMal}.jpg` },
  averageScore: 80, format: 'TV', episodes: 12, status: 'FINISHED', genres: ['Drama'], description: 'A story.', ...extra,
});
const ANSWER = {
  airing: { media: [media(1, { status: 'RELEASING' })] },
  season: { media: [media(2)] },
  top: { media: [media(3)] },
  popular: { media: [media(3), media(4)] },
};

async function buildSite(fetchStub) {
  vi.stubGlobal('fetch', fetchStub);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const plugin = prebuild();
  await plugin.buildStart();
  const index = plugin.transformIndexHtml(readFileSync(resolve(__dirname, '../index.html'), 'utf8'));
  const files = new Map([['index.html', index]]);
  plugin.generateBundle.call({ emitFile: ({ fileName, source }) => files.set(fileName, source) }, {}, { 'index.html': { source: index } });
  return files;
}

// How the host (a Render static site, render.yaml) answers an address: the
// file at that exact path; a folder's index.html only when the address ends
// in a slash; anything else is rewritten to the app's index.html.
function served(files, address) {
  const file = address.slice(1);
  if (files.has(file)) return files.get(file);
  if (address.endsWith('/') && files.has(`${file}index.html`)) return files.get(`${file}index.html`);
  return files.get('index.html');
}

const parse = (markup) => new DOMParser().parseFromString(markup, 'text/html');
const canonicalOf = (doc) => [...doc.querySelectorAll('link[rel="canonical"]')].map((l) => l.getAttribute('href'));
const ogUrlOf = (doc) => doc.querySelector('meta[property="og:url"]').getAttribute('content');
const SITE = 'https://aninest-frontend.onrender.com';

describe('what the host serves at each address the site gives out', () => {
  let files;
  let app;
  let built;
  let sitemapUrls;
  beforeAll(async () => {
    files = await buildSite(async () => ({ ok: true, status: 200, json: async () => ({ data: ANSWER }) }));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    app = parse(files.get('index.html'));
    built = JSON.parse(app.getElementById('prebuilt-pages').textContent);
    sitemapUrls = [...files.get('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  });
  afterEach(() => document.getElementById('prebuilt-pages')?.remove());

  it('lists every page it built in index.html: the feature pages and each title', () => {
    expect(built).toEqual(['/games/daily', '/free', '/vibe', '/anime/3', '/anime/4', '/anime/1', '/anime/2']);
  });

  it('gives each built page one address, in the sitemap, the canonical link and og:url, where the host serves that page', () => {
    for (const path of built) {
      const url = `${SITE}${path}/`;
      expect(sitemapUrls, path).toContain(url);
      expect(sitemapUrls, path).not.toContain(`${SITE}${path}`);
      const page = parse(served(files, `${path}/`));
      expect(page.title, path).not.toBe(app.title);
      expect(canonicalOf(page), path).toEqual([url]);
      expect(ogUrlOf(page), path).toBe(url);
    }
  });

  it('serves its own title at every built-page address in the sitemap', () => {
    const builtUrls = sitemapUrls.filter((url) => built.includes(new URL(url).pathname.slice(0, -1)));
    expect(builtUrls).toHaveLength(built.length);
    for (const url of builtUrls) expect(parse(served(files, new URL(url).pathname)).title, url).not.toBe(app.title);
    expect(parse(served(files, '/anime/4/')).title).toBe('Show 4 — AniNest');
  });

  it('shares a built title, and names the daily puzzle, at the address that serves its page', () => {
    document.head.insertAdjacentHTML('beforeend', app.getElementById('prebuilt-pages').outerHTML);
    const shared = new URL(shareUrl('anime', 4)).pathname;
    expect(shared).toBe('/anime/4/');
    expect(sitemapUrls).toContain(`${SITE}${shared}`);
    expect(parse(served(files, shared)).title).toBe('Show 4 — AniNest');
    // The daily puzzle's share text links addressOf('/games/daily') (pages/games/dailyChallenge.js).
    expect(parse(served(files, addressOf('/games/daily'))).title).toBe('Today’s Anime Puzzle — AniNest');
  });

  it('still opens a title without a built page through the app, and shares it through the preview pages', () => {
    document.head.insertAdjacentHTML('beforeend', app.getElementById('prebuilt-pages').outerHTML);
    expect(addressOf('/anime/99999')).toBe('/anime/99999');
    expect(served(files, '/anime/99999')).toBe(files.get('index.html'));
    expect(shareUrl('anime', 99999)).toMatch(/\/api\/share\/anime\/99999$/);
  });

  it('answers an old link without the slash with the app, which then moves to the slash address (test/router.test.js)', () => {
    expect(served(files, '/anime/4')).toBe(files.get('index.html'));
    expect(canonicalOf(app)).toEqual([`${SITE}/`]);
  });
});

describe('a build without AniList', () => {
  it('still lists and maps the feature pages at their slash addresses', async () => {
    const files = await buildSite(async () => { throw new Error('offline'); });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    const app = parse(files.get('index.html'));
    expect(app.getElementById('home-snapshot')).toBeNull();
    expect(JSON.parse(app.getElementById('prebuilt-pages').textContent)).toEqual(['/games/daily', '/free', '/vibe']);
    expect(files.get('sitemap.xml')).toContain(`<loc>${SITE}/free/</loc>`);
    expect(parse(served(files, '/free/')).title).toBe('Free Anime Episodes from Official Channels — AniNest');
  });
});
