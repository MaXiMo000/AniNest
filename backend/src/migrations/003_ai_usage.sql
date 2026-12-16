-- Vibe-search AI calls per UTC day (lib/vibeAi.js): one row per person (an
-- account, or an address when signed out) and a '*' row for everyone
-- together. Kept here rather than in memory so a restart doesn't hand out a
-- fresh allowance. Days older than a week are pruned (lib/jobs.js).
CREATE TABLE ai_usage (
  day TEXT NOT NULL,
  who TEXT NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (day, who)
);
