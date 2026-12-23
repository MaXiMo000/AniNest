import { describe, it, expect } from 'vitest';
import { route, startRouter, navigate } from '../src/lib/router.js';

// Its own file: startRouter wires window listeners once per module.
const drawn = [];
route('/open', ({ root }) => { drawn.push('open'); root.textContent = 'open'; });
route('/held', ({ root }) => { drawn.push('held'); root.textContent = 'held'; });
const tick = () => new Promise((r) => { setTimeout(r, 0); });

describe('router waitFor', () => {
  it('draws open pages at once, holds the rest until ready, and never draws a held page over a newer one', async () => {
    let release;
    const ready = new Promise((r) => { release = r; });
    window.history.replaceState({}, '', '/held');
    const outlet = document.createElement('main');
    document.body.replaceChildren(outlet);
    startRouter(outlet, {
      waitFor: (path, root) => {
        if (path === '/open') return null;
        root.textContent = 'waiting';
        return ready;
      },
    });
    await tick();
    expect(outlet.textContent).toBe('waiting');

    navigate('/open'); // the visitor moves on before the server answers
    await tick();
    expect(outlet.textContent).toBe('open');
    release();
    await tick();
    expect(drawn).toEqual(['open']);
    expect(outlet.textContent).toBe('open');

    navigate('/held');
    await tick();
    expect(outlet.textContent).toBe('held');
  });
});
