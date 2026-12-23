// Pages built ahead of time: copies of the app's index.html, each with its
// own head (title, description, canonical address, link-preview tags) and,
// for a single title, the page itself. On Render a file wins over the
// catch-all rewrite to the app, but a folder's index.html is found only at
// an address ending in a slash, so each page is named by that address
// (src/lib/pageAddress.js): /anime/<id>/. Search engines and link previews
// read it as it is; people see it at once, and the app swaps in the live
// page when the server answers (src/main.js, src/pages/details.js).

import { html, raw } from '../src/lib/html.js';
import { FORMATS, STATUSES, plainText } from './anilist-build.mjs';
import { prebuiltAddress } from '../src/lib/pageAddress.js';

// The pitch's three things to do (src/pages/home.js), each with its own preview.
export const FEATURE_PAGES = [
  {
    path: '/games/daily',
    title: 'Today’s Anime Puzzle — AniNest',
    description: 'One mystery anime a day, the same for everyone. Four guesses, and every miss unblurs the cover a little more. No account needed.',
    image: { src: '/og-daily.jpg', alt: 'Today’s anime puzzle on AniNest: four guesses to name the mystery anime' },
  },
  {
    path: '/free',
    title: 'Free Anime Episodes from Official Channels — AniNest',
    description: 'Full episodes that licensed channels such as Muse Asia, Ani-One and Crunchyroll put on YouTube for free, filtered to what plays where you are.',
  },
  {
    path: '/vibe',
    title: 'Search Anime by Vibe — AniNest',
    description: 'Describe what you’re in the mood for, like “cozy fantasy, under 13 episodes, no romance”, and get anime that fit. No account needed.',
  },
];

const isWebUrl = (url) => /^https?:\/\//i.test(String(url || ''));
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : text);
const titleCase = (word) => word.charAt(0) + word.slice(1).toLowerCase();
const pad = (n) => String(n).padStart(2, '0');
// 2013-04-07, or as much of it as AniList knows.
const isoDate = ({ year, month, day }) => (year ? [year, month && pad(month), month && day && pad(day)].filter(Boolean).join('-') : null);

// AniList's links to licensed streaming services, one per site (a site can
// list both a channel and a playlist).
function streamsOf(links) {
  const bySite = new Map();
  for (const l of links) {
    if (l.type === 'STREAMING' && l.site && isWebUrl(l.url) && !bySite.has(l.site)) bySite.set(l.site, { site: l.site, url: l.url });
  }
  return [...bySite.values()].slice(0, 8);
}

// The site's address, from the canonical link index.html gives its home page.
export function siteOrigin(shell) {
  const found = /<link rel="canonical" href="(https?:\/\/[^"/]+)\/?"/.exec(shell);
  if (!found) throw new Error('index.html has no canonical link to take the site address from');
  return found[1];
}

// Replaces one tag of index.html. A missing tag is an error, so a change to
// the head can't quietly leave pages with the home page's tags.
function swap(text, pattern, markup) {
  if (!pattern.test(text)) throw new Error(`index.html has no tag matching ${pattern}`);
  return text.replace(pattern, () => String(markup));
}

function withHead(shell, { path, title, description, image = null, jsonLd = null, body = null }) {
  const origin = siteOrigin(shell);
  const url = origin + prebuiltAddress(path);
  let out = swap(shell, /<title>[^<]*<\/title>/, html`<title>${title}</title>`);
  out = swap(out, /<link rel="canonical" href="[^"]*"/, html`<link rel="canonical" href="${url}"`);
  const meta = (attr, key, value) => {
    out = swap(out, new RegExp(`<meta ${attr}="${key}" content="[^"]*"`), html`<meta ${raw(attr)}="${raw(key)}" content="${value}"`);
  };
  meta('name', 'description', description);
  meta('property', 'og:title', title);
  meta('property', 'og:description', description);
  meta('property', 'og:url', url);
  meta('name', 'twitter:title', title);
  meta('name', 'twitter:description', description);
  if (image) {
    const src = isWebUrl(image.src) ? image.src : origin + image.src;
    meta('property', 'og:image', src);
    meta('property', 'og:image:secure_url', src);
    meta('property', 'og:image:alt', image.alt);
    meta('name', 'twitter:image', src);
    meta('name', 'twitter:image:alt', image.alt);
    if (image.poster) {
      // A poster: its size isn't known here, and it reads best as a thumbnail.
      out = out.replace(/\s*<meta property="og:image:(?:type|width|height)" content="[^"]*" \/>/g, '');
      meta('name', 'twitter:card', 'summary');
    }
  }
  if (jsonLd) out = swap(out, /<\/head>/, `  <script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>\n</head>`);
  if (body) out = swap(out, /<main id="app"><\/main>/, html`<main id="app">${body}</main>`);
  return out;
}

export function featurePage(shell, page) {
  return { path: page.path, html: withHead(shell, page) };
}

// The titles to build pages for, once each, as the page shows them.
export function titlesOf(data) {
  const seen = new Map();
  for (const list of ['popular', 'top', 'airing', 'season']) {
    for (const m of data[list]?.media || []) {
      // Named as the live page names it (backend/src/lib/anilist.js).
      const name = m.title?.english || m.title?.romaji;
      const image = m.coverImage?.extraLarge || m.coverImage?.large;
      if (!m.idMal || seen.has(m.idMal) || !name || !isWebUrl(image)) continue;
      const format = FORMATS[m.format] || m.format || null;
      const studios = (m.studios?.nodes || []).map((s) => s.name).filter(Boolean);
      const when = m.season && m.seasonYear ? `${titleCase(m.season)} ${m.seasonYear}` : m.seasonYear;
      seen.set(m.idMal, {
        id: m.idMal,
        path: `/anime/${m.idMal}`,
        name,
        otherNames: [m.title.romaji, m.title.native].filter((n) => n && n !== name),
        image,
        siteUrl: isWebUrl(m.siteUrl) ? m.siteUrl : null,
        movie: m.format === 'MOVIE',
        score: m.averageScore != null ? (m.averageScore / 10).toFixed(1) : null,
        format,
        episodes: m.episodes ?? null,
        startDate: isoDate(m.startDate || {}),
        pills: [
          format && `📺 ${format}${m.episodes ? ` · ${m.episodes} episode${m.episodes === 1 ? '' : 's'}` : ''}`,
          when && `📅 ${when}`,
          STATUSES[m.status] && `📡 ${STATUSES[m.status]}`,
          m.duration && `⏱ ${m.duration} min per ep`,
          studios.length && `🎬 ${studios.join(', ')}`,
        ].filter(Boolean),
        studios,
        genres: m.genres || [],
        synopsis: plainText(m.description),
        streaming: streamsOf(m.externalLinks || []),
      });
    }
  }
  return [...seen.values()];
}

// The same markup as the live page's top (src/pages/details.js), so the swap
// keeps everything in place, then where the details came from and when (a
// page can outlive the facts it was built with), and a note for the live parts.
function titleBody(t, asOf) {
  return html`<article data-prebuilt="${t.path}">
    <div class="detail-hero" style="background:linear-gradient(160deg, rgba(123,47,247,0.25), rgba(18,12,34,0.9)), var(--panel)">
      <img class="detail-poster" src="${t.image}" alt="${t.name}" fetchpriority="high" />
      <div class="detail-main">
        <h1 class="detail-title">${t.name}</h1>
        <div class="detail-badges">
          <span class="badge-score">${t.score ?? '—'}</span>
          ${t.pills.map((p) => html`<span class="stat-pill">${p}</span>`)}
        </div>
        <div class="genre-chips">${t.genres.map((g) => html`<span class="chip">${g}</span>`)}</div>
        ${t.siteUrl ? html`<div class="hero-actions"><a class="btn-pow btn-pow--outline" target="_blank" rel="noopener" href="${t.siteUrl}">🔗 AniList</a></div>` : ''}
      </div>
    </div>
    <div class="speech-bubble">${t.synopsis || 'No synopsis available for this one — pure mystery box.'}</div>
    ${t.streaming.length ? html`<div class="watch-box">
      <h3>📺 Where to Watch</h3>
      <p style="color:var(--muted);font-weight:600;margin:0">We link to official platforms only — no sketchy streams here, gotta support the studios!</p>
      <div class="watch-links">${t.streaming.map((s) => html`<a class="btn-pow btn-pow--blue" target="_blank" rel="noopener" href="${s.url}">▶ ${s.site}</a>`)}</div>
    </div>` : ''}
    <p class="prebuilt-note">Details from AniList as of ${asOf}. <span data-live-note role="status">⏳ Episodes, free official streams and reviews are on their way…</span></p>
  </article>`;
}

function titleJsonLd(t, url) {
  return {
    '@context': 'https://schema.org',
    '@type': t.movie ? 'Movie' : 'TVSeries',
    name: t.name,
    ...(t.otherNames.length ? { alternateName: t.otherNames } : {}),
    url,
    image: t.image,
    ...(t.synopsis ? { description: clip(t.synopsis, 500) } : {}),
    ...(t.genres.length ? { genre: t.genres } : {}),
    ...(t.startDate ? { [t.movie ? 'datePublished' : 'startDate']: t.startDate } : {}),
    ...(!t.movie && t.episodes ? { numberOfEpisodes: t.episodes } : {}),
    ...(t.studios.length ? { productionCompany: t.studios.map((name) => ({ '@type': 'Organization', name })) } : {}),
    sameAs: [t.siteUrl, `https://myanimelist.net/anime/${t.id}`].filter(Boolean),
  };
}

export function titlePages(shell, titles, now = new Date()) {
  const origin = siteOrigin(shell);
  const asOf = now.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return titles.map((t) => {
    const facts = [t.score && `★ ${t.score}`, t.format, t.startDate?.slice(0, 4), t.episodes && `${t.episodes} episode${t.episodes === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
    return {
      path: t.path,
      html: withHead(shell, {
        path: t.path,
        title: `${t.name} — AniNest`,
        description: clip(`${facts}${facts && t.synopsis ? '. ' : ''}${t.synopsis}`, 200),
        image: { src: t.image, alt: `${t.name} poster`, poster: true },
        jsonLd: titleJsonLd(t, origin + prebuiltAddress(t.path)),
        body: titleBody(t, asOf),
      }),
    };
  });
}
