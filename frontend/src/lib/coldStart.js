// The API runs on a hosting plan that stops it after 15 quiet minutes, and the
// first request afterwards waits while it starts again (about a minute). So
// the first call of a visit goes through whenServerAwake: if it hasn't
// answered within SHOW_AFTER_MS, the page explains the wait and counts the
// seconds, and 5xx answers (the host's proxy while the server boots) are
// retried until GIVE_UP_AFTER_MS. Any other failure is passed straight on: a
// 4xx is a real answer, and a network error means the visitor is offline,
// where waiting would only delay the parts of the app that work offline.

const SHOW_AFTER_MS = 1500;
const RETRY_EVERY_MS = 3000;
const GIVE_UP_AFTER_MS = 120_000;
const SLOW_AFTER_S = 75;

export function coldStartHTML() {
  return `
    <section class="cold-start" role="status">
      <div class="cold-start-emoji" aria-hidden="true">😴</div>
      <h1 class="section-title">AniNest is waking up</h1>
      <p class="cold-start-note" aria-live="polite">The server naps when nobody is around. It takes about a minute to start, and this page opens by itself when it’s ready.</p>
      <div class="cold-start-bar" aria-hidden="true"><span></span></div>
      <p class="cold-start-elapsed" aria-hidden="true">0:00</p>
    </section>`;
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function whenServerAwake(root, attempt) {
  const started = Date.now();
  let ticker = null;
  const show = () => {
    if (ticker) return;
    root.innerHTML = coldStartHTML();
    const elapsed = root.querySelector('.cold-start-elapsed');
    const note = root.querySelector('.cold-start-note');
    let slowSaid = false;
    ticker = setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      elapsed.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      if (s >= SLOW_AFTER_S && !slowSaid) {
        slowSaid = true;
        note.textContent = 'This is taking longer than usual. Still trying…';
      }
    }, 1000);
  };
  const showLater = setTimeout(show, SHOW_AFTER_MS);
  try {
    for (;;) {
      try {
        // eslint-disable-next-line no-await-in-loop
        return await attempt();
      } catch (err) {
        if (!(err?.status >= 500) || Date.now() - started >= GIVE_UP_AFTER_MS) throw err;
        show();
        // eslint-disable-next-line no-await-in-loop
        await pause(RETRY_EVERY_MS);
      }
    }
  } finally {
    clearTimeout(showLater);
    clearInterval(ticker);
  }
}
