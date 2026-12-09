// Check worker for QUEUE=sqs: takes document ids from the SQS queue and runs the OCR checks one at a time, away from
// the API. Start it with "npm run worker" (same .env as the API). Run more copies to check more documents at once.
import mongoose from 'mongoose';
import config from './config.js';
import { queue } from './lib/queue.js';
import { log } from './lib/log.js';
import { handleCheckJob } from './jobs.js';

if (!queue) {
  log.fatal('The worker needs QUEUE=sqs and SQS_QUEUE_URL. Without them the API runs the checks itself.');
  process.exit(1);
}
await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
log.info('Check worker waiting for documents');
for (;;) {
  try {
    await queue.receive(handleCheckJob);
  } catch (err) { // SQS unreachable: wait, then poll again
    log.error({ err }, 'Could not read the queue');
    await new Promise((r) => setTimeout(r, 5000));
  }
}
