import { Games } from '../../lib/gamesApi.js';
import { Auth } from '../../lib/authStore.js';
import { API_BASE } from '../../lib/http.js';
import { escapeHtml, loadingHTML, errorHTML, wireRetry, showToast } from '../../lib/ui.js';
import { dailyStats, localDailyResults } from '../../lib/dailyStats.js';
import { addressOf } from '../../lib/pageAddress.js';
import {
  sfx, confetti, lamentWrong, soundToggleHTML, wireSoundToggle, popText,
} from '../../lib/gameFx.js';

// Wordle-style: up to MAX_ATTEMPTS rounds against the SAME mystery title.
// A miss swaps the wrong answer picked for a new one and takes a little blur
// off the cover; failing every round is a genuine loss.
//
// The server deals and judges it (backend/src/lib/dailyPlay.js): this page
// gets the clues and one round's choices at a time, never which is right,
// and a signed-in player's result is recorded from the guesses the server
// saw. Two flavours share this page: the anime daily and the manga daily.
const MAX_ATTEMPTS = 4;
const BLUR_STEPS = [18, 12, 6, 0];

const KINDS = {
  anime: {
    title: 'Daily Challenge',
    emoji: '📅',
    noun: 'anime',
    path: '/games/daily',
    other: { path: '/games/manga-daily', label: '📖 Try the Manga Daily' },
    storagePrefix: 'aninest_daily_',
    state: () => Games.daily(),
    guess: (date, picks) => Games.dailyGuess(date, picks),
    link: (answer) => `/anime/${Number(answer.id)}`,
    statsKey: 'daily',
  },
  manga: {
    title: 'Manga Daily',
    emoji: '📖',
    noun: 'manga',
    path: '/games/manga-daily',
    other: { path: '/games/daily', label: '📅 Try the Anime Daily' },
    storagePrefix: 'aninest_manga_daily_',
    state: () => Games.mangaDaily(),
    guess: (date, picks) => Games.mangaDailyGuess(date, picks),
    link: (answer) => `/manga/${encodeURIComponent(answer.id)}`,
    statsKey: 'mangaDaily',
  },
};

function loadResult(kind, date) {
  try {
    const raw = localStorage.getItem(`${kind.storagePrefix}${date}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveResult(kind, date, result) {
  try {
    localStorage.setItem(`${kind.storagePrefix}${date}`, JSON.stringify(result));
  } catch { /* private-browsing/storage-full — result just won't persist across reloads */ }
}

function emojiGrid(attemptResults) {
  return attemptResults.map((r) => (r === 'correct' ? '🟩' : '🟥')).join('');
}

function shareText(kind, puzzleNumber, attemptResults, won) {
  const scoreLabel = won ? `${attemptResults.length}/${MAX_ATTEMPTS}` : `X/${MAX_ATTEMPTS}`;
  return [
    `AniNest ${kind.title} #${puzzleNumber} — ${scoreLabel}`,
    emojiGrid(attemptResults),
    `${window.location.origin}${addressOf(kind.path)}`,
  ].join('\n');
}

function secondsToNextPuzzle() {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(0, Math.floor((next - now.getTime()) / 1000));
}

function formatCountdown(s) {
  const h = String(Math.floor(s / 3600)).padStart(2, '0');
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(s % 60).padStart(2, '0');
  return `${h}:${m}:${sec}`;
}

// Stats panel: guess distribution, streaks and a 5-week calendar strip.
export function statsPanelHTML(stats, highlightRounds = null) {
  const maxBar = Math.max(1, ...Object.values(stats.distribution));
  const cells = stats.calendar.map((d) => `<span class="cal-cell ${d.result ? `cal-${d.result}` : ''}" title="${d.date}${d.result ? `: ${d.result}` : ''}"></span>`).join('');
  return `
    <div class="daily-stats">
      <div class="daily-stat-row">
        <div class="daily-stat"><strong>${stats.played}</strong><span>Played</span></div>
        <div class="daily-stat"><strong>${stats.winRate}%</strong><span>Win rate</span></div>
        <div class="daily-stat"><strong>${stats.currentStreak}</strong><span>Streak</span></div>
        <div class="daily-stat"><strong>${stats.longestStreak}</strong><span>Longest</span></div>
      </div>
      <h3 class="daily-stats-heading">Guess distribution</h3>
      <div class="dist-bars">
        ${[1, 2, 3, 4].map((n) => `
          <div class="dist-row"><span>${n}</span>
            <div class="dist-bar ${highlightRounds === n ? 'is-today' : ''}" style="width:${Math.max(8, Math.round((stats.distribution[n] / maxBar) * 100))}%">${stats.distribution[n]}</div>
          </div>`).join('')}
      </div>
      ${stats.calendar.length ? `<h3 class="daily-stats-heading">Last 5 weeks</h3><div class="cal-strip" aria-label="Wins and losses over the last 35 days">${cells}</div>` : ''}
    </div>`;
}

async function loadStats(kind) {
  if (Auth.get().user) {
    try {
      const all = await Games.myStats();
      if (all?.[kind.statsKey]) return all[kind.statsKey];
    } catch { /* fall back to this device's history */ }
  }
  return dailyStats(localDailyResults(kind.storagePrefix));
}

function resultHTML(kind, challenge, result) {
  const { puzzleNumber } = challenge;
  const { attempts, won, answer } = result;
  return `
    <div class="guess-header">
      <h1 class="section-title">${kind.emoji} ${kind.title} #${puzzleNumber}</h1>
    </div>
    <div class="hl-gameover fx-pop-in">
      <div class="hl-gameover-emoji">${won ? '🎉' : '📖'}</div>
      <p class="hl-final-streak">${won ? `Solved in <strong>${attempts.length}/${MAX_ATTEMPTS}</strong>` : `Not solved today (${MAX_ATTEMPTS}/${MAX_ATTEMPTS})`}</p>
      <img class="daily-answer-cover" src="${escapeHtml(API_BASE + challenge.cover)}" alt="" />
      ${answer ? `<p class="section-sub">${escapeHtml(answer.title)}</p>` : ''}
      <div class="daily-emoji-grid">${emojiGrid(attempts)}</div>
      <div id="daily-stats-slot">${loadingHTML('TALLYING')}</div>
      <p class="daily-countdown">Next puzzle in <strong id="daily-countdown">${formatCountdown(secondsToNextPuzzle())}</strong></p>
      <div class="hero-actions" style="justify-content:center;margin-top:20px">
        <button class="btn-pow btn-pow--pink" id="copy-result">📋 COPY RESULT</button>
        ${answer ? `<a href="${kind.link(answer)}" class="btn-pow btn-pow--outline">View ${kind.noun === 'manga' ? 'Manga' : 'Anime'}</a>` : ''}
        <a href="${kind.other.path}" class="btn-pow btn-pow--blue">${kind.other.label}</a>
        <a href="/games" class="btn-pow btn-pow--outline">🎮 More Games</a>
      </div>
    </div>`;
}

function showResult(root, kind, challenge, result) {
  root.innerHTML = resultHTML(kind, challenge, result);
  root.querySelector('#copy-result')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(shareText(kind, challenge.puzzleNumber, result.attempts, result.won))
      .then(() => showToast('Result copied!'))
      .catch(() => showToast('Could not copy — try selecting the text manually.'));
  });
  const timer = setInterval(() => {
    const el = root.querySelector('#daily-countdown');
    if (!el) { clearInterval(timer); return; }
    el.textContent = formatCountdown(secondsToNextPuzzle());
  }, 1000);
  loadStats(kind).then((stats) => {
    const slot = root.querySelector('#daily-stats-slot');
    if (slot) slot.innerHTML = statsPanelHTML(stats, result.won ? result.attempts.length : null);
  });
}

export function renderMangaDailyChallenge(root) {
  return renderDaily(root, KINDS.manga);
}

export function renderDailyChallenge(root) {
  return renderDaily(root, KINDS.anime);
}

async function renderDaily(root, kind) {
  document.title = `${kind.title} — AniNest`;
  root.innerHTML = loadingHTML(`PICKING TODAY’S MYSTERY ${kind.noun.toUpperCase()}`);

  let state;
  try {
    state = await kind.state();
  } catch {
    root.innerHTML = errorHTML('Couldn’t load today’s challenge — try again shortly!');
    wireRetry(root, () => renderDaily(root, kind));
    return;
  }
  const challenge = { date: state.date, puzzleNumber: state.puzzleNumber, cover: state.cover };
  const resultOf = (s) => ({ attempts: s.guesses, won: s.won, answer: s.answer });

  // A signed-in player's finished puzzle comes from the server; a visitor's
  // from this browser, where their results (and stats) are kept.
  if (state.over) {
    saveResult(kind, state.date, resultOf(state));
    showResult(root, kind, challenge, resultOf(state));
    return;
  }
  const saved = Auth.get().user ? null : loadResult(kind, state.date);
  if (saved) {
    showResult(root, kind, challenge, saved);
    return;
  }

  let locked = false;

  function finish(final) {
    const result = resultOf(final);
    saveResult(kind, final.date, result);
    if (result.won) { sfx('fanfare'); confetti(); } else sfx('gameover');
    showResult(root, kind, challenge, result);
  }

  function renderRound() {
    locked = false;
    const blur = BLUR_STEPS[Math.min(state.guesses.length, BLUR_STEPS.length - 1)];
    const { choices, clues, no } = state.round;

    root.innerHTML = `
      <div class="guess-header">
        <h1 class="section-title">${kind.emoji} ${kind.title} #${state.puzzleNumber}</h1>
        <div class="hl-stats">
          <span class="stat-pill">🎯 Guess ${no}/${MAX_ATTEMPTS}</span>
          <span class="stat-pill">${emojiGrid(state.guesses) || '⬜'}</span>
          ${soundToggleHTML()}
        </div>
      </div>
      <p class="section-sub">One shared mystery ${kind.noun}, every day — same puzzle for everyone. Guess wrong and the cover unblurs a little more.</p>

      <div class="guess-arena fx-slide-in" id="guess-arena">
        <div class="guess-poster-frame" id="guess-poster">
          <img src="${escapeHtml(API_BASE + state.cover)}" alt="Mystery ${kind.noun} cover" style="filter:blur(${blur}px) saturate(0.3) brightness(0.8)" />
          <span class="guess-poster-mark" style="opacity:${blur === 0 ? 0 : 1}">?</span>
        </div>
        <p class="guess-reveal-title" id="guess-reveal-title" aria-live="polite"></p>
        <div class="speech-bubble">${escapeHtml(state.synopsis)}</div>
        ${clues.length ? `<div class="clue-chips fx-stagger">${clues.map((c) => `<span class="stat-pill">${escapeHtml(c)}</span>`).join('')}</div>` : ''}
        <div class="guess-choices" id="guess-choices">
          ${choices.map((c, i) => `<button class="guess-choice" data-id="${escapeHtml(c.id)}"><kbd>${i + 1}</kbd> ${escapeHtml(c.title)}</button>`).join('')}
        </div>
      </div>
    `;
    wireSoundToggle(root);
    root.querySelectorAll('.guess-choice').forEach((btn) => {
      btn.addEventListener('click', () => guess(btn.dataset.id));
    });
  }

  function reveal(answer) {
    root.querySelector('#guess-poster img')?.style.setProperty('filter', 'blur(0) saturate(1) brightness(1)');
    root.querySelector('#guess-poster')?.classList.add('is-revealed');
    const titleEl = root.querySelector('#guess-reveal-title');
    if (titleEl) titleEl.textContent = answer.title;
  }

  async function guess(chosenId) {
    if (locked) return;
    locked = true;
    const played = state.guesses.length;
    let next;
    try {
      next = await kind.guess(state.date, [...state.picks, chosenId]);
    } catch (err) {
      showToast(err.status === 400 ? err.message : 'Couldn’t check that guess — try again.');
      locked = false;
      return;
    }
    // The server keeps a signed-in player's guesses: if they moved on in
    // another tab, show where they really are.
    if (next.guesses.length !== played + 1) {
      state = next;
      if (state.over) finish(state); else renderRound();
      return;
    }
    state = next;
    const correct = next.guesses.at(-1) === 'correct';
    const buttons = root.querySelectorAll('.guess-choice');

    if (correct) {
      // Only reveal which choice was correct here - the puzzle is over, so
      // there's nothing left to spoil.
      buttons.forEach((btn) => {
        btn.disabled = true;
        btn.classList.add(btn.dataset.id === chosenId ? 'is-correct' : 'is-muted');
      });
      reveal(next.answer);
      sfx('correct');
      popText(['GENIUS!', 'SUPERB!', 'NICE!', 'PHEW!'][next.guesses.length - 1], { anchor: root.querySelector('#guess-poster'), big: true });
      setTimeout(() => finish(next), 1300);
      return;
    }

    lamentWrong(root.querySelector('#guess-arena'));
    // A wrong guess with attempts left reveals nothing: the server hasn't
    // said which choice was right, and only does once the puzzle is lost.
    buttons.forEach((btn) => {
      btn.disabled = true;
      const id = btn.dataset.id;
      if (next.over && id === String(next.answer.id)) btn.classList.add('is-correct');
      else if (id === chosenId) btn.classList.add('is-wrong');
      else if (next.over) btn.classList.add('is-muted');
    });

    if (next.over) {
      reveal(next.answer);
      setTimeout(() => finish(next), 1500);
      return;
    }
    setTimeout(renderRound, 1200);
  }

  function onKey(e) {
    if (!root.isConnected || !root.querySelector('.guess-choice')) {
      if (!root.isConnected) document.removeEventListener('keydown', onKey);
      return;
    }
    const n = Number(e.key);
    if (n >= 1 && n <= 4) root.querySelectorAll('.guess-choice')[n - 1]?.click();
  }
  document.addEventListener('keydown', onKey);
  window.addEventListener('routechange', () => document.removeEventListener('keydown', onKey), { once: true });

  renderRound();
}
