// Server-side Jikan client. Because the pacing lives on the backend instead
// of in each visitor's browser, ALL visitors to the site share a single
// 2 req/s pacer against Jikan's public rate limit — one busy afternoon of
// traffic no longer multiplies into one Jikan request-budget per tab.

import { upstreamFetch } from './upstream.js';

const BASE = 'https://api.jikan.moe/v4';
const MIN_GAP_MS = 500;

export async function jikanGet(path, params = {}) {
  const url = new URL(BASE + path);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  });

  for (let attempt = 0; ; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await upstreamFetch(url.href, { minGapMs: MIN_GAP_MS, dep: 'anime-api' });
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
      continue;
    }
    if (!res.ok) {
      const err = new Error(`Jikan error ${res.status} on ${path}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }
}
