-- The anime daily's wrong answers, stored with the puzzle like the manga
-- daily's, so every player gets the same rounds and the server can deal them.
ALTER TABLE daily_challenges ADD COLUMN distractors TEXT;

-- A signed-in player's guesses on a daily puzzle (lib/dailyPlay.js): the
-- server judges each one, so the result it records (daily_results,
-- manga_daily_results) is what it saw, not what the page reported.
CREATE TABLE daily_plays (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game TEXT NOT NULL,               -- 'anime' or 'manga'
  date TEXT NOT NULL,
  guesses TEXT NOT NULL DEFAULT '[]', -- JSON: the choice ids picked, in order
  PRIMARY KEY (user_id, game, date)
);
