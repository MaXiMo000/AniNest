import { track } from './tidewatch-metrics.js';
import { logger } from './logger.js';

// The one way out to a third-party API. Every call gets:
//  - a hard timeout. Node's fetch otherwise waits up to 300 s for a hanging
//    server, which held up the fallback to the next source for minutes.
//  - a circuit breaker per host. After FAILURES_TO_OPEN failures in a row
//    (network error, timeout, 5xx or 429) calls to that host fail at once
//    for COOLDOWN_MS, then a single trial call decides whether it closes.
//  - optional pacing per host (minGapMs) for APIs with a shared rate limit.
// A failure is an error with a 5xx status, which the callers' fallbacks
// (a second provider, the stored copy, a stale cache entry) already handle.

const DEFAULT_TIMEOUT_MS = 8000;
const FAILURES_TO_OPEN = 5;
const COOLDOWN_MS = 30_000;

const hosts = new Map();

function stateOf(host) {
  let s = hosts.get(host);
  if (!s) {
    s = { failures: 0, openUntil: 0, probing: false, queue: Promise.resolve(), lastStart: 0 };
    hosts.set(host, s);
  }
  return s;
}

const unavailable = (host) => Object.assign(new Error(`${host} is unavailable (circuit open)`), { status: 503, circuitOpen: true });
const isOpen = (s) => s.failures >= FAILURES_TO_OPEN && (Date.now() < s.openUntil || s.probing);

// Throws while the circuit is open. Returns true when this call is the
// single trial call allowed once the cooldown is over.
function admit(s, host) {
  if (s.failures < FAILURES_TO_OPEN) return false;
  if (isOpen(s)) throw unavailable(host);
  s.probing = true;
  return true;
}

function settle(s, host, ok, probe) {
  if (probe) s.probing = false;
  if (ok) {
    if (s.failures >= FAILURES_TO_OPEN) logger.info({ host }, 'upstream circuit closed');
    s.failures = 0;
    return;
  }
  s.failures += 1;
  if (s.failures >= FAILURES_TO_OPEN) {
    if (probe || s.failures === FAILURES_TO_OPEN) logger.warn({ host, cooldownMs: COOLDOWN_MS }, 'upstream circuit opened');
    s.openUntil = Date.now() + COOLDOWN_MS;
  }
}

// Spaces call starts at least `gapMs` apart for this host. Once the circuit
// opens, calls still waiting stop waiting (and then fail at once).
function paced(s, gapMs) {
  const turn = s.queue.then(() => (isOpen(s) ? undefined : new Promise((resolve) => {
    setTimeout(() => { s.lastStart = Date.now(); resolve(); }, Math.max(0, s.lastStart + gapMs - Date.now()));
  })));
  s.queue = turn;
  return turn;
}

// fetch() plus the protections above. `dep` names the Tidewatch dependency
// the call is timed under, if any.
export async function upstreamFetch(url, { timeoutMs = DEFAULT_TIMEOUT_MS, minGapMs = 0, dep, signal, ...init } = {}) {
  const { host } = new URL(url);
  const s = stateOf(host);
  if (minGapMs) {
    if (isOpen(s)) throw unavailable(host); // no point queueing for a call that can't go out
    await paced(s, minGapMs);
  }
  const probe = admit(s, host);
  const timeout = AbortSignal.timeout(timeoutMs);
  const run = () => fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  let res;
  try {
    res = await (dep ? track(dep, 'service', run) : run());
  } catch (err) {
    settle(s, host, false, probe);
    if (err?.name === 'TimeoutError') throw Object.assign(new Error(`${host} did not answer within ${timeoutMs} ms`), { status: 504 });
    throw err;
  }
  settle(s, host, res.status < 500 && res.status !== 429, probe);
  return res;
}

// A definitive answer ("not found", "forbidden", a deliberate safety 404) is
// not an outage, and an old copy must not paper over it. Network errors,
// timeouts, 5xx, an open circuit and rate limits (429, 408) are outages.
export function isOutage(err) {
  return !(err?.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429);
}

// Test hook: forget every host's failures and queue.
export function resetUpstreams() {
  hosts.clear();
}
