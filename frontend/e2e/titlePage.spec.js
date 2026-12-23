import { test, expect } from '@playwright/test';
import { mockApi, POOL } from './mockApi.js';
import { titlePages, titlesOf } from '../scripts/prebuilt-pages.mjs';

// The page the build makes for a title (scripts/prebuilt-pages.mjs), answered
// for /anime/<id> the way the host answers it, before the app's own page.
const live = POOL[3];
const POSTER = 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/test.jpg';
const MEDIA = {
  idMal: live.mal_id, siteUrl: `https://anilist.co/anime/${live.mal_id}`, title: { romaji: 'Built Ahead Title', english: 'Built Ahead in English' },
  coverImage: { extraLarge: POSTER }, averageScore: 81, format: 'TV', episodes: 12, status: 'FINISHED', genres: ['Comedy'],
  description: 'A synopsis from the build.', externalLinks: [{ site: 'Crunchyroll', url: 'https://www.crunchyroll.com/x', type: 'STREAMING' }],
};

async function servePrebuilt(page) {
  await page.route('https://s4.anilist.co/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="230" height="345"><rect width="230" height="345" fill="#7b2ff7"/></svg>' }));
  await page.route(`http://localhost:5199/anime/${live.mal_id}`, async (route) => {
    const res = await route.fetch();
    const [built] = titlePages(await res.text(), titlesOf({ popular: { media: [MEDIA] } }));
    await route.fulfill({ response: res, body: built.html });
  });
}

test('a title page built ahead of time shows at once, then hands over to the live page', async ({ page }) => {
  await mockApi(page, { delayMs: 4000 });
  await servePrebuilt(page);
  const started = Date.now();
  await page.goto(`/anime/${live.mal_id}`);
  await expect(page.locator('h1')).toHaveText('Built Ahead Title');
  expect(Date.now() - started).toBeLessThan(3000);
  await expect(page).toHaveTitle('Built Ahead in English — AniNest');
  await expect(page.locator('#server-status')).toBeVisible();
  await expect(page.locator('[data-live-note]')).toContainText('on their way');

  await expect(page.locator('h1')).toHaveText(live.title, { timeout: 20000 });
  await expect(page.locator('[data-prebuilt]')).toHaveCount(0);
  await expect(page).toHaveTitle(`${live.title} — AniNest`);
  await expect(page.locator('#server-status')).toBeHidden();
});

test('a title page built ahead of time stays, with a retry, when the server can’t be reached', async ({ page }) => {
  await mockApi(page);
  await page.route('http://localhost:8787/**', (route) => route.abort());
  await servePrebuilt(page);
  await page.goto(`/anime/${live.mal_id}`);
  await expect(page.locator('[data-live-note]')).toContainText('Couldn’t load', { timeout: 10000 });
  await expect(page.locator('h1')).toHaveText('Built Ahead Title');
  await expect(page.locator('.watch-links a')).toHaveText('▶ Crunchyroll');
  await expect(page.locator('#retry-btn')).toBeVisible();
});
