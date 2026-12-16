-- When each background job (lib/jobs.js) last started and how it ended. A job
-- is claimed by moving started_at forward in one statement, so the in-process
-- timer and the external scheduler never run the same job twice at once, and
-- a job that ran recently isn't repeated after the server wakes from sleep.
CREATE TABLE job_runs (
  name TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,  -- ms since the epoch
  finished_at INTEGER,
  ok INTEGER,
  result TEXT                   -- JSON: the job's summary, or its error message
);
