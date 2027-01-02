/**
 * The reconciler's settings and the start-up line that reports them.
 *
 * {@link ReconcilerModule} builds the gateway, the subscription host and the
 * scheduler from {@link readReconcilerConfig} and {@link RECONCILER_SUBJECTS}, and
 * `main.ts` prints {@link describeReconcilerReady} once the scheduler is running,
 * so the ready line always states the wiring the process actually has.
 */
import { type BrokerKind } from '@signalman/broker';

/** The event subjects the reconciler builds its source-of-truth view from. */
export const RECONCILER_SUBJECTS: readonly string[] = ['inventory.*', 'supplier.*', 'ledger.*'];

/** Timing settings read from the environment. */
export interface ReconcilerConfig {
  /** How often a reconciliation pass runs (`RECONCILER_INTERVAL_MS`, default 30 s). */
  intervalMs: number;
  /**
   * How long a booking's events must be quiet before it is compared
   * (`RECONCILER_SETTLE_GRACE_MS`, default 5 s).
   */
  settleGraceMs: number;
}

/** Defaults used when a variable is unset or not a positive integer. */
export const DEFAULT_RECONCILER_CONFIG: ReconcilerConfig = {
  intervalMs: 30_000,
  settleGraceMs: 5_000,
};

/** Read a positive integer from the environment, falling back when unset or invalid. */
function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined) {
    return fallback;
  }
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Read the reconciler's timing settings from `env` (the process environment by default). */
export function readReconcilerConfig(env: NodeJS.ProcessEnv = process.env): ReconcilerConfig {
  return {
    intervalMs: envInt(env, 'RECONCILER_INTERVAL_MS', DEFAULT_RECONCILER_CONFIG.intervalMs),
    settleGraceMs: envInt(
      env,
      'RECONCILER_SETTLE_GRACE_MS',
      DEFAULT_RECONCILER_CONFIG.settleGraceMs,
    ),
  };
}

/** What the ready line reports. */
export interface ReconcilerReadyInfo {
  /** The broker transport the subscriptions were made on. */
  brokerKind: BrokerKind;
  /** The subjects subscribed to. */
  subjects: readonly string[];
  /** The timing settings in force. */
  config: ReconcilerConfig;
}

/**
 * The line `main.ts` logs once the reconciler is running.
 *
 * With the in-memory broker the process only sees events published inside it, so
 * a reconciler started on its own never finds anything. The line says so and
 * names the setting that fixes it, since nothing else in the output would.
 */
export function describeReconcilerReady(info: ReconcilerReadyInfo): string {
  const broker =
    info.brokerKind === 'memory'
      ? 'broker memory, so only events published in this process are seen; set BROKER=nats to reconcile the other services'
      : `broker ${info.brokerKind}`;
  return (
    `reconciler ready (${broker}; subscribed to ${info.subjects.join(', ')}; ` +
    `a pass every ${info.config.intervalMs} ms, settle grace ${info.config.settleGraceMs} ms; ` +
    'findings kept in memory)'
  );
}
