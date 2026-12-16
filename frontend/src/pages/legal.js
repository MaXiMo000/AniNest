// The privacy policy and terms of use. Static text: keep it in step with
// what the backend actually stores (backend/src/migrations) and calls.

const UPDATED = '15 December 2026';
const REPO = 'https://github.com/MaXiMo000/AniNest';
const link = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;

function legalPage(title, intro, sections) {
  return `
    <article class="legal">
      <h1 class="section-title">${title}</h1>
      <p class="legal-updated">Last updated ${UPDATED}</p>
      <p>${intro}</p>
      ${sections.map(([heading, body]) => `<section><h2>${heading}</h2>${body}</section>`).join('')}
    </article>`;
}

const PRIVACY = [
  ['What AniNest stores', `
    <ul>
      <li><strong>Your account:</strong> username, email address, a bcrypt hash of your password (never the password itself), when you joined, and your settings: private profile, which alerts you get, the weekly email.</li>
      <li><strong>What you add:</strong> favorites and watch status, episode and reading progress, custom lists, reviews and ratings, review reports you send, who you follow, game guesses, results and scores, season predictions, and free-episode links you suggest.</li>
      <li><strong>Sign-in security:</strong> hashed session tokens (a session lasts 7 days), a hashed random identifier for each browser that has signed in to your account, so a sign-in from a new one can be emailed to you, counts of failed sign-ins to stop password guessing, and, if you turn on two-factor sign-in, your authenticator secret (encrypted) and hashed recovery codes.</li>
      <li><strong>Email links:</strong> hashed one-time tokens for confirming your email, resetting your password and unsubscribing from the weekly email.</li>
      <li><strong>Push alerts</strong>, only if you turn them on: your browser’s push subscription, an address at your browser maker’s push service with its encryption keys.</li>
      <li><strong>AI search allowance:</strong> if you use the AI-assisted vibe search, how many AI requests you made each day, counted by account, or by IP address when you’re signed out. These counts are deleted after a week.</li>
    </ul>`],
  ['Server logs', `
    <p>AniNest’s server logs each request (time, method, address, status, response time, your IP address and browser type) to keep the service running and to fix problems. Sign-in cookies and tokens are removed from these logs. Error reports the app sends (an error message and the page it happened on) are logged the same way. The hosting provider keeps logs for a limited time.</p>`],
  ['Cookies and storage in your browser', `
    <p>AniNest sets three cookies, all first-party, httpOnly and needed for the site to work: <code>aninest_sid</code> (your session, 7 days), <code>aninest_csrf</code> (stops other sites from submitting forms as you) and <code>aninest_device</code> (remembers this browser for sign-in alerts, about 13 months). There are no advertising or analytics cookies and no trackers.</p>
    <p>Your browser’s local storage keeps your theme, recently viewed titles, game sound and stats, Daily Challenge results when you aren’t signed in, and any books you save for offline reading.</p>`],
  ['Who else is involved', `
    <ul>
      <li><strong>Hosting:</strong> Render runs the website and server; Turso hosts the database.</li>
      <li><strong>Email:</strong> verification, password-reset, sign-in alert and weekly emails are sent through Resend or Gmail, whichever the site is set up with.</li>
      <li><strong>Sign-up check:</strong> when it’s turned on, Cloudflare Turnstile checks that a new account is made by a person.</li>
      <li><strong>AI-assisted search:</strong> when it’s turned on, the text of a vibe search the built-in rules don’t understand is sent to Anthropic’s API to turn it into filters. Nothing that identifies you is sent with it.</li>
      <li><strong>Screenshot search:</strong> an image you upload is sent to trace.moe to find the scene. AniNest doesn’t keep it.</li>
      <li><strong>Anime, manga and book data:</strong> AniNest’s server reads it from AniList, Jikan (MyAnimeList), MangaDex, AnimeThemes, VNDB, Project Gutenberg and LibriVox. Your browser loads covers from their image hosts, trailers and free episodes from YouTube, opening videos from AnimeThemes, audiobooks from archive.org, fonts from Google Fonts, and the sign-up check from Cloudflare. Each of these sees your IP address when your browser loads something from it.</li>
      <li><strong>Push alerts</strong> travel through your browser maker’s push service.</li>
    </ul>
    <p>AniNest doesn’t sell your data or use it for advertising.</p>`],
  ['YouTube', `
    <p>AniNest uses YouTube API Services to find official free episodes on licensed channels and to check they still play. It never asks for access to your Google or YouTube account. Videos play in YouTube’s own player; see the ${link('https://policies.google.com/privacy', 'Google Privacy Policy')} for how Google handles that.</p>`],
  ['Your choices', `
    <ul>
      <li><strong>Get a copy:</strong> Account → “Download my data” gives you everything above that belongs to your account, as JSON.</li>
      <li><strong>Delete your account:</strong> Account → “Delete my account” removes your account and everything tied to it straight away. Free-episode links you suggested stay up, without your name.</li>
      <li><strong>Settings:</strong> the account page is where you make your profile private and choose which alerts and emails you get; every weekly email also has a one-click unsubscribe link. Push alerts are turned on and off on the notifications page, or in your browser.</li>
    </ul>`],
  ['Keeping it safe', `
    <p>Passwords are hashed with bcrypt and session tokens are stored hashed; cookies are httpOnly; forms are protected against cross-site requests; sign-ins and other sensitive actions are rate-limited; two-factor sign-in is available. How to report a problem: ${link(`${REPO}/blob/master/SECURITY.md`, 'SECURITY.md')}.</p>`],
  ['Children', `
    <p>AniNest isn’t meant for children under 13 and doesn’t knowingly keep their data.</p>`],
  ['Changes and questions', `
    <p>If this policy changes, the date at the top changes too. Questions or requests: open an issue on ${link(REPO, 'AniNest’s GitHub repository')}.</p>`],
];

const TERMS = [
  ['Using AniNest', `
    <p>AniNest is a free, non-commercial fan site for tracking and discussing anime, manga and books. You can browse without an account. If you make one, keep your password to yourself; you’re responsible for what happens under your account.</p>`],
  ['What you post', `
    <ul>
      <li>Reviews, list names, notes and suggested links are yours. By posting them you let AniNest show them on the site.</li>
      <li>Don’t post anything illegal, hateful or harassing, spam, or spoilers without warning, and don’t suggest links to unofficial uploads. Suggested links are checked before they appear.</li>
      <li>Reviews can be reported; an admin may hide what breaks these rules, and accounts that keep breaking them may be removed.</li>
    </ul>`],
  ['Fair play', `
    <p>Don’t try to get around the games’ scoring, rate limits or security, or overload the service with automated requests. Results that come from doing so may be removed.</p>`],
  ['Other people’s content', `
    <p>Titles, descriptions, artwork and videos belong to their owners and come from the sources listed in the privacy policy. Free episodes are official uploads from licensed YouTube channels, played in YouTube’s player: by watching them you agree to be bound by the ${link('https://www.youtube.com/t/terms', 'YouTube Terms of Service')}. Classics are public-domain books from Project Gutenberg.</p>`],
  ['No guarantees', `
    <p>AniNest is provided as it is, without warranties. Data from other services may be incomplete or out of date, and the site may be unavailable at times. To the extent the law allows, AniNest isn’t liable for losses from using it.</p>`],
  ['Leaving and changes', `
    <p>You can delete your account at any time from the account page. These terms may change; the date at the top shows the latest version. Questions: open an issue on ${link(REPO, 'AniNest’s GitHub repository')}.</p>`],
];

export function renderPrivacy(root) {
  document.title = 'Privacy Policy — AniNest';
  root.innerHTML = legalPage('🔒 Privacy Policy', 'What AniNest keeps about you, why, who else is involved, and how to get your data or delete it.', PRIVACY);
}

export function renderTerms(root) {
  document.title = 'Terms of Use — AniNest';
  root.innerHTML = legalPage('📜 Terms of Use', 'The ground rules for using AniNest. The <a href="#/privacy">privacy policy</a> covers your data.', TERMS);
}
