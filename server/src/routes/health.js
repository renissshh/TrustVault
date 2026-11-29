import mongoose from 'mongoose';

// GET /api/health - the host's health check (render.yaml healthCheckPath). 200 only when MongoDB answers a ping
// within 2 s, so a deploy that cannot reach the database is never marked live. Says nothing else about the server.
export const health = (conn = mongoose.connection) => async (req, res) => {
  let timer;
  try {
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 2000); });
    await Promise.race([conn.db.admin().ping(), timeout]);
    res.json({ ok: true, db: 'up' });
  } catch {
    res.status(503).json({ ok: false, db: 'down' });
  } finally {
    clearTimeout(timer);
  }
};
