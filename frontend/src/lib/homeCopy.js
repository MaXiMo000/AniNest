import { imageOf } from './api.js';
import { seasonKey } from './season.js';

// The home page's lists, kept to draw from before the server answers: one
// built into index.html at deploy (scripts/home-snapshot.mjs) and a newer one
// saved in this browser after each live visit. The newest usable one wins.

const KEY = 'aninest_home_v1';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const HERO_PICKS = 5; // the first few of a list keep a synopsis, for the hero

export const isAiring = (anime) => anime?.status === 'Currently Airing';

// What a card and the hero use, from any of the shapes the API returns.
export function toCard(anime, i = HERO_PICKS) {
  return {
    mal_id: Number(anime.mal_id),
    title: anime.title,
    image: imageOf(anime),
    score: anime.score ?? null,
    type: anime.type ?? null,
    episodes: anime.episodes ?? null,
    year: anime.year ?? anime.aired?.prop?.from?.year ?? null,
    status: anime.status ?? null,
    ...(i < HERO_PICKS && anime.synopsis ? { synopsis: anime.synopsis } : {}),
  };
}

function read(load) {
  try { return JSON.parse(load()); } catch { return null; }
}

// The copy to draw from, or null: never one over a month old, and its "this
// season" list only while it is still that season.
export function savedHome(now = Date.now()) {
  const copies = [
    read(() => document.getElementById('home-snapshot')?.textContent),
    read(() => localStorage.getItem(KEY)),
  ].filter((c) => c?.savedAt && now - Date.parse(c.savedAt) < MAX_AGE_MS);
  const copy = copies.sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))[0];
  if (!copy) return null;
  return { ...copy, season: copy.seasonKey === seasonKey(new Date(now)) ? copy.season : null };
}

export function saveHome({ airing, season, top }) {
  const list = (items) => (items || []).slice(0, 14).map(toCard);
  try {
    localStorage.setItem(KEY, JSON.stringify({
      savedAt: new Date().toISOString(), seasonKey: seasonKey(new Date()), airing: list(airing), season: list(season), top: list(top),
    }));
  } catch { /* storage full or blocked: the next visit starts from the deploy's copy */ }
}
