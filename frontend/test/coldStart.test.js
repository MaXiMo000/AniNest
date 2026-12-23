import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { waitForServer, showServerWait, ServerStatus, resetServerStatus } from '../src/lib/coldStart.js';

const failure = (status) => Object.assign(new Error('nope'), status ? { status } : {});
const later = (ms, value) => new Promise((resolve) => { setTimeout(() => resolve(value), ms); });

describe('waitForServer and the server status', () => {
  let seen;
  let off;
  beforeEach(() => {
    vi.useFakeTimers();
    resetServerStatus();
    seen = [];
    off = ServerStatus.subscribe(({ state }) => seen.push(state));
  });
  afterEach(() => { off(); vi.useRealTimers(); });

  it('a quick answer goes straight to up', async () => {
    const p = waitForServer(() => later(300, 'me'));
    await vi.advanceTimersByTimeAsync(300);
    expect(await p).toBe('me');
    expect(seen).toEqual(['up']);
  });

  it('a slow answer is waking first, then up', async () => {
    const p = waitForServer(() => later(20_000, 'me'));
    await vi.advanceTimersByTimeAsync(1500);
    expect(ServerStatus.get().state).toBe('waking');
    await vi.advanceTimersByTimeAsync(18_500);
    expect(await p).toBe('me');
    expect(seen).toEqual(['waking', 'up']);
  });

  it('5xx answers while the server boots are retried until one succeeds', async () => {
    const attempt = vi.fn().mockRejectedValueOnce(failure(502)).mockRejectedValueOnce(failure(503)).mockResolvedValueOnce('me');
    const p = waitForServer(attempt);
    await vi.advanceTimersByTimeAsync(6000);
    expect(await p).toBe('me');
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('a real answer (4xx) means up; a network error means unreachable', async () => {
    await expect(waitForServer(() => Promise.reject(failure(401)))).rejects.toMatchObject({ status: 401 });
    expect(ServerStatus.get().state).toBe('up');
    resetServerStatus();
    await expect(waitForServer(() => Promise.reject(failure()))).rejects.toThrow('nope');
    expect(ServerStatus.get().state).toBe('unreachable');
  });

  it('gives up after two minutes of 5xx answers', async () => {
    const p = waitForServer(() => Promise.reject(failure(503)));
    const settled = expect(p).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(121_000);
    await settled;
    expect(ServerStatus.get().state).toBe('unreachable');
  });
});

describe('showServerWait', () => {
  beforeEach(() => { vi.useFakeTimers(); resetServerStatus(); });
  afterEach(() => vi.useRealTimers());

  it('shows the placeholder, then the wake-up card with a clock once the server is waking', async () => {
    const root = document.createElement('div');
    const stop = showServerWait(root, '<p>loading</p>');
    expect(root.innerHTML).toBe('<p>loading</p>');
    const p = waitForServer(() => later(40_000, 'me'));
    await vi.advanceTimersByTimeAsync(1500);
    expect(root.querySelector('.cold-start h1').textContent).toBe('AniNest is waking up');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(root.querySelector('.cold-start-elapsed').textContent).toBe('0:11');
    await vi.advanceTimersByTimeAsync(70_000);
    expect(root.querySelector('.cold-start-note').textContent).toMatch(/longer than usual/);
    await p;
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
