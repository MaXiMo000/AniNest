import { describe, it, expect } from 'vitest';
import { roundPoints } from '../src/lib/guessMechanic.js';

describe('guessMechanic', () => {
  // Clues, choices, typed answers and difficulty are dealt and judged on the
  // server now (backend/src/lib/roundGames.js, tested in backend/test/api.test.js).

  it('round points fall with clues and rise with the streak', () => {
    expect(roundPoints(0, 0)).toBe(100);
    expect(roundPoints(2, 0)).toBe(60);
    expect(roundPoints(9, 0)).toBe(20);
    expect(roundPoints(0, 30)).toBe(150);
  });
});
