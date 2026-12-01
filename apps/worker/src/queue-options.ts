import { QUEUES, type QueueName } from '@mps/queue';

export interface WorkerQueueOptions {
  name: QueueName;
  policy: 'stately';
  retryLimit: number;
  /** pg-boss defaults to 15 minutes, which is shorter than a real snapshot or pull. */
  expireInSeconds: number;
}

const stately = (name: QueueName, expireInSeconds: number): WorkerQueueOptions => ({
  name,
  policy: 'stately',
  retryLimit: 0,
  expireInSeconds,
});

// Up to AUTO_REGISTER_MAX_PER_RUN registrations, each with a 90 s pause and up to 20 min of
// polling — a worst case of ~14.3h at the env defaults. The job itself is given a wall-clock
// budget below this (see `budgetFromExpiry` in drms-registration-submit.ts), so in practice it
// always returns well before pg-boss would mark it expired; this stays generous as a backstop.
export const REGISTRATION_SUBMIT_EXPIRE_SECONDS = 6 * 3600;

export const QUEUE_OPTIONS: Record<QueueName, WorkerQueueOptions> = {
  [QUEUES.drmsSnapshot]: stately(QUEUES.drmsSnapshot, 7200),
  [QUEUES.vantagePull]: stately(QUEUES.vantagePull, 3600),
  [QUEUES.drmsPull]: stately(QUEUES.drmsPull, 3600),
  [QUEUES.linkRun]: stately(QUEUES.linkRun, 1800),
  [QUEUES.drmsAlarms]: stately(QUEUES.drmsAlarms, 1800),
  [QUEUES.vantageOrders]: stately(QUEUES.vantageOrders, 3600),
  [QUEUES.vantageMeters]: stately(QUEUES.vantageMeters, 3600),
  [QUEUES.vantageContracts]: stately(QUEUES.vantageContracts, 3600),
  [QUEUES.vantageWork]: stately(QUEUES.vantageWork, 3600),
  [QUEUES.vantageInvoices]: stately(QUEUES.vantageInvoices, 1800),
  [QUEUES.vantageEngineers]: stately(QUEUES.vantageEngineers, 3600),
  [QUEUES.vantageAlertNotes]: stately(QUEUES.vantageAlertNotes, 3600),
  [QUEUES.vantageSchedule]: stately(QUEUES.vantageSchedule, 1800),
  [QUEUES.postcodeLookup]: stately(QUEUES.postcodeLookup, 3600),
  [QUEUES.replenishEvaluate]: stately(QUEUES.replenishEvaluate, 1800),
  [QUEUES.drmsRegistrationScan]: stately(QUEUES.drmsRegistrationScan, 3600),
  [QUEUES.drmsRegistrationSubmit]: stately(QUEUES.drmsRegistrationSubmit, REGISTRATION_SUBMIT_EXPIRE_SECONDS),
};
