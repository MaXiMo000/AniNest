// The API runs on a hosting plan that stops it after 15 quiet minutes, and the
// first request afterwards waits while it starts again (up to about a minute).
// Pages that can draw without it (home, from its saved copy) don't wait; the
// rest show a wait screen until the first answer. ServerStatus tracks that
// first call: 'checking', then 'waking' once it is slower than SHOW_AFTER_MS
// or the host's proxy answers 5xx, then 'up', or 'unreachable' when the
// visitor is offline or the server hasn't answered within GIVE_UP_AFTER_MS.

const SHOW_AFTER_MS = 1500;
const RETRY_EVERY_MS = 3000;
const GIVE_UP_AFTER_MS = 120_000;
const SLOW_AFTER_S = 75;

let status = { state: 'checking', since: Date.now() };
const listeners = new Set();
function setStatus(state) {
  if (status.state === state) return;
  status = { ...status, state };
  listeners.forEach((fn) => fn(status));
}

export const ServerStatus = {
  get: () => status,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Runs the first call of a visit, retrying 5xx answers while the server boots.
// A 4xx is a real answer and a network error means offline: both pass on at once.
export async function waitForServer(attempt) {
  const slow = setTimeout(() => setStatus('waking'), SHOW_AFTER_MS);
  try {
    for (;;) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const out = await attempt();
        setStatus('up');
        return out;
      } catch (err) {
        if (err?.status >= 500 && Date.now() - status.since < GIVE_UP_AFTER_MS) {
          setStatus('waking');
          // eslint-disable-next-line no-await-in-loop
          await pause(RETRY_EVERY_MS);
          continue;
        }
        setStatus(err?.status && err.status < 500 ? 'up' : 'unreachable');
        throw err;
      }
    }
  } finally {
    clearTimeout(slow);
  }
}

export const elapsedLabel = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function coldStartHTML() {
  return `
    <section class="cold-start" role="status">
      <div class="cold-start-emoji" aria-hidden="true">😴</div>
      <h1 class="section-title">AniNest is waking up</h1>
      <p class="cold-start-note" aria-live="polite">The server naps when nobody is around. It takes up to a minute to start, and this page opens by itself when it’s ready.</p>
      <div class="cold-start-bar" aria-hidden="true"><span></span></div>
      <p class="cold-start-elapsed" aria-hidden="true">${elapsedLabel(Date.now() - status.since)}</p>
    </section>`;
}

// Fills `root` while a page waits for the server: `placeholder` at first,
// the wake-up card with a running clock once the server is known to be
// waking. Returns a function that stops it.
export function showServerWait(root, placeholder) {
  let ticker = null;
  let slowSaid = false;
  const draw = () => {
    if (status.state !== 'waking' || ticker) return;
    root.innerHTML = coldStartHTML();
    ticker = setInterval(() => {
      const ms = Date.now() - status.since;
      root.querySelector('.cold-start-elapsed').textContent = elapsedLabel(ms);
      if (ms >= SLOW_AFTER_S * 1000 && !slowSaid) {
        slowSaid = true;
        root.querySelector('.cold-start-note').textContent = 'This is taking longer than usual. Still trying…';
      }
    }, 1000);
  };
  root.innerHTML = placeholder;
  draw();
  const off = ServerStatus.subscribe(draw);
  return () => { off(); clearInterval(ticker); };
}

// Test hook: a fresh visit.
export function resetServerStatus() {
  status = { state: 'checking', since: Date.now() };
}
