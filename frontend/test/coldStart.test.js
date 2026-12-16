import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { whenServerAwake } from '../src/lib/coldStart.js';

const failure = (status) => Object.assign(new Error('nope'), status ? { status } : {});
const later = (ms, value) => new Promise((resolve) => { setTimeout(() => resolve(value), ms); });

describe('whenServerAwake', () => {
  let root;
  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement('div');
    root.innerHTML = 'loading';
  });
  afterEach(() => vi.useRealTimers());

  it('a server that answers quickly never shows the wake-up screen', async () => {
    const p = whenServerAwake(root, () => later(300, 'me'));
    await vi.advanceTimersByTimeAsync(300);
    expect(await p).toBe('me');
    await vi.advanceTimersByTimeAsync(5000);
    expect(root.innerHTML).toBe('loading');
  });

  it('a slow first answer shows the screen with a running count, then resolves', async () => {
    const p = whenServerAwake(root, () => later(40_000, 'me'));
    await vi.advanceTimersByTimeAsync(1500);
    expect(root.querySelector('.cold-start h1').textContent).toBe('AniNest is waking up');
    expect(root.querySelector('[role="status"]')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(root.querySelector('.cold-start-elapsed').textContent).toBe('11 s');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await p).toBe('me');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('5xx answers while the server boots are retried until one succeeds', async () => {
    const attempt = vi.fn()
      .mockRejectedValueOnce(failure(502))
      .mockRejectedValueOnce(failure(503))
      .mockResolvedValueOnce('me');
    const p = whenServerAwake(root, attempt);
    await vi.advanceTimersByTimeAsync(6000);
    expect(await p).toBe('me');
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(root.querySelector('.cold-start')).not.toBeNull();
  });

  it('says so when waking takes longer than usual', async () => {
    const p = whenServerAwake(root, () => later(90_000, 'me'));
    await vi.advanceTimersByTimeAsync(80_000);
    expect(root.querySelector('.cold-start-note').textContent).toMatch(/longer than usual/);
    await vi.advanceTimersByTimeAsync(10_000);
    await p;
  });

  it('a real answer (4xx) or a network error (offline) is passed on at once', async () => {
    await expect(whenServerAwake(root, () => Promise.reject(failure(401)))).rejects.toMatchObject({ status: 401 });
    await expect(whenServerAwake(root, () => Promise.reject(failure()))).rejects.toThrow('nope');
    expect(root.innerHTML).toBe('loading');
  });

  it('gives up after two minutes of 5xx answers', async () => {
    const attempt = vi.fn(() => Promise.reject(failure(503)));
    const p = whenServerAwake(root, attempt);
    const settled = expect(p).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(121_000);
    await settled;
    expect(attempt.mock.calls.length).toBeGreaterThan(30);
    expect(vi.getTimerCount()).toBe(0);
  });
});
