// Document checks (OCR) run inside the API process by default. With QUEUE=sqs the API only puts the document id on an
// AWS SQS queue, and a separate worker process ("npm run worker", src/worker.js) runs the checks, so heavy OCR never
// slows down other requests and more workers can be added under load. The worker reads the encrypted file from shared
// storage, so QUEUE=sqs needs FILE_STORE=db or s3 (config.js checks this at start-up).
import config from '../config.js';
import { log } from './log.js';

export function sqsQueue(client, sdk, QueueUrl) {
  return {
    send: (job) => client.send(new sdk.SendMessageCommand({ QueueUrl, MessageBody: JSON.stringify(job) })),
    // One long poll (up to 20 s). A message is deleted only after it was handled; a failed one stays on the queue and
    // comes back after the visibility timeout. Give the queue a dead-letter queue so a message that always fails stops.
    async receive(handle) {
      const { Messages = [] } = await client.send(new sdk.ReceiveMessageCommand({ QueueUrl, MaxNumberOfMessages: 1, WaitTimeSeconds: 20 }));
      for (const m of Messages) {
        try {
          await handle(JSON.parse(m.Body));
          await client.send(new sdk.DeleteMessageCommand({ QueueUrl, ReceiptHandle: m.ReceiptHandle }));
        } catch (err) {
          log.error({ err, messageId: m.MessageId }, 'Check job failed; SQS will deliver it again');
        }
      }
      return Messages.length;
    },
  };
}

let queue = null;
if (config.queue === 'sqs') {
  const sdk = await import('@aws-sdk/client-sqs');
  queue = sqsQueue(new sdk.SQSClient({}), sdk, config.sqsQueueUrl);
}
export { queue };
