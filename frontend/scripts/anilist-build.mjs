// The one AniList request a build makes. Its answer becomes the home page's
// saved copy (home-snapshot.mjs) and the pages built ahead of time for single
// titles (prebuilt-pages.mjs): things a visitor can read before the API,
// which sleeps when idle, answers.

import { seasonKey } from '../src/lib/season.js';

const ANILIST = 'https://graphql.anilist.co';
const QUERY = `query($season: MediaSeason, $year: Int) {
  airing: Page(perPage: 14) { media(type: ANIME, status: RELEASING, sort: SCORE_DESC, popularity_greater: 10000, isAdult: false) { ...title } }
  season: Page(perPage: 12) { media(type: ANIME, season: $season, seasonYear: $year, sort: POPULARITY_DESC, isAdult: false) { ...title } }
  top: Page(perPage: 14) { media(type: ANIME, sort: SCORE_DESC, isAdult: false) { ...title } }
  popular: Page(perPage: 50) { media(type: ANIME, sort: POPULARITY_DESC, isAdult: false) { ...title } }
}
fragment title on Media {
  idMal siteUrl title { english romaji native } coverImage { extraLarge large } averageScore format episodes duration
  season seasonYear startDate { year month day } status genres studios(isMain: true) { nodes { name } }
  externalLinks { site url type } description(asHtml: false)
}`;

// The labels the API gives the same fields (backend/src/lib/anilist.js).
export const FORMATS = { TV: 'TV', TV_SHORT: 'TV', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music' };
export const STATUSES = { RELEASING: 'Currently Airing', FINISHED: 'Finished Airing', NOT_YET_RELEASED: 'Not yet aired', CANCELLED: 'Cancelled', HIATUS: 'On Hiatus' };

// AniList descriptions carry a little markup (<br>, <i>, <b>).
export const plainText = (markup) => String(markup || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

export async function fetchBuildData(now = new Date()) {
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
  return data;
}
