import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { runDueJobs } from '../lib/jobs.js';

// POST /api/jobs/run: runs the background jobs that are due (lib/jobs.js) and
// answers with what each did. It is for an external scheduler, so it takes a
// bearer token (JOBS_TOKEN) instead of a session and CSRF token, and is a 404
// when no token is configured.
const digest = (s) => createHash('sha256').update(s).digest();

export function jobsRouter(token = process.env.JOBS_TOKEN) {
  const router = Router();
  const expected = token ? digest(token) : null;
  router.post('/run', async (req, res, next) => {
    if (!expected) return res.status(404).json({ error: 'Not found.' });
    const auth = req.get('authorization') || '';
    if (!auth.startsWith('Bearer ') || !timingSafeEqual(digest(auth.slice(7)), expected)) {
      res.set('WWW-Authenticate', 'Bearer');
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    try {
      const jobs = await runDueJobs();
      res.set('Cache-Control', 'no-store').json({ jobs, failed: jobs.filter((j) => j.ok === false).length });
    } catch (err) {
      next(err);
    }
  });
  return router;
}
