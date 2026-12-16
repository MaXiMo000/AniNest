import { db } from './db.js';
import { getDailyChallenge } from './dailyChallenge.js';
import { getMangaDailyChallenge } from './mangaDaily.js';
import { synopsisSnippet } from './roundGames.js';
import { hashString, shuffleSeeded } from './hlGame.js';

// Both daily puzzles are played against the server. The page gets the clues
// and one round's four choices at a time, never which is right; each guess is
// judged here. A signed-in player's guesses are kept in daily_plays, so the
// result recorded for XP and stats is the one the server saw. Signed-out
// players are judged too, but nothing of theirs is stored.

export const MAX_GUESSES = 4;

const GAMES = {
  anime: {
    load: getDailyChallenge,
    results: 'daily_results',
    cover: (date) => `/api/games/daily/cover?date=${date}`,
    clues: (a, round) => (round >= 2 && a.score ? [`★ ${Number(a.score).toFixed(1)} score`] : []),
  },
  manga: {
    load: getMangaDailyChallenge,
    results: 'manga_daily_results',
    cover: (date) => `/api/games/manga-daily/cover?date=${date}`,
    clues: (a, round) => [
      ...(round >= 1 ? (a.tags || []).slice(0, 3) : []),
      ...(round >= 2 && a.year ? [`📅 ${a.year}`] : []),
    ],
  },
};

// The choices after `picks` (the wrong ids picked so far): the answer and
// three wrong answers. A round keeps the wrong answers the player passed over
// and replaces only the one they picked with the next stored one. Dealing
// three fresh ones each round left the answer as the only title carried over,
// which gave it away after one miss; now one miss leaves three candidates and
// two leave two. Shuffled the same for everyone who picked the same way.
function choicesFor(puzzle, picks) {
  let shown = puzzle.distractors.slice(0, 3);
  let next = 3;
  for (const picked of picks) {
    shown = shown.filter((d) => String(d.id) !== picked);
    while (shown.length < 3 && next < puzzle.distractors.length) shown.push(puzzle.distractors[next++]);
  }
  const [shuffled] = shuffleSeeded([...shown, puzzle.answer], hashString(`${puzzle.date}:${picks.join(',')}`));
  return shuffled.map((c) => ({ id: String(c.id), title: c.title }));
}

// What the page may see after `guesses` (choice ids, oldest first). The
// player's own picks come back too, for a signed-out page to send with its
// next guess.
function view(game, puzzle, guesses) {
  const answerId = String(puzzle.answer.id);
  const won = guesses.at(-1) === answerId;
  const over = won || guesses.length >= MAX_GUESSES;
  const round = guesses.length;
  return {
    date: puzzle.date,
    puzzleNumber: puzzle.puzzleNumber,
    cover: GAMES[game].cover(puzzle.date),
    synopsis: synopsisSnippet({ title: puzzle.answer.title, synopsis: puzzle.answer.synopsis }),
    guesses: guesses.map((id) => (id === answerId ? 'correct' : 'wrong')),
    picks: guesses,
    over,
    ...(over
      ? { won, answer: { id: puzzle.answer.id, title: puzzle.answer.title } }
      : { round: { no: round + 1, choices: choicesFor(puzzle, guesses), clues: GAMES[game].clues(puzzle.answer, round) } }),
  };
}

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

async function storedGuesses(game, date, userId) {
  await db.execute({ sql: 'INSERT INTO daily_plays (user_id, game, date) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', args: [userId, game, date] });
  const row = (await db.execute({ sql: 'SELECT guesses FROM daily_plays WHERE user_id = ? AND game = ? AND date = ?', args: [userId, game, date] })).rows[0];
  return row.guesses;
}

// Today's puzzle as this player stands on it.
export async function dailyState(game, userId) {
  const puzzle = await GAMES[game].load();
  if (!userId) return view(game, puzzle, []);
  return view(game, puzzle, JSON.parse(await storedGuesses(game, puzzle.date, userId)));
}

const isChoice = (puzzle, earlier, id) => choicesFor(puzzle, earlier).some((c) => c.id === id);

// Judges the last of `picks` (every choice id picked on the puzzle for `date`,
// oldest first). A signed-out page sends its earlier picks, and each is
// checked against the round it was dealt in. For a signed-in player the
// stored guesses are the earlier picks: a guess made from any other state (a
// double click, a second tab) changes nothing and gets the current state back.
export async function dailyGuess(game, { date, picks }, userId) {
  const puzzle = await GAMES[game].load(date);
  const answerId = String(puzzle.answer.id);
  const choice = picks.at(-1);
  if (!userId) {
    picks.forEach((id, i) => {
      if (!isChoice(puzzle, picks.slice(0, i), id) || (i < picks.length - 1 && id === answerId)) throw badRequest('That isn’t one of this round’s choices.');
    });
    return view(game, puzzle, picks);
  }

  const raw = await storedGuesses(game, date, userId);
  const guesses = JSON.parse(raw);
  const current = view(game, puzzle, guesses);
  if (current.over || picks.length !== guesses.length + 1 || picks.slice(0, -1).some((id, i) => id !== guesses[i])) return current;
  if (!isChoice(puzzle, guesses, choice)) throw badRequest('That isn’t one of this round’s choices.');
  const next = [...guesses, choice];
  // Only from the state just read, so two requests can't both add a guess.
  const saved = await db.execute({
    sql: 'UPDATE daily_plays SET guesses = ? WHERE user_id = ? AND game = ? AND date = ? AND guesses = ?',
    args: [JSON.stringify(next), userId, game, date, raw],
  });
  if (!Number(saved.rowsAffected)) return view(game, puzzle, JSON.parse(await storedGuesses(game, date, userId)));

  const result = view(game, puzzle, next);
  if (result.over) {
    await db.execute({
      sql: `INSERT INTO ${GAMES[game].results} (user_id, date, won, rounds) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, date) DO NOTHING`,
      args: [userId, date, result.won ? 1 : 0, next.length],
    });
  }
  return result;
}

// The stored cover address of the puzzle for `date`, for the image proxy.
export async function dailyCover(game, date) {
  return (await GAMES[game].load(date)).answer.image || null;
}
