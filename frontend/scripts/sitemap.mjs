// sitemap.xml: the app's public pages, and the pages built for single titles.

import { escapeHtml } from '../src/lib/html.js';

const PAGES = [
  '/', '/browse', '/schedule', '/free', '/vibe', '/manga', '/novels', '/novels/free', '/vn',
  '/games', '/games/daily', '/games/manga-daily', '/games/guess-the-anime', '/games/higher-lower', '/games/timeline', '/games/quiz',
  '/tournament', '/predictions', '/leaderboard/xp', '/screenshot-search', '/tier-list', '/privacy', '/terms',
];

export function sitemap(origin, extraPaths = []) {
  const urls = [...new Set([...PAGES, ...extraPaths])].map((path) => `  <url><loc>${escapeHtml(origin + path)}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}
