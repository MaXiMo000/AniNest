# AniNest 🪺

A comic-book styled home base for anime **and** manga fans. Discover and track what you watch and read, write reviews,
watch official free episodes from licensed YouTube channels, level up through XP, play anime games, and get notified
when something you follow has new episodes or chapters.

**Live:** https://aninest-frontend.onrender.com

Full stack with no framework on either side: a Vite + vanilla JS single-page app and an Express API on SQLite (Turso).

| Home | Anime page | Game Zone |
|---|---|---|
| ![Home page](.github/screenshots/home.jpg) | ![Anime detail page](.github/screenshots/anime.jpg) | ![Game Zone](.github/screenshots/games.jpg) |

| Browse manga | Free and official episodes |
|---|---|
| ![Manga browsing](.github/screenshots/manga.jpg) | ![Free official episodes by country](.github/screenshots/free-episodes.jpg) |

| Home on a phone | Anime page on a phone |
|---|---|
| <img src=".github/screenshots/mobile-home.jpg" alt="Home page on a phone" width="260"> | <img src=".github/screenshots/mobile-anime.jpg" alt="Anime page on a phone" width="260"> |

## Features

**Anime**
- **Home**: spotlight hero, airing-today ticker, trending, this season, all-time top, genre tiles, "Feeling Lucky", recently viewed,
  and personal recommendations built from your favorites.
- **Browse and search** with several genres at once, type, status, year, season, minimum score and sort, plus a weekly
  airing **schedule**. Active filters show as removable chips, and on phones the filters fold away so results come first.
- **Detail pages**: synopsis, stats, trailer, characters and voice actors, studio and voice-actor pages, "where to watch" links
  (official platforms only), similar titles, community reviews, and an **OP/ED jukebox**.
- **Watch free (official)**: episodes uploaded by licensed channels (Muse Asia, Ani-One Asia, Crunchyroll) play in one embedded
  player with language tabs and episode ranges. Anyone signed in can suggest a link, and an admin reviews it.
- **Favorites with watch status** (Watching / Plan to Watch / Completed / Dropped), **compare mode**, a **tier-list maker** with
  PNG export, **screenshot search** (find an anime from a single frame), and **AniList list import**.

**Manga**
- Browse by tag, origin (manga, manhwa, manhua), demographic, status and year, sorted by popularity, latest update, newest or A-Z.
- Detail pages, a reading list with status, and reviews. "Read" links go to official sources (MANGA Plus, VIZ, Webtoons);
  AniNest never hosts or embeds chapters.

**Novels**
- Light novels from AniList: browse, detail pages, a reading list with volume progress, reviews and official reading links.
- **Classics reader**: tens of thousands of public-domain books from Project Gutenberg, filtered by topic, era and language,
  read inside AniNest chapter by chapter, with text size and font settings and your place saved. Finishing a classic earns
  XP and the Bookworm badges, and reading on consecutive days builds a streak. Only books Gutenberg lists as out of
  copyright are served.
  - **Listen**: free LibriVox audiobooks recorded from the same edition, streamed from archive.org.
  - **Quote cards**: select a passage to share it as an image with a link back to the chapter.
  - **Offline**: save a whole book in the installed app and read it without a connection.
  - **Anime and the classics**: anime made from public-domain books link to "Read the original" (Hellsing to *Dracula*,
    Gankutsuou to *The Count of Monte Cristo*, Bungo Stray Dogs to the writers it names), and the reader links back.
- Visual novels from VNDB, including complete official freeware.

**Community and gamification**
- Accounts, public profiles (`/u/<username>`) and achievement badges (including daily-win, game-variety and per-game
  mastery badges).
- **XP and levels** earned from your activity (favorites, reviews, completions, game streaks, daily challenges, approved
  links), with a global **XP leaderboard**.
- **Game Zone**: 11 games with 13 leaderboards (all-time and weekly), sound effects, comic animations and "challenge a friend"
  links that replay the same deck:
  - **Daily Challenge** and **Manga Daily**: one shared mystery per day, Wordle-style, with win streaks, a guess distribution
    and a 5-week calendar.
  - **Guess the Anime**: Easy / Normal / Hard, three lives, clues you buy (synopsis, genres, year and studio, a clearer cover),
    multiple choice or typed answers, and a 60-second **Blitz**.
  - **Higher or Lower** by score, popularity, episode count or release year, with a combo multiplier.
  - **Name That Opening** (12-second clips from AnimeThemes), **Timeline** (sort by release year), **Emoji Plot**,
    **Cast Call** (main cast and voice actors), **Studio Match** and **Source Material**.
  - **Taste Quiz**: 8 questions drawn from 33, a taste persona and three picks with reasons.
  - **My Game Stats** (`/games/stats`): plays, bests, averages, weekly bests, ranks and recent-run sparklines.
- **Profile taste dashboard**: completion rate, estimated time watched, watch status and top genres.
- **Light and dark themes** (toggle in the header).
- **Notifications**: a header bell for new free episodes of anime you follow and new chapters of manga you're reading.

**Admin**: a curation page that bulk-imports a channel's episodes through the YouTube Data API, matches them to the right
anime and season, and puts anything uncertain in a review queue.

Also: installable as a PWA, works on phones, and the site stays up when an upstream API is down (see below).

## Tech stack

| | |
|---|---|
| Frontend | Vite, vanilla JS modules, a History API router with real page URLs, hand-written CSS, `vite-plugin-pwa` |
| Backend | Node 22+, Express, `zod`, `helmet`, `express-rate-limit`, `bcryptjs`, `pino` |
| Database | SQLite through `@libsql/client`: a local file in development, [Turso](https://turso.tech) in production |
| Data | [AniList](https://anilist.co), [Jikan](https://jikan.moe), [MangaDex](https://mangadex.org), [AnimeThemes](https://animethemes.moe), [trace.moe](https://trace.moe), [Project Gutenberg](https://www.gutenberg.org), [LibriVox](https://librivox.org), YouTube Data API |
| Hosting | [Render](https://render.com) Blueprint (`render.yaml`): a static site plus a web service |

## Project structure

```
AniNest/
  frontend/            Vite SPA (src/main.js, src/lib, src/pages)
    scripts/           build-time pages: the home page's saved copy, title and feature pages, the sitemap
    test/              unit tests (Vitest)
    e2e/               browser smoke tests (Playwright) against a mocked API
  backend/             Express API (src/app.js, src/server.js, src/lib, src/routes, src/middleware)
    src/migrations/    numbered SQL migrations, applied in order on boot (src/lib/migrate.js)
    test/              integration tests and the outage drill (node:test)
  .github/workflows/   CI, and the scheduled run of background jobs (jobs.yml)
  render.yaml          Render Blueprint for both services
  DEPLOY.md            deployment guide
  SECURITY.md          how to report a vulnerability
```

## Running locally

Requires Node 22.13 or newer. Use two terminals:

```bash
# Backend: http://localhost:8787
cd backend
npm install
cp .env.example .env
npm run dev
```

```bash
# Frontend: http://localhost:5173
cd frontend
npm install
npm run dev
```

With no database settings, the backend creates a SQLite file at `backend/data/aninest.db`. The frontend reaches the API through
`VITE_API_URL` (`frontend/.env`, default `http://localhost:8787`). Everything is optional beyond that. To use the admin page, add your
username to `ADMIN_USERNAMES` after registering and restart the backend. Set `YOUTUBE_API_KEY` to enable channel imports.
`backend/.env.example` documents every variable.

## Testing

```bash
cd backend && npm test          # API integration tests, migrations and the outage drill
cd backend && npm run drill     # just the outage drill, with its report
cd frontend && npm test         # frontend unit tests (Vitest)
cd frontend && npm run test:e2e # browser smoke tests (Playwright)
```

The frontend unit tests cover the games' pure logic (answer matching, seeded decks, quiz scoring, streak and stats maths).
The browser tests play every game in Chromium against a mocked API (`frontend/e2e/mockApi.js`), so they need no backend. Run
`npx playwright install chromium` once first.

The backend integration tests run against a real, temporary database, using only Node's built-in `node:test` and `fetch`. They cover the
auth lifecycle, CSRF, validation, SQL-injection and XSS attempts, rate limits, per-account isolation, favorites, reviews, manga,
free-episode submission and review, the import title parser and matcher, admin gating, XP, game-run checks, notifications and the
persistent cache. Live third-party APIs are deliberately not called, so the suite stays deterministic and doesn't use up shared quotas.
A migration test loads the schema the last release before migrations left behind and checks the migrations adopt it unchanged.

## How the data layer stays reliable

The browser only talks to AniNest's own API, and only the backend calls third-party services:

- **Fallbacks**: anime data comes from AniList first, and Jikan (MyAnimeList) takes over when AniList fails.
- **Timeouts and circuit breakers**: every outbound call goes through one helper (`backend/src/lib/upstream.js`) with a hard
  timeout (8 s by default) and a breaker per host: after five failures in a row, calls to that host fail at once for 30 s, then
  one trial call decides whether it is back. Hosts with a shared rate limit (Jikan, MangaDex) are paced there too.
- **Two caches**: an in-memory cache absorbs repeat traffic and, once an entry expires, serves it while one call refreshes it.
  A database-backed cache keeps the last good copy of detail pages, rankings, schedules and theme lists. When a provider is
  down visitors get that copy, and when it is slow they get it after 1.5 s while the call finishes in the background.
- **Rate-limit aware**: bulk imports are paced to AniList's 30 requests a minute and pause on `429 Retry-After`.
- **Degrades per section**: if the OP/ED service is down, only the jukebox shows "temporarily unavailable" and the rest of the page loads.
- **A home page that doesn't wait for the server**: each build writes a saved copy of the home lists into `index.html`
  (one AniList request), and the browser keeps a newer one after each visit. Home draws from it at once, says "waking the
  server" in a corner while the API starts, and swaps in live lists in place when they arrive. Pages that need sign-in
  state wait for the server as before.
- **Title pages for search and sharing**: the same build request writes a page for each of about 80 popular, top-rated,
  airing and in-season titles (`/anime/<id>/`, with structured data, a poster preview and official streaming links),
  pages with their own previews for the daily puzzle, free episodes and vibe search, and the sitemap. The static host
  serves these files before its catch-all rewrite to the app, at their addresses ending in a slash (it finds a folder's
  page only there), so that is the address their canonical links, the sitemap, share links and the address bar use, and
  an old link without the slash opens the app, which moves to it. They open at once and link previews work while the
  server sleeps; the live page replaces a title page in place once the API answers.
- **Background jobs that survive sleep**: the free plan stops the server after 15 idle minutes, so a scheduled GitHub Action
  calls `POST /api/jobs/run` every three hours to wake it and run whatever is due (chapter checks, the weekly digest,
  reminders, link checks, cache warm-up). A table of last runs keeps the two triggers from overlapping.

### Outage drill

`npm run drill` runs the real app against simulated providers: ordinary traffic fills the caches, every stored copy is aged
by a week, and the same visitor traffic (300 requests, 10 at a time) is replayed while every provider is down. Latest run:

| Outage | All requests answered | Pages visited before | Searches made before | p50 | p95 | Calls to providers |
|---|---|---|---|---|---|---|
| Every provider hangs, server already running | 88.3% | 100% | 100% | 6 ms | 1.5 s | 61 |
| Every provider refuses connections, server just woke | 73.7% | 100% | 0% | 13 ms | 1.0 s | 20 |
| Every provider answers 503, server just woke | 73.7% | 100% | 0% | 15 ms | 1.0 s | 20 |
| Every provider hangs, server just woke | 73.7% | 100% | 0% | 5 ms | 1.5 s | 53 |

The requests that go unanswered are pages nobody had opened before the outage, and, after a restart, free-text searches,
which are kept in memory only. Without timeouts, one hanging provider held each request for up to five minutes (Node's
default wait for response headers).

## Security

Hashed passwords, hashed session tokens in httpOnly cookies kept out of the logs, CSRF protection, optional two-factor
login, email verification, rate limits, validated input, a strict Content-Security-Policy, user-written text rendered
through an auto-escaping template helper, ranked games and the daily puzzles judged on the server, and a daily AI
allowance per person. Dependabot keeps dependencies current.
See [SECURITY.md](SECURITY.md) for the full list and how to report a problem.

## Deployment

See [DEPLOY.md](DEPLOY.md). In short: create a Turso database, create a Render Blueprint from this repo and fill in the
prompted variables, then give the scheduled-jobs workflow its URL and token.

## Privacy

What AniNest stores and why is on the site's [privacy page](https://aninest-frontend.onrender.com/privacy), with the
[terms of use](https://aninest-frontend.onrender.com/terms) beside it.

## Content and credits

AniNest links to and embeds only official sources: trailers and free episodes from official, licensed YouTube channels,
and "where to watch/read" links to licensed platforms. Anime data comes from AniList and MyAnimeList (via Jikan), manga data from
MangaDex, themes from AnimeThemes and scene search from trace.moe. Public-domain books come from Project Gutenberg and their
audiobooks from LibriVox volunteers. The games are built from that same data and reproduce no character art.
