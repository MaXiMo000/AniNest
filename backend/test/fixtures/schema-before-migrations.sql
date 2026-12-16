-- The schema a database had after a boot of the last release before numbered
-- migrations (dumped from sqlite_master). test/migrations.test.js checks that
-- the migrations adopt such a database without changing it.

CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  , is_admin INTEGER NOT NULL DEFAULT 0, calendar_token TEXT, is_private INTEGER NOT NULL DEFAULT 0, email_verified INTEGER NOT NULL DEFAULT 0, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, totp_last_step INTEGER NOT NULL DEFAULT -1, notify_episodes INTEGER NOT NULL DEFAULT 1, notify_chapters INTEGER NOT NULL DEFAULT 1, notify_predictions INTEGER NOT NULL DEFAULT 1, email_digest INTEGER NOT NULL DEFAULT 0, digest_sent_at TEXT, digest_token TEXT);

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  );

CREATE TABLE favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    image TEXT,
    score REAL,
    type TEXT,
    added_at TEXT NOT NULL DEFAULT (datetime('now')), status TEXT, genres TEXT, episodes INTEGER, episodes_watched INTEGER NOT NULL DEFAULT 0, progress_at TEXT, status_at TEXT,
    UNIQUE(user_id, mal_id)
  );

CREATE TABLE reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    rating INTEGER NOT NULL,
    body TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')), hidden INTEGER NOT NULL DEFAULT 0,
    UNIQUE(user_id, mal_id)
  );

CREATE TABLE daily_challenges (
    date TEXT PRIMARY KEY,
    mal_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    image TEXT,
    synopsis TEXT,
    score REAL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE game_scores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    best_streak INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, game)
  );

CREATE TABLE manga_favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    manga_id TEXT NOT NULL,
    title TEXT NOT NULL,
    image TEXT,
    format TEXT,
    status TEXT,
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, manga_id)
  );

CREATE TABLE anime_watch_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mal_id INTEGER NOT NULL,
    youtube_video_id TEXT NOT NULL,
    channel_name TEXT,
    label TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    reviewed_at TEXT, allowed_regions TEXT, blocked_regions TEXT, checked_at TEXT,
    UNIQUE(mal_id, youtube_video_id)
  );

CREATE TABLE watch_source_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    youtube_video_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    channel_name TEXT,
    group_key TEXT NOT NULL,
    series_guess TEXT NOT NULL,
    season INTEGER,
    label TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE daily_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    won INTEGER NOT NULL,
    rounds INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, date)
  );

CREATE TABLE api_cache (
    cache_key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );

CREATE TABLE manga_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    manga_id TEXT NOT NULL,
    rating INTEGER NOT NULL,
    body TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')), hidden INTEGER NOT NULL DEFAULT 0,
    UNIQUE(user_id, manga_id)
  );

CREATE TABLE game_runs (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    submitted INTEGER NOT NULL DEFAULT 0
  );

CREATE TABLE game_score_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    score INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

CREATE TABLE manga_daily_challenges (
    date TEXT PRIMARY KEY,
    manga_id TEXT NOT NULL,
    title TEXT NOT NULL,
    image TEXT,
    synopsis TEXT,
    year INTEGER,
    tags TEXT,
    distractors TEXT
  );

CREATE TABLE manga_daily_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    won INTEGER NOT NULL,
    rounds INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, date)
  );

CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    title TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    read_at TEXT
  );

CREATE TABLE manga_chapter_state (
    manga_id TEXT PRIMARY KEY,
    latest_chapter TEXT,
    checked_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE episode_log (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    watched_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, mal_id, episode)
  );

CREATE TABLE franchises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0,
    built_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE franchise_entries (
    franchise_id INTEGER NOT NULL REFERENCES franchises(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    anilist_id INTEGER NOT NULL,
    mal_id INTEGER,
    title TEXT NOT NULL,
    image TEXT,
    format TEXT,
    episodes INTEGER,
    start_date TEXT,
    tier TEXT NOT NULL,
    alt INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (franchise_id, anilist_id)
  );

CREATE TABLE episode_ratings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, mal_id, episode)
  );

CREATE TABLE it_clicked (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    PRIMARY KEY (user_id, mal_id)
  );

CREATE TABLE watch_rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  );

CREATE TABLE watch_room_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL REFERENCES watch_rooms(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    genres TEXT,
    token TEXT NOT NULL UNIQUE,
    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(room_id, user_id)
  );

CREATE TABLE watch_room_votes (
    member_id INTEGER NOT NULL REFERENCES watch_room_members(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    vote INTEGER NOT NULL,
    PRIMARY KEY (member_id, mal_id)
  );

CREATE TABLE theme_tournaments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    season TEXT NOT NULL,
    year INTEGER NOT NULL,
    kind TEXT NOT NULL,
    size INTEGER NOT NULL,
    starts_at TEXT NOT NULL,
    round_days INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(season, year, kind)
  );

CREATE TABLE theme_tournament_entries (
    tournament_id INTEGER NOT NULL REFERENCES theme_tournaments(id) ON DELETE CASCADE,
    seed INTEGER NOT NULL,
    mal_id INTEGER NOT NULL,
    anime_title TEXT NOT NULL,
    image TEXT,
    slug TEXT NOT NULL,
    song_title TEXT NOT NULL,
    artist TEXT,
    video_url TEXT,
    PRIMARY KEY (tournament_id, seed)
  );

CREATE TABLE theme_tournament_votes (
    tournament_id INTEGER NOT NULL REFERENCES theme_tournaments(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    match INTEGER NOT NULL,
    seed INTEGER NOT NULL,
    voted_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (tournament_id, user_id, round, match)
  );

CREATE TABLE password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );

CREATE TABLE login_failures (
    key TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    first_failed_at INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0
  );

CREATE TABLE review_reports (
    kind TEXT NOT NULL,
    review_id INTEGER NOT NULL,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (kind, review_id, reporter_id)
  );

CREATE TABLE anime_titles (
    mal_id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    image TEXT,
    score REAL,
    type TEXT,
    episodes INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE follows (
    follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (follower_id, followee_id)
  );

CREATE TABLE push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE prediction_leagues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    season TEXT NOT NULL,
    year INTEGER NOT NULL,
    scores_at INTEGER NOT NULL DEFAULT 0,
    final INTEGER NOT NULL DEFAULT 0, lock_reminded INTEGER NOT NULL DEFAULT 0, final_notified INTEGER NOT NULL DEFAULT 0,
    UNIQUE (season, year)
  );

CREATE TABLE prediction_shows (
    league_id INTEGER NOT NULL REFERENCES prediction_leagues(id) ON DELETE CASCADE,
    rank INTEGER NOT NULL,
    mal_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    image TEXT,
    score REAL,
    PRIMARY KEY (league_id, mal_id)
  );

CREATE TABLE predictions (
    league_id INTEGER NOT NULL REFERENCES prediction_leagues(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    score REAL NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (league_id, user_id, mal_id)
  );

CREATE TABLE manga_continuations (
    mal_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_chapter REAL NOT NULL,
    volume INTEGER,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (mal_id, user_id)
  );

CREATE TABLE custom_lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

CREATE TABLE custom_list_items (
    list_id INTEGER NOT NULL REFERENCES custom_lists(id) ON DELETE CASCADE,
    mal_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    image TEXT,
    note TEXT,
    position INTEGER NOT NULL,
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (list_id, mal_id)
  );

CREATE TABLE novel_favorites (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    novel_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    image TEXT,
    status TEXT,
    volumes_read INTEGER NOT NULL DEFAULT 0,
    volumes INTEGER,
    added_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, novel_id)
  );

CREATE TABLE novel_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    novel_id INTEGER NOT NULL,
    rating INTEGER NOT NULL,
    body TEXT,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, novel_id)
  );

CREATE TABLE classic_reads (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    authors TEXT,
    image TEXT,
    part INTEGER NOT NULL DEFAULT 0,
    max_part INTEGER NOT NULL DEFAULT 0,
    parts INTEGER NOT NULL,
    finished_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, book_id)
  );

CREATE TABLE classic_days (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    PRIMARY KEY (user_id, day)
  );

CREATE TABLE email_verifications (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );

CREATE TABLE known_devices (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_hash TEXT NOT NULL,
    first_seen TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, device_hash)
  );

CREATE TABLE totp_recovery_codes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    PRIMARY KEY (user_id, code_hash)
  );

CREATE TABLE login_challenges (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  );

CREATE TABLE hl_runs (
    id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    cards TEXT NOT NULL,
    deck TEXT NOT NULL,
    rng INTEGER NOT NULL,
    champion INTEGER NOT NULL,
    challenger INTEGER NOT NULL,
    streak INTEGER NOT NULL DEFAULT 0,
    skips INTEGER NOT NULL DEFAULT 0,
    dealt_at INTEGER NOT NULL,
    finished INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  , pool_version TEXT);

CREATE TABLE round_runs (
    id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    mode TEXT NOT NULL,
    pool TEXT NOT NULL,
    used TEXT NOT NULL,
    rng INTEGER NOT NULL,
    round TEXT NOT NULL,
    round_no INTEGER NOT NULL,
    streak INTEGER NOT NULL DEFAULT 0,
    lives INTEGER,
    skips INTEGER NOT NULL DEFAULT 0,
    dealt_at INTEGER NOT NULL,
    ends_at INTEGER,
    finished INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  , pool_version TEXT);

CREATE TABLE game_pools (
    version TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

CREATE TABLE game_recent (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game TEXT NOT NULL,
    ids TEXT NOT NULL,
    PRIMARY KEY (user_id, game)
  );

CREATE TABLE list_follows (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    list_id INTEGER NOT NULL REFERENCES custom_lists(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, list_id)
  );

CREATE INDEX idx_manga_reviews_manga ON manga_reviews(manga_id);

CREATE INDEX idx_game_runs_user ON game_runs(user_id, started_at);

CREATE INDEX idx_game_score_log_game ON game_score_log(game, created_at);

CREATE INDEX idx_game_score_log_user ON game_score_log(user_id, game);

CREATE INDEX idx_notifications_user ON notifications(user_id, read_at, updated_at);

CREATE INDEX idx_candidates_group ON watch_source_candidates(status, group_key);

CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE INDEX idx_favorites_user ON favorites(user_id);

CREATE INDEX idx_reviews_mal_id ON reviews(mal_id);

CREATE INDEX idx_game_scores_leaderboard ON game_scores(game, best_streak DESC);

CREATE INDEX idx_manga_favorites_user ON manga_favorites(user_id);

CREATE INDEX idx_watch_sources_mal_status ON anime_watch_sources(mal_id, status);

CREATE INDEX idx_watch_sources_status ON anime_watch_sources(status);

CREATE UNIQUE INDEX idx_users_calendar_token ON users(calendar_token);

CREATE INDEX idx_episode_log_user_time ON episode_log(user_id, watched_at);

CREATE INDEX idx_episode_log_mal ON episode_log(mal_id);

CREATE INDEX idx_franchise_entries_mal ON franchise_entries(mal_id);

CREATE INDEX idx_franchise_entries_anilist ON franchise_entries(anilist_id);

CREATE INDEX idx_episode_ratings_mal ON episode_ratings(mal_id, episode);

CREATE INDEX idx_it_clicked_mal ON it_clicked(mal_id);

CREATE INDEX idx_follows_followee ON follows(followee_id);

CREATE INDEX idx_push_subscriptions_user ON push_subscriptions(user_id);

CREATE INDEX idx_custom_lists_user ON custom_lists(user_id);

CREATE INDEX idx_novel_reviews_novel ON novel_reviews(novel_id);

CREATE INDEX idx_hl_runs_user ON hl_runs(user_id, created_at);

CREATE INDEX idx_round_runs_user ON round_runs(user_id, created_at);

CREATE UNIQUE INDEX idx_users_username_nocase ON users(username COLLATE NOCASE);
