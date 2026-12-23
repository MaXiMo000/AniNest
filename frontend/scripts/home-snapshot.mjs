// At build time, writes a saved copy of the home page's lists into
// index.html (read by src/lib/homeCopy.js), so the page can draw them before
// the API, which sleeps when idle, answers. One AniList request per build; if
// it fails, the build goes on without a copy and the page waits for live data.

import { seasonKey } from '../src/lib/season.js';

const ANILIST = 'https://graphql.anilist.co';
const QUERY = `query($season: MediaSeason, $year: Int) {
  airing: Page(perPage: 14) { media(type: ANIME, status: RELEASING, sort: SCORE_DESC, popularity_greater: 10000, isAdult: false) { ...card } }
  season: Page(perPage: 12) { media(type: ANIME, season: $season, seasonYear: $year, sort: POPULARITY_DESC, isAdult: false) { ...card } }
  top: Page(perPage: 14) { media(type: ANIME, sort: SCORE_DESC, isAdult: false) { ...card } }
}
fragment card on Media { idMal title { english romaji } coverImage { large } averageScore format episodes seasonYear status description(asHtml: false) }`;

// The labels the API gives the same fields (backend/src/lib/anilist.js).
const FORMATS = { TV: 'TV', TV_SHORT: 'TV', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music' };
const STATUSES = { RELEASING: 'Currently Airing', FINISHED: 'Finished Airing', NOT_YET_RELEASED: 'Not yet aired', CANCELLED: 'Cancelled', HIATUS: 'On Hiatus' };
const HERO_PICKS = 5;
const plainText = (html) => String(html).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);

// AniList's answer as the copy homeCopy.js reads: the card fields, and a
// synopsis for the first few of the lists the hero is picked from.
export function buildCopy(data, now = new Date()) {
  const card = (withSynopsis) => (m, i) => ({
    mal_id: m.idMal,
    title: m.title.english || m.title.romaji,
    image: m.coverImage?.large || '',
    score: m.averageScore != null ? Math.round(m.averageScore) / 10 : null,
    type: FORMATS[m.format] || m.format || null,
    episodes: m.episodes ?? null,
    year: m.seasonYear ?? null,
    status: STATUSES[m.status] || null,
    ...(withSynopsis && i < HERO_PICKS && m.description ? { synopsis: plainText(m.description) } : {}),
  });
  const list = (page, withSynopsis) => (page?.media || []).filter((m) => m.idMal && (m.title?.english || m.title?.romaji)).map(card(withSynopsis));
  return { savedAt: now.toISOString(), seasonKey: seasonKey(now), airing: list(data.airing, true), season: list(data.season, false), top: list(data.top, true) };
}

// A JSON data block before </head>: never run, so the CSP allows it.
export function injectCopy(html, copy) {
  const json = JSON.stringify(copy).replace(/</g, '\\u003c');
  return html.replace('</head>', `  <script type="application/json" id="home-snapshot">${json}</script>\n</head>`);
}

export async function fetchHomeCopy(now = new Date()) {
  const [season, year] = seasonKey(now).split('-');
  const res = await fetch(ANILIST, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { season: season.toUpperCase(), year: Number(year) } }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`AniList answered ${res.status}`);
  const { data, errors } = await res.json();
  if (errors?.length) throw new Error(errors[0].message);
  return buildCopy(data, now);
}

// Vite plugin: the copy goes in while index.html is built, before the PWA
// plugin fingerprints the file, so installed apps pick up each new copy.
export function homeSnapshot() {
  return {
    name: 'home-snapshot',
    apply: 'build',
    async transformIndexHtml(html) {
      try {
        const copy = await fetchHomeCopy();
        console.log(`home snapshot: ${copy.airing.length} on air, ${copy.season.length} this season, ${copy.top.length} top rated`);
        return injectCopy(html, copy);
      } catch (err) {
        console.warn(`home snapshot skipped (${err.message}); the home page will wait for live data`);
        return html;
      }
    },
  };
}
