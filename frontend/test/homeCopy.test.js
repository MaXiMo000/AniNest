import { describe, it, expect, beforeEach } from 'vitest';
import { savedHome, saveHome, toCard, isAiring } from '../src/lib/homeCopy.js';
import { seasonKey } from '../src/lib/season.js';
import { buildCopy, injectCopy } from '../scripts/home-snapshot.mjs';

const DAY = 24 * 60 * 60 * 1000;
const media = (idMal, status = 'RELEASING', extra = {}) => ({
  idMal, title: { english: `Show ${idMal}` }, coverImage: { large: `https://s4.anilist.co/${idMal}.jpg` }, averageScore: 85,
  format: 'TV_SHORT', episodes: 12, seasonYear: 2026, status, description: 'A <i>story</i><br>with lines.', ...extra,
});

function pageWithCopy(copy) {
  document.head.innerHTML = '';
  if (!copy) return;
  const html = injectCopy('<head></head>', copy);
  document.head.innerHTML = html.slice('<head>'.length, -'</head>'.length);
}

describe('the build-time copy', () => {
  it('keeps the card fields in the shape the API gives them, with synopses only for hero candidates', () => {
    const copy = buildCopy({
      airing: { media: [media(1), media(2), { ...media(3), idMal: null }] },
      season: { media: [media(4, 'FINISHED')] },
      top: { media: [media(5, 'FINISHED')] },
    }, new Date('2026-12-22T10:00:00Z'));
    expect(copy.seasonKey).toBe('fall-2026');
    expect(copy.airing.map((a) => a.mal_id)).toEqual([1, 2]);
    expect(copy.airing[0]).toMatchObject({ title: 'Show 1', type: 'TV', score: 8.5, status: 'Currently Airing', synopsis: 'A story with lines.' });
    expect(copy.season[0].synopsis).toBeUndefined();
    expect(copy.season[0].status).toBe('Finished Airing');
  });

  it('can never close its own script tag', () => {
    const html = injectCopy('<head></head>', { savedAt: 'x', top: [{ title: '</script><script>alert(1)</script>' }] });
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });
});

describe('savedHome', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');
  const copy = (daysAgo, season = seasonKey(new Date(now))) => ({
    savedAt: new Date(now - daysAgo * DAY).toISOString(), seasonKey: season,
    airing: [toCard({ mal_id: 1, title: 'On air', status: 'Currently Airing' })], season: [toCard({ mal_id: 2, title: 'This season' })], top: [toCard({ mal_id: 3, title: 'Top' })],
  });
  beforeEach(() => { localStorage.clear(); pageWithCopy(null); });

  it('uses the newer of the page\'s copy and this browser\'s', () => {
    pageWithCopy(copy(3));
    expect(savedHome(now).airing[0].title).toBe('On air');
    localStorage.setItem('aninest_home_v1', JSON.stringify({ ...copy(1), top: [toCard({ mal_id: 9, title: 'Newer' })] }));
    expect(savedHome(now).top[0].title).toBe('Newer');
  });

  it('drops "this season" from another season, and copies over a month old', () => {
    pageWithCopy(copy(2, 'summer-2026'));
    const saved = savedHome(now);
    expect(saved.season).toBeNull();
    expect(saved.top).toHaveLength(1);
    pageWithCopy(copy(31));
    expect(savedHome(now)).toBeNull();
  });

  it('saveHome keeps what a later visit draws from', () => {
    saveHome({ airing: [{ mal_id: 7, title: 'Live', status: 'Currently Airing', synopsis: 'Plot' }], season: [], top: [] });
    const saved = savedHome();
    expect(saved.airing[0]).toMatchObject({ mal_id: 7, title: 'Live', synopsis: 'Plot' });
    expect(isAiring(saved.airing[0])).toBe(true);
  });
});
