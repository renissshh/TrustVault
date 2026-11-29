import pino from 'pino';

// One JSON line per event ({"level":50,"time":...,"msg":"...", ...fields}), so the host's log search can filter by
// level or field. LOG_LEVEL=debug shows more; unit tests (node --test) are silent. Never log tokens, codes or passwords.
export const log = pino({ level: process.env.LOG_LEVEL || (process.env.NODE_TEST_CONTEXT ? 'silent' : 'info') });
