// The home page's saved copy (read by src/lib/homeCopy.js), made from the
// build's AniList answer (anilist-build.mjs): the card fields, and a synopsis
// for the first few of the lists the hero is picked from.

import { seasonKey } from '../src/lib/season.js';
import { FORMATS, STATUSES, plainText } from './anilist-build.mjs';

const HERO_PICKS = 5;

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
    ...(withSynopsis && i < HERO_PICKS && m.description ? { synopsis: plainText(m.description).slice(0, 300) } : {}),
  });
  const list = (page, withSynopsis) => (page?.media || []).filter((m) => m.idMal && (m.title?.english || m.title?.romaji)).map(card(withSynopsis));
  return { savedAt: now.toISOString(), seasonKey: seasonKey(now), airing: list(data.airing, true), season: list(data.season, false), top: list(data.top, true) };
}
