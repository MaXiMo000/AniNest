// sitemap.xml: the app's public pages, the pages built ahead of time at the
// addresses the host serves them from (src/lib/pageAddress.js).

import { escapeHtml } from '../src/lib/html.js';
import { prebuiltAddress } from '../src/lib/pageAddress.js';

const PAGES = [
  '/', '/browse', '/schedule', '/free', '/vibe', '/manga', '/novels', '/novels/free', '/vn',
  '/games', '/games/daily', '/games/manga-daily', '/games/guess-the-anime', '/games/higher-lower', '/games/timeline', '/games/quiz',
  '/tournament', '/predictions', '/leaderboard/xp', '/screenshot-search', '/tier-list', '/privacy', '/terms',
];

export function sitemap(origin, prebuiltPaths = []) {
  const prebuilt = new Set(prebuiltPaths);
  const urls = [...new Set([...PAGES, ...prebuiltPaths])]
    .map((path) => `  <url><loc>${escapeHtml(origin + (prebuilt.has(path) ? prebuiltAddress(path) : path))}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}
