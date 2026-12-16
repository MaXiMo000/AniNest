// Points for a correct answer: fewer clues and a longer streak pay more.
export function roundPoints(cluesUsed, streak) {
  return Math.max(20, 100 - cluesUsed * 20) + Math.min(streak, 10) * 5;
}
