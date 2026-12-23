// The AniList client's query shapes, against a stubbed fetch: no live calls.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const { anilistTopAnime } = await import('../src/lib/anilist.js');
const { resetUpstreams } = await import('../src/lib/upstream.js');

const realFetch = globalThis.fetch;
let sent;
function stubAniList(media) {
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ data: { Page: { pageInfo: { hasNextPage: false }, media } } });
  };
}
afterEach(() => { globalThis.fetch = realFetch; resetUpstreams(); });

const show = { id: 1, idMal: 5114, title: { english: 'Fullmetal Alchemist: Brotherhood' }, status: 'FINISHED', format: 'TV', averageScore: 90, episodes: 64 };

test('the top list honours its filter, so "airing" means on air now', async () => {
  stubAniList([show]);
  await anilistTopAnime(1, 'airing');
  assert.deepEqual([sent.variables.sort, sent.variables.status], [['SCORE_DESC'], 'RELEASING']);
  assert.ok(sent.variables.minPopularity > 0, 'only shows popular enough for the score to mean something');

  await anilistTopAnime(2, 'upcoming');
  assert.deepEqual([sent.variables.page, sent.variables.sort, sent.variables.status], [2, ['POPULARITY_DESC'], 'NOT_YET_RELEASED']);
  await anilistTopAnime(1, 'favorite');
  assert.deepEqual([sent.variables.sort, sent.variables.status], [['FAVOURITES_DESC'], undefined]);
});

test('without a filter it is the all-time best rated, with no status limit', async () => {
  stubAniList([show]);
  const res = await anilistTopAnime(1);
  assert.deepEqual(sent.variables.sort, ['SCORE_DESC']);
  assert.equal(sent.variables.status, undefined);
  assert.equal(res.data[0].status, 'Finished Airing');
});
