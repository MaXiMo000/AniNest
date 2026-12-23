import { test, expect } from '@playwright/test';
import { mockApi, POOL } from './mockApi.js';

// A saved copy like the one the build writes into index.html (scripts/home-snapshot.mjs).
const now = new Date();
const seasonKey = `${['winter', 'winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'fall', 'fall', 'fall'][now.getUTCMonth()]}-${now.getUTCFullYear()}`;
const card = (i, status) => ({ mal_id: 9000 + i, title: `Saved Show ${i}`, image: POOL[i].images.jpg.image_url, score: 8.1, type: 'TV', episodes: 12, year: 2026, status, synopsis: `Saved synopsis ${i}.` });
const COPY = {
  savedAt: now.toISOString(),
  seasonKey,
  airing: Array.from({ length: 14 }, (_, i) => card(i, 'Currently Airing')),
  season: Array.from({ length: 12 }, (_, i) => card(20 + i, 'Currently Airing')),
  top: Array.from({ length: 14 }, (_, i) => card(40 % 60 + i, 'Finished Airing')),
};

async function withSavedCopy(page) {
  await page.route('http://localhost:5199/', async (route) => {
    const res = await route.fetch();
    const html = (await res.text()).replace('</head>', `<script type="application/json" id="home-snapshot">${JSON.stringify(COPY)}</script></head>`);
    await route.fulfill({ response: res, body: html });
  });
}

test('home draws from its saved copy while the server wakes, then swaps in live lists without moving', async ({ page }) => {
  await mockApi(page, { delayMs: 5000 });
  await withSavedCopy(page);
  await page.addInitScript(() => {
    window.__shift = 0;
    new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shift += e.value; }).observe({ type: 'layout-shift', buffered: true });
  });
  const started = Date.now();
  await page.goto('/');
  const hero = page.locator('.hero-title');
  await expect(hero).toHaveText(/Saved Show \d/);
  expect(Date.now() - started).toBeLessThan(3000);
  await expect(page.locator('[data-section="airing"] .card-title').first()).toHaveText('Saved Show 0');
  await expect(page.locator('[data-stamp="airing"]')).toContainText('refreshing');
  await expect(page.locator('#server-status')).toBeVisible();
  await expect(page.locator('#server-status')).toContainText('Waking the server');

  // Live lists arrive: sections change in place, the hero stays, the pill goes.
  await page.evaluate(() => { window.__shift = 0; });
  await expect(page.locator('[data-section="top"] .card-title').first()).toHaveText(POOL[0].title, { timeout: 15000 });
  await expect(page.locator('[data-stamp="top"]')).toHaveText('The highest-rated anime of all time');
  await expect(hero).toHaveText(/Saved Show \d/);
  await expect(page.locator('#server-status')).toBeHidden();
  expect(await page.evaluate(() => window.__shift)).toBeLessThan(0.05);
});

test('a page that needs the server waits for it, with the wake-up card once it is slow', async ({ page }) => {
  await mockApi(page, { delayMs: 4000 });
  await page.goto('/games');
  await expect(page.locator('.cold-start h1')).toHaveText('AniNest is waking up');
  await expect(page.locator('.cold-start')).toBeHidden({ timeout: 15000 });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('never calls a finished show "airing"', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.locator('[data-section="airing"] .anime-card').first()).toBeVisible();
  const titles = await page.locator('[data-section="airing"] .card-title').allTextContents();
  const finished = POOL.filter((a) => a.status !== 'Currently Airing').map((a) => a.title);
  expect(titles.filter((t) => finished.includes(t))).toEqual([]);
  const tag = await page.locator('.hero-tag').textContent();
  const heroTitle = await page.locator('.hero-title').textContent();
  if (tag.includes('AIRING')) expect(finished).not.toContain(heroTitle);
});

test('the first screen says what AniNest is for, with three things to do without an account', async ({ page }) => {
  await mockApi(page, { delayMs: 5000 });
  await withSavedCopy(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const pitch = page.locator('.home-pitch');
  await expect(pitch.getByRole('heading', { level: 1 })).toHaveText('Watch free. Play daily. Find your next anime.');
  for (const [name, href] of [[/FREE EPISODES/, '/free'], [/TODAY’S PUZZLE/, '/games/daily'], [/SEARCH BY VIBE/, '/vibe']]) {
    const link = pitch.getByRole('link', { name });
    await expect(link).toHaveAttribute('href', href);
    await expect(link).toBeInViewport();
  }
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
});
