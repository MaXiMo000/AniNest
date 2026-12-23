import { Api, imageOf } from '../lib/api.js';
import { cardRail, cardGrid, escapeHtml, genreGradient, skeletonRail, skeletonGrid } from '../lib/ui.js';
import { navigate } from '../lib/router.js';
import { RecentlyViewed } from '../lib/recentlyViewed.js';
import { Auth } from '../lib/authStore.js';
import { Recs } from '../lib/recommendationsApi.js';
import { todayName } from './schedule.js';
import { wrappedNudgeHTML, wireWrappedNudge } from '../lib/wrappedNudge.js';
import { savedHome, saveHome, isAiring } from '../lib/homeCopy.js';

// Home draws at once from a saved copy of its lists (lib/homeCopy.js), so it
// is there while the server is still waking, then fills each section in place
// as live data arrives: the same card sizes before and after, so nothing
// moves. The hero, once drawn, stays.

const FEATURED_GENRES = [
  { id: 1, name: 'Action' }, { id: 22, name: 'Romance' }, { id: 4, name: 'Comedy' },
  { id: 8, name: 'Drama' }, { id: 10, name: 'Fantasy' }, { id: 24, name: 'Sci-Fi' },
  { id: 7, name: 'Mystery' }, { id: 14, name: 'Horror' }, { id: 27, name: 'Shounen' },
  { id: 25, name: 'Shoujo' }, { id: 36, name: 'Slice of Life' }, { id: 30, name: 'Sports' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

const SECTIONS = {
  airing: { title: '📺 Airing Now', sub: 'The best-rated shows on air right now', fill: (list) => cardRail(list.slice(0, 14)), empty: () => skeletonRail() },
  season: { title: '🍁 This Season', sub: 'The most popular shows this season', link: '/browse?sort=season', fill: (list) => cardGrid(list.slice(0, 12)), empty: () => skeletonGrid(12) },
  top: { title: '🏆 All-Time Top Rated', sub: 'The highest-rated anime of all time', link: '/browse?sort=top', fill: (list) => cardRail(list.slice(0, 14)), empty: () => skeletonRail() },
};

const episodesLabel = (n) => (n ? `${n} episode${n === 1 ? '' : 's'}` : 'Ongoing');
// The synopsis without its trailing "(Source: ...)" note, cut at a word.
function blurb(text, max = 260) {
  const clean = String(text || '').replace(/\s*[([]\s*(Source|Written by)[^)\]]*[)\]]?\s*$/i, '').trim();
  return clean.length > max ? `${clean.slice(0, max).replace(/\s+\S*$/, '')}…` : clean;
}
const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// One of the top few on air (or, failing that, all-time top), the same all
// day. "Airing now" only when the title says so and the data is recent.
function pickHero(lists, recent) {
  const onAir = recent ? (lists.airing || []) : [];
  const from = onAir.length ? onAir : (lists.top || lists.season || []);
  if (!from.length) return null;
  const anime = from[Math.floor(Date.now() / DAY_MS) % Math.min(5, from.length)];
  return { anime, airingNow: recent && isAiring(anime) };
}

function heroHTML({ anime, airingNow }) {
  const bg = escapeHtml(imageOf(anime));
  const id = Number(anime.mal_id) || 0;
  const score = anime.score ? anime.score.toFixed(1) : '—';
  return `
    <section class="hero" id="home-hero">
      <div class="hero-bg" style="background-image:url('${bg}')"></div>
      <div class="hero-speedlines"></div>
      <div class="hero-gradient"></div>
      <div class="hero-content">
        <img class="hero-poster" src="${bg}" alt="" fetchpriority="high" />
        <div class="hero-info">
          <span class="hero-tag">${airingNow ? '🔥 AIRING NOW' : '✨ SPOTLIGHT'}</span>
          <h2 class="hero-title">${escapeHtml(anime.title)}</h2>
          <div class="hero-meta">
            <span class="chip">★ ${score}</span>
            <span class="chip">${escapeHtml(anime.type || '')}</span>
            <span class="chip">${episodesLabel(anime.episodes)}</span>
          </div>
          <p class="hero-synopsis">${escapeHtml(blurb(anime.synopsis) || 'No synopsis yet — mysterious, like a good plot twist.')}</p>
          <div class="hero-actions">
            <button class="btn-pow btn-pow--pink" data-open="${id}">▶ VIEW DETAILS</button>
            <button class="btn-pow btn-pow--outline" id="lucky-btn">🎲 FEELING LUCKY</button>
          </div>
        </div>
      </div>
    </section>`;
}

// What AniNest is for, in the first screen: the three things it does that
// the big tracking sites don't, each one click away and without an account.
const PITCH = `
  <section class="home-pitch">
    <h1 class="home-pitch-title"><em>Watch</em> free. <em>Play</em> daily. <em>Find</em> your next anime.</h1>
    <p class="home-pitch-sub">Free episodes from official, licensed channels, a new anime puzzle every day, and a search that understands “cozy fantasy, under 13 episodes”. No account needed.</p>
    <div class="home-pitch-actions">
      <a class="btn-pow btn-pow--pink" href="/free">▶ FREE EPISODES</a>
      <a class="btn-pow btn-pow--blue" href="/games/daily">🧩 TODAY’S PUZZLE</a>
      <a class="btn-pow btn-pow--outline" href="/vibe">✨ SEARCH BY VIBE</a>
    </div>
  </section>`;

// Always there, so filling it later moves nothing.
function tickerHTML(airingToday, note) {
  const itemHTML = (a) => `<a class="ticker-item" href="/anime/${Number(a.mal_id) || 0}">${escapeHtml(a.title)}</a>`;
  const items = airingToday.slice(0, 16).map(itemHTML).join('');
  return `
    <span class="ticker-label">📡 AIRING TODAY</span>
    <div class="ticker-track">
      ${items ? `<div class="ticker-move">${items}${items}</div>` : `<span class="ticker-note">${escapeHtml(note)}</span>`}
    </div>`;
}

function sectionHTML(key, list, stamp) {
  const s = SECTIONS[key];
  return `
    <section class="section">
      <div class="section-head">
        <h2 class="section-title">${s.title}</h2>
        <span class="section-sub" data-stamp="${key}">${escapeHtml(stamp || s.sub || '')}</span>
        ${s.link ? `<a href="${s.link}" class="chip">See all →</a>` : ''}
      </div>
      <div data-section="${key}">${list?.length ? s.fill(list) : s.empty()}</div>
    </section>`;
}

const unavailableHTML = () => `<div class="empty-state" style="padding:30px 10px">📡 This section couldn't load right now (the anime API may be busy). <button class="chip" data-retry>🔄 Retry</button></div>`;

function wireHero(root) {
  root.querySelectorAll('[data-open]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(`/anime/${btn.dataset.open}`));
  });
  const luckyBtn = root.querySelector('#lucky-btn');
  luckyBtn?.addEventListener('click', async () => {
    luckyBtn.textContent = '🎲 ROLLING...';
    luckyBtn.disabled = true;
    try {
      const { data } = await Api.randomAnime();
      navigate(`/anime/${data.mal_id}`);
    } catch {
      luckyBtn.textContent = '🎲 FEELING LUCKY';
      luckyBtn.disabled = false;
    }
  });
}

export async function renderHome(root) {
  const saved = savedHome();
  const lists = { airing: (saved?.airing || []).filter(isAiring), season: saved?.season || null, top: saved?.top || null };
  const savedStamp = saved ? `As of ${shortDate(saved.savedAt)} · refreshing…` : '';
  let hero = pickHero(lists, saved && Date.now() - Date.parse(saved.savedAt) < 2 * DAY_MS);
  const recentlyViewed = RecentlyViewed.list();

  root.innerHTML = `
    ${PITCH}
    ${hero ? heroHTML(hero) : '<div id="home-hero"></div>'}
    <div class="ticker-bar" id="home-ticker">${tickerHTML([], 'Today’s schedule is on its way…')}</div>
    ${recentlyViewed.length ? `
    <section class="section">
      <div class="section-head">
        <h2 class="section-title">🕐 Continue Browsing</h2>
        <span class="section-sub">Picking up where you left off</span>
      </div>
      ${cardRail(recentlyViewed)}
    </section>` : ''}
    ${sectionHTML('airing', lists.airing, lists.airing.length ? savedStamp : '')}
    ${sectionHTML('season', lists.season, lists.season ? savedStamp : '')}
    <div id="home-personal"></div>
    ${sectionHTML('top', lists.top, lists.top ? savedStamp : '')}
    <section class="section">
      <div class="section-head">
        <h2 class="section-title">🎭 Browse by Genre</h2>
      </div>
      <div class="genre-grid">
        ${FEATURED_GENRES.map((g) => `
          <a class="genre-tile" style="background:${genreGradient(g.id)}" href="/browse?genre=${g.id}">${escapeHtml(g.name)}</a>
        `).join('')}
      </div>
    </section>
  `;
  wireHero(root);
  showPersonal(root);

  const [airingRes, seasonRes, topRes, scheduleRes] = await Promise.allSettled([
    Api.topAnime(1, 'airing'),
    Api.seasonNow(1),
    Api.topAnime(1),
    Api.schedule(todayName()),
  ]);
  if (!root.isConnected) return;
  const data = (res) => (res.status === 'fulfilled' ? res.value.data || [] : null);
  const live = { airing: data(airingRes)?.filter(isAiring) ?? null, season: data(seasonRes), top: data(topRes) };

  for (const key of Object.keys(SECTIONS)) {
    const body = root.querySelector(`[data-section="${key}"]`);
    const stamp = root.querySelector(`[data-stamp="${key}"]`);
    if (live[key]?.length) {
      body.innerHTML = SECTIONS[key].fill(live[key]);
      stamp.textContent = SECTIONS[key].sub || '';
    } else if (lists[key]?.length) {
      stamp.textContent = `As of ${shortDate(saved.savedAt)} · live list unavailable`;
    } else {
      body.innerHTML = unavailableHTML();
      body.querySelector('[data-retry]').addEventListener('click', () => renderHome(root));
      stamp.textContent = '';
    }
  }
  const airingToday = data(scheduleRes);
  root.querySelector('#home-ticker').innerHTML = tickerHTML(airingToday || [], airingToday ? 'Nothing airing today.' : 'Today’s schedule is unavailable right now.');
  if (!hero && (hero = pickHero(live, true))) {
    root.querySelector('#home-hero').outerHTML = heroHTML(hero);
    wireHero(root);
  }
  if (live.airing || live.season || live.top) saveHome(live);
}

// Sign-in-only parts, filled once sign-in is known (it may still be on its
// way while the server wakes). They sit below the fold, so they move nothing
// in view.
function showPersonal(root) {
  const fill = () => {
    const slot = root.querySelector('#home-personal');
    const { user } = Auth.get();
    if (!slot || !user || slot.childElementCount) return;
    slot.innerHTML = `
      ${wrappedNudgeHTML(user)}
      <section class="section" id="reco-section">
        <div class="section-head">
          <h2 class="section-title">🔀 Recommended For You</h2>
          <span class="section-sub">Based on your favorites</span>
        </div>
        ${skeletonRail()}
      </section>`;
    wireWrappedNudge(root);
    loadRecommendations(root);
  };
  fill();
  const off = Auth.subscribe(() => { if (root.isConnected) fill(); else off(); });
}

async function loadRecommendations(root) {
  const section = root.querySelector('#reco-section');
  if (!section) return;

  let data;
  try {
    data = await Recs.mine();
  } catch {
    section.remove();
    return;
  }

  // Not enough favorites yet (or no meaningful overlap found) - removing
  // the section entirely reads better than an awkward empty state on Home.
  if (!data.recommendations.length) {
    section.remove();
    return;
  }

  // Guards against a navigation away from Home while the fetch above was
  // still in flight - re-check the section is still the one we started with.
  if (!root.querySelector('#reco-section')) return;

  const names = data.basedOn.slice(0, 3).map((b) => b.title);
  const subtitle = `Because you favorited ${names.join(', ')}${data.basedOn.length > 3 ? ', and more' : ''}`;

  section.innerHTML = `
    <div class="section-head">
      <h2 class="section-title">🔀 Recommended For You</h2>
      <span class="section-sub">${escapeHtml(subtitle)}</span>
    </div>
    ${cardRail(data.recommendations)}
  `;
}
