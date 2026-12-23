import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FEATURE_PAGES, featurePage, siteOrigin, titlePages, titlesOf } from '../scripts/prebuilt-pages.mjs';
import { sitemap } from '../scripts/sitemap.mjs';

// The real index.html, so a change to its head can't quietly break the pages built from it.
const shell = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
const SITE = 'https://aninest-frontend.onrender.com';

const media = (idMal, extra = {}) => ({
  idMal,
  siteUrl: `https://anilist.co/anime/${idMal}`,
  title: { romaji: `Romaji ${idMal}`, english: `English ${idMal}`, native: '進撃の巨人' },
  coverImage: { extraLarge: `https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/${idMal}.jpg` },
  averageScore: 85,
  format: 'TV',
  episodes: 1,
  duration: 24,
  season: 'SPRING',
  seasonYear: 2013,
  startDate: { year: 2013, month: 4, day: 7 },
  status: 'FINISHED',
  genres: ['Action', 'Drama'],
  studios: { nodes: [{ name: 'WIT STUDIO' }] },
  externalLinks: [
    { site: 'Crunchyroll', url: 'https://www.crunchyroll.com/x', type: 'STREAMING' },
    { site: 'YouTube', url: 'https://youtube.com/@channel', type: 'STREAMING' },
    { site: 'YouTube', url: 'https://youtube.com/playlist?list=1', type: 'STREAMING' },
    { site: 'Twitter', url: 'https://twitter.com/x', type: 'SOCIAL' },
    { site: 'Odd', url: 'javascript:alert(1)', type: 'STREAMING' },
  ],
  description: 'A <i>story</i><br>with lines. (Source: Crunchyroll)',
  ...extra,
});
const parse = (markup) => new DOMParser().parseFromString(markup, 'text/html');
const meta = (doc, attr, key) => doc.querySelector(`meta[${attr}="${key}"]`)?.getAttribute('content');
const count = (markup, needle) => markup.split(needle).length - 1;

describe('titlesOf', () => {
  it('takes each title once, only with a MAL id and a web image, as the page shows it', () => {
    const titles = titlesOf({
      popular: { media: [media(1), media(2)] },
      top: { media: [media(1), { ...media(3), idMal: null }, media(4, { coverImage: { extraLarge: 'javascript:x' } })] },
      airing: null,
    });
    expect(titles.map((t) => t.id)).toEqual([1, 2]);
    expect(titles[0]).toMatchObject({
      path: '/anime/1', name: 'English 1', otherNames: ['Romaji 1', '進撃の巨人'], score: '8.5', startDate: '2013-04-07', synopsis: 'A story with lines. (Source: Crunchyroll)',
      pills: ['📺 TV · 1 episode', '📅 Spring 2013', '📡 Finished Airing', '⏱ 24 min per ep', '🎬 WIT STUDIO'],
    });
    // Licensed streaming services only, one link per site.
    expect(titles[0].streaming).toEqual([{ site: 'Crunchyroll', url: 'https://www.crunchyroll.com/x' }, { site: 'YouTube', url: 'https://youtube.com/@channel' }]);
  });

  it('keeps what AniList leaves out out of the page', () => {
    const [t] = titlesOf({ popular: { media: [media(5, { title: { romaji: 'Same', english: 'Same' }, season: null, seasonYear: null, startDate: { year: 2020, month: null, day: null }, studios: null, episodes: null, averageScore: null })] } });
    expect(t).toMatchObject({ name: 'Same', otherNames: [], score: null, startDate: '2020', pills: ['📺 TV', '📡 Finished Airing', '⏱ 24 min per ep'] });
  });
});

describe('a title page', () => {
  const [page] = titlePages(shell, titlesOf({ popular: { media: [media(16498)] } }), new Date('2026-12-23T10:00:00Z'));
  const doc = parse(page.html);

  it('names itself by the address the host serves it at, with its own head', () => {
    expect(page.path).toBe('/anime/16498');
    expect(doc.title).toBe('English 16498 — AniNest');
    expect(doc.querySelector('link[rel="canonical"]').getAttribute('href')).toBe(`${SITE}/anime/16498/`);
    expect(meta(doc, 'name', 'description')).toBe('★ 8.5 · TV · 2013 · 1 episode. A story with lines. (Source: Crunchyroll)');
    expect(meta(doc, 'property', 'og:url')).toBe(`${SITE}/anime/16498/`);
    expect(meta(doc, 'property', 'og:title')).toBe('English 16498 — AniNest');
    expect(meta(doc, 'property', 'og:image')).toBe('https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/16498.jpg');
    expect(meta(doc, 'name', 'twitter:image')).toBe(meta(doc, 'property', 'og:image'));
    // A poster: shown as a thumbnail, and no claim about a size nobody measured.
    expect(meta(doc, 'name', 'twitter:card')).toBe('summary');
    expect(doc.querySelector('meta[property="og:image:width"]')).toBeNull();
    for (const tag of ['<title>', 'rel="canonical"', 'name="description"', 'property="og:title"', 'property="og:image"', 'name="twitter:image"']) {
      expect(count(page.html, tag), tag).toBe(1);
    }
  });

  it('describes the title for search engines', () => {
    const ld = JSON.parse(doc.querySelector('script[type="application/ld+json"]').textContent);
    expect(ld).toMatchObject({
      '@type': 'TVSeries', name: 'English 16498', alternateName: ['Romaji 16498', '進撃の巨人'], url: `${SITE}/anime/16498/`,
      startDate: '2013-04-07', numberOfEpisodes: 1, genre: ['Action', 'Drama'], productionCompany: [{ '@type': 'Organization', name: 'WIT STUDIO' }],
      sameAs: ['https://anilist.co/anime/16498', 'https://myanimelist.net/anime/16498'],
    });
    expect(ld.aggregateRating).toBeUndefined();
  });

  it('carries the page itself, marked for the app to take over', () => {
    const article = doc.querySelector('#app > article[data-prebuilt="/anime/16498"]');
    expect(article.querySelector('h1').textContent).toBe('English 16498');
    expect(article.querySelector('.speech-bubble').textContent).toContain('A story with lines.');
    expect([...article.querySelectorAll('.watch-links a')].map((a) => a.textContent)).toEqual(['▶ Crunchyroll', '▶ YouTube']);
    expect(article.querySelector('.prebuilt-note').textContent).toContain('Details from AniList as of Dec 23, 2026.');
    expect(article.querySelector('[data-live-note]').textContent).toContain('on their way');
    expect(doc.querySelectorAll('h1')).toHaveLength(1);
  });

  it('calls a film a Movie, with its release date', () => {
    const [film] = titlePages(shell, titlesOf({ popular: { media: [media(9, { format: 'MOVIE' })] } }));
    const ld = JSON.parse(parse(film.html).querySelector('script[type="application/ld+json"]').textContent);
    expect(ld).toMatchObject({ '@type': 'Movie', datePublished: '2013-04-07' });
    expect(ld.numberOfEpisodes).toBeUndefined();
  });

  it('turns hostile text from the data into text, never markup', () => {
    const [hostile] = titlePages(shell, titlesOf({ popular: { media: [media(7, {
      title: { romaji: '$& "quoted" $1', english: '</script><img src=x onerror=alert(1)>', native: '$& "quoted" $1' },
      genres: ['<b>bold</b>'],
    })] } }));
    const evil = parse(hostile.html);
    expect(evil.title).toBe('</script><img src=x onerror=alert(1)> — AniNest');
    expect(evil.querySelector('meta[name="description"]').getAttribute('content')).toContain('★ 8.5');
    expect(JSON.parse(evil.querySelector('script[type="application/ld+json"]').textContent).alternateName).toEqual(['$& "quoted" $1', '$& "quoted" $1']);
    expect(evil.querySelector('h1').textContent).toBe('</script><img src=x onerror=alert(1)>');
    expect(evil.querySelector('img[onerror], b')).toBeNull();
    expect(evil.querySelectorAll('script')).toHaveLength(parse(shell).querySelectorAll('script').length + 1);
    expect(JSON.parse(evil.querySelector('script[type="application/ld+json"]').textContent).name).toBe('</script><img src=x onerror=alert(1)>');
  });
});

describe('feature pages', () => {
  it('give the daily puzzle its own title, text and picture, and no page body', () => {
    const daily = FEATURE_PAGES.find((p) => p.path === '/games/daily');
    const doc = parse(featurePage(shell, daily).html);
    expect(doc.title).toBe('Today’s Anime Puzzle — AniNest');
    expect(meta(doc, 'property', 'og:url')).toBe(`${SITE}/games/daily/`);
    expect(meta(doc, 'property', 'og:image')).toBe(`${SITE}/og-daily.jpg`);
    expect(meta(doc, 'property', 'og:image:width')).toBe('1200');
    expect(meta(doc, 'name', 'twitter:card')).toBe('summary_large_image');
    expect(doc.querySelector('#app').children).toHaveLength(0);
  });

  it('keep the site picture for pages without their own', () => {
    const doc = parse(featurePage(shell, FEATURE_PAGES.find((p) => p.path === '/vibe')).html);
    expect(doc.title).toBe('Search Anime by Vibe — AniNest');
    expect(meta(doc, 'property', 'og:image')).toBe(`${SITE}/og-image.jpg`);
  });
});

describe('sitemap', () => {
  it('lists the app’s pages, and the built ones once each at their address with a slash', () => {
    expect(siteOrigin(shell)).toBe(SITE);
    const xml = sitemap(SITE, ['/games/daily', '/anime/16498']);
    expect(count(xml, `<loc>${SITE}/</loc>`)).toBe(1);
    expect(count(xml, `<loc>${SITE}/browse</loc>`)).toBe(1);
    expect(count(xml, `<loc>${SITE}/games/daily/</loc>`)).toBe(1);
    expect(count(xml, `<loc>${SITE}/games/daily</loc>`)).toBe(0);
    expect(count(xml, `<loc>${SITE}/anime/16498/</loc>`)).toBe(1);
    expect(new DOMParser().parseFromString(xml, 'application/xml').querySelector('parsererror')).toBeNull();
  });
});
