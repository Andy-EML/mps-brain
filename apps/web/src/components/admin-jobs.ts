import { QUEUES, type QueueName } from '@mps/queue';
import type { Tone } from './toner';
import { formatDate, formatNumber } from '../lib/format';

/**
 * Pure display helpers for `/admin/jobs`. No JSX and nothing React, so the banding rules can be
 * unit-tested — which matters most for the token warning, whose real value (a QA token expiring in
 * 2100) never exercises the interesting branch.
 */

/** The plan's window: warn when the DRMS token expires within a fortnight. */
export const TOKEN_WARNING_DAYS = 14;

export interface TokenExpiryState {
  /** `null` when the worker has never recorded one, or the stored value is not a date. */
  at: Date | null;
  tone: Tone;
  label: string;
  /** Whole days from now until expiry, rounded up. Negative once it has passed. */
  expiresInDays: number | null;
  expired: boolean;
  /** True when the admin should act: expired, or inside the warning window. */
  warn: boolean;
}

/**
 * Bands `app_state.drms_token_expiry` for display. The value is a date only — the token itself is
 * never read by the web app and must never reach a page, a log or a URL.
 */
export function tokenExpiry(value: Date | string | null | undefined, now: Date = new Date()): TokenExpiryState {
  const at = value == null ? null : value instanceof Date ? value : new Date(value);
  if (at == null || Number.isNaN(at.getTime())) {
    return {
      at: null,
      tone: 'muted',
      label: 'Unknown — the worker records it when it starts.',
      expiresInDays: null,
      expired: false,
      warn: false,
    };
  }

  const ms = at.getTime() - now.getTime();
  const expiresInDays = Math.ceil(ms / 86_400_000);

  if (ms <= 0) {
    return {
      at,
      tone: 'critical',
      label: `Expired on ${formatDate(at)} — DRMS calls will be failing.`,
      expiresInDays,
      expired: true,
      warn: true,
    };
  }

  if (expiresInDays <= TOKEN_WARNING_DAYS) {
    return {
      at,
      tone: 'warn',
      label: `Expires in ${expiresInDays} ${expiresInDays === 1 ? 'day' : 'days'}, on ${formatDate(at)} — ask Konica Minolta for a new one.`,
      expiresInDays,
      expired: false,
      warn: true,
    };
  }

  return {
    at,
    tone: 'ok',
    label: `Valid until ${formatDate(at)}.`,
    expiresInDays,
    expired: false,
    warn: false,
  };
}

/** `480ms`, `1.5s`, `11s`, `1m 12s`. `null` while the run is still going. */
export function formatDuration(ms: number | null): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds - minutes * 60)}s`;
}

/** The four statuses `sync_runs.status` can hold, plus a safe default for anything new. */
export function runTone(status: string): Tone {
  switch (status) {
    case 'success':
      return 'ok';
    case 'partial':
      return 'warn';
    case 'failed':
      return 'critical';
    default:
      return 'muted';
  }
}

/** `issuesOpened` → `Issues opened`. The worker writes camelCase keys and never labels them. */
function humanise(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
}

export interface StatLine {
  label: string;
  value: string;
}

/** Renders a run's `stats` jsonb as label/value pairs, in the order the worker wrote them. */
export function statLines(stats: unknown): StatLine[] {
  if (stats == null || typeof stats !== 'object' || Array.isArray(stats)) return [];
  return Object.entries(stats as Record<string, unknown>).map(([key, value]) => ({
    label: humanise(key),
    value: typeof value === 'number' ? formatNumber(value) : String(value),
  }));
}

export interface JobCard {
  queue: QueueName;
  title: string;
  /** What the job does, so "Run now" is never a mystery button. */
  description: string;
  /**
   * Fallback schedule text, used only when the worker has registered no cron for this queue —
   * `link-run` is queued by the pulls rather than by a clock. Every other card's line is read back
   * from pg-boss, so it cannot drift away from what the worker actually does.
   */
  schedule: string;
  /** Appended after the derived schedule, for anything a cron expression cannot say. */
  scheduleNote?: string;
  /** True when the job calls DRMS or Vantage — those runs ask for confirmation first. */
  external: boolean;
  /** The API an external job calls, when its queue name does not say (default: from the prefix). */
  api?: 'Vantage' | 'DRMS' | 'postcodes.io';
  /** A page where the job's results are worked on. */
  link?: { href: string; label: string };
}

/** Which live API "Run now" warns about for an external job. */
export function apiName(card: JobCard): 'Vantage' | 'DRMS' | 'postcodes.io' {
  return card.api ?? (card.queue.startsWith('vantage') ? 'Vantage' : 'DRMS');
}

/**
 * The queues, in the order a person would think about them: the two pulls that bring data
 * in, the linker that joins them up, the two DRMS collections and the sales-order pull, the
 * replenishment evaluation those three feed, then the DRMS registration scan and sender.
 */
export const JOB_CARDS: readonly JobCard[] = [
  {
    queue: QUEUES.vantagePull,
    title: 'Vantage pull',
    description: 'Fetches customers and equipment from Vantage Online, then queues a link run.',
    schedule: 'Daily at 02:00',
    scheduleNote: '(full sync on Sundays)',
    external: true,
  },
  {
    queue: QUEUES.drmsPull,
    title: 'DRMS pull',
    description:
      'Refreshes the DRMS device list and re-evaluates no-meter-reading alerts, then queues a link run.',
    schedule: 'Hourly, at 15 past',
    external: true,
  },
  {
    queue: QUEUES.linkRun,
    title: 'Link run',
    description: 'Re-matches DRMS devices to Vantage equipment and opens or resolves link issues. Postgres only.',
    schedule: 'After each pull',
    external: false,
  },
  {
    queue: QUEUES.drmsSnapshot,
    title: 'DRMS counter snapshot',
    description: 'Collects the latest meter and toner counters for every device. The slowest job by far.',
    schedule: 'Daily at 06:00 (worker default; SNAPSHOT_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.drmsAlarms,
    title: 'DRMS alarms',
    description: 'Pulls consumable and service alarms raised since the last run.',
    schedule: 'Every 30 minutes',
    external: true,
  },
  {
    queue: QUEUES.vantageOrders,
    title: 'Vantage sales orders',
    description:
      'Fetches sales orders and their lines from Vantage, so the device page can show what consumables have already gone out, then moves approved toner orders on when their sales order has appeared. Read-only — it never raises an order.',
    // Only shown if the worker has never registered this schedule (see scheduleLabel); this text
    // is the compiled-in ORDERS_CRON default (env.ts), not a promise of what a live deploy runs.
    schedule: 'Hourly, at 20 past (worker default; ORDERS_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.vantageMeters,
    title: 'Vantage meter readings',
    description:
      'Fetches the last 12 months of meter readings from Vantage (first run backfills, later runs take what changed). They fill gaps in the DRMS counter history that the toner-yield figures use. Read-only.',
    schedule: 'Daily at 02:45 (worker default; METERS_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.vantageContracts,
    title: 'Vantage contracts',
    description:
      'Fetches which contracts each machine is on and whether they are active, so the PM due list only counts machines under an active contract. Replaces the previous copy every run. Read-only.',
    schedule: 'Daily at 02:55 (worker default; CONTRACTS_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.vantageWork,
    title: 'Vantage work visits',
    description:
      'Fetches the last 3 years of work visits from Vantage (first run backfills, later runs take what changed), so the PM due list can see when each machine was last serviced or booked. Read-only.',
    schedule: 'Daily at 03:05 (worker default; WORK_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.vantageInvoices,
    title: 'Vantage invoice lines',
    description:
      'Fetches invoice lines from Vantage a month at a time for machine profitability: the last 3 months once a day, then older months back to the earliest active contract (up to 6 years), newest first. A month is replaced whole, so deleted lines disappear. Skipped between 02:00 and 03:59. Read-only.',
    schedule: 'Hourly, at 10 past (worker default; INVOICES_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.vantageEngineers,
    title: 'Vantage engineers',
    description:
      'Fetches the engineers (name and whether they are active) from Vantage, so the PM planner can show the booked calls of each engineer. Replaces the previous copy every run. Read-only.',
    schedule: 'Daily at 03:15 (worker default; ENGINEERS_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.vantageAlertNotes,
    title: 'Vantage alert notes and contacts',
    description:
      'Copies every site contact (name, role, phone, mobile, email, primary) from Vantage, marking anyone no longer there as gone. Then searches Vantage notes for a list of words ("call", "ahead", "access"…) and keeps the alert notes (the popups) on customers and machines. The customer page, device page and PM views show both. A note not found for 7 days is hidden. Read-only.',
    schedule: 'Daily at 03:25 (worker default; ALERT_NOTES_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.vantageSchedule,
    title: 'Vantage schedule',
    description:
      'Fetches the field calls booked for today and tomorrow from Vantage, so the PM planner can suggest nearby PMs for each engineer. Replaces the previous copy every run. Read-only.',
    schedule: 'Every 30 minutes, 06:00 to 19:30 (worker default; SCHEDULE_CRON overrides it)',
    external: true,
  },
  {
    queue: QUEUES.postcodeLookup,
    title: 'Postcode areas',
    description:
      'Looks up the county and centre point of each customer postcode district on postcodes.io (public, read-only; only the district, such as GU14, is sent, never a customer name), so the PM planner can group machines by area. Asks about each district once.',
    schedule: 'Daily at 03:40 (worker default; POSTCODE_CRON overrides it)',
    external: true,
    api: 'postcodes.io',
  },
  {
    queue: QUEUES.replenishEvaluate,
    title: 'Replenishment check',
    description: 'Turns low toner and DRMS consumable alarms into order proposals for review. Postgres only — it never orders anything.',
    schedule: 'After each snapshot, alarm pull and sales-order pull',
    external: false,
  },
  {
    queue: QUEUES.drmsRegistrationScan,
    title: 'DRMS registration scan',
    description:
      'Checks machines newly connected to CSRC (Discovered in DRMS) against the registration rules, looking each one up in Vantage, and puts eligible ones in the approval queue. Registers nothing.',
    schedule: 'Daily at 03:30',
    external: true,
    api: 'Vantage',
    link: { href: '/registrations', label: 'Open DRMS registrations' },
  },
  {
    queue: QUEUES.drmsRegistrationSubmit,
    title: 'DRMS registration sender',
    description:
      'Registers approved machines in DRMS, one at a time with a pause between them, and records each result. Sends only what a person has approved.',
    schedule: 'Every 10 minutes, and straight after an approval',
    external: true,
    link: { href: '/registrations', label: 'Open DRMS registrations' },
  },
];

/**
 * What "Run all" queues: every job that fetches or collects. Two are left out because the worker
 * already queues them behind these — `link-run` after each pull, `replenish-evaluate` after the
 * snapshot, alarm and sales-order pulls — so queueing them now would only run them on stale data
 * first. The registration sender is left out because it writes to DRMS; it keeps its own button.
 */
export const RUN_ALL_QUEUES: readonly QueueName[] = [
  QUEUES.vantagePull,
  QUEUES.drmsPull,
  QUEUES.drmsSnapshot,
  QUEUES.drmsAlarms,
  QUEUES.vantageOrders,
  QUEUES.vantageMeters,
  QUEUES.vantageContracts,
  QUEUES.vantageWork,
  QUEUES.vantageInvoices,
  QUEUES.vantageEngineers,
  QUEUES.vantageAlertNotes,
  QUEUES.vantageSchedule,
  QUEUES.postcodeLookup,
  QUEUES.drmsRegistrationScan,
];

/**
 * Turns a cron expression into the sentence the Jobs page prints under a card.
 *
 * The page used to carry these as hardcoded strings, which quietly went stale: the snapshot moved
 * to 13:30 when the user pointed out that CSRC collects across Europe in the morning, the DRMS pull
 * became hourly, and alarms went to every half hour — and the page still advertised 06:00, 02:15
 * and "Hourly" long afterwards. A page that lies about when a job runs is worse than one that says
 * nothing, so the schedule is now read back from what the worker actually registered.
 *
 * Only the shapes this project uses are spelled out. Anything else falls back to the raw
 * expression, which is honest and still tells an admin where to look.
 */
export function cronLabel(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  if (dom !== '*' || mon !== '*' || dow !== '*') return cron;

  const everyN = /^\*\/(\d+)$/.exec(min);
  if (everyN && hour === '*') {
    const n = Number(everyN[1]);
    return n === 60 ? 'Hourly' : `Every ${n} minutes`;
  }

  const minute = Number(min);
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return cron;

  if (hour === '*') return minute === 0 ? 'Hourly, on the hour' : `Hourly, at ${String(minute).padStart(2, '0')} past`;

  const h = Number(hour);
  if (!Number.isInteger(h) || h < 0 || h > 23) return cron;
  return `Daily at ${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/**
 * The schedule line for one card: what the worker registered, or the card's own text when the job
 * has no cron of its own (`link-run` is queued by the pulls, never by a clock).
 */
export function scheduleLabel(card: JobCard, crons: ReadonlyMap<string, string>): string {
  const cron = crons.get(card.queue);
  return cron ? cronLabel(cron) + (card.scheduleNote ? ` ${card.scheduleNote}` : '') : card.schedule;
}
