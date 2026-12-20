/**
 * The telemetry bootstrap: wires a service's resource and OTLP exporters into a
 * single Node SDK with a managed lifecycle.
 *
 * A service calls {@link startTelemetry} once, as early as possible in its
 * entry point (before other modules load, so instrumentations can patch them),
 * and the returned handle owns starting and flushing the SDK. Traces export to
 * the Collector's `/v1/traces` and metrics to `/v1/metrics`; see
 * {@link resolveOtlpConfig} for how those URLs are resolved.
 */
import { diag } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK, type NodeSDKConfiguration } from '@opentelemetry/sdk-node';
import { resolveOtlpConfig } from './config';
import { buildResource, type ResourceOptions } from './resource';

/** How often metrics are pushed to the Collector when not overridden. */
export const DEFAULT_METRIC_EXPORT_INTERVAL_MS = 15_000;

/**
 * How long the signal handler waits for the final flush when not overridden.
 * Kept under the 10 seconds `docker stop` allows before it sends SIGKILL.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

/** Configuration for a service's telemetry, extending its resource identity. */
export interface TelemetryOptions extends ResourceOptions {
  /**
   * Instrumentations to register (e.g. HTTP, gRPC, pg). Passed straight to the
   * Node SDK; defaults to none so a service opts in to what it needs.
   */
  instrumentations?: NodeSDKConfiguration['instrumentations'];
  /** Metric push interval in milliseconds; defaults to {@link DEFAULT_METRIC_EXPORT_INTERVAL_MS}. */
  metricExportIntervalMillis?: number;
  /**
   * The longest {@link startTelemetry}'s signal handler waits for the final
   * flush before it lets the process stop; defaults to
   * {@link DEFAULT_SHUTDOWN_TIMEOUT_MS}.
   */
  shutdownTimeoutMillis?: number;
}

/** A started (or startable) telemetry pipeline with a flush-on-shutdown hook. */
export interface Telemetry {
  /** The underlying Node SDK, exposed for advanced wiring. */
  readonly sdk: NodeSDK;
  /** Start the SDK. Idempotent — a second call is a no-op. */
  start(): void;
  /**
   * Flush and shut the SDK down, so buffered spans and metrics are exported
   * before the process exits. Idempotent, and a no-op if never started.
   */
  shutdown(): Promise<void>;
}

/**
 * Build a telemetry pipeline for a service without starting it. Useful in tests
 * and when the caller wants to control start timing; most services should reach
 * for {@link startTelemetry} instead.
 *
 * @param options - the service's resource identity and exporter tuning.
 */
export function createTelemetry(options: TelemetryOptions): Telemetry {
  const otlp = resolveOtlpConfig();

  const sdk = new NodeSDK({
    resource: buildResource(options),
    traceExporter: new OTLPTraceExporter({ url: otlp.tracesUrl, headers: otlp.headers }),
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: otlp.metricsUrl, headers: otlp.headers }),
        exportIntervalMillis:
          options.metricExportIntervalMillis ?? DEFAULT_METRIC_EXPORT_INTERVAL_MS,
      }),
    ],
    instrumentations: options.instrumentations ?? [],
  });

  let started = false;
  let stopped = false;

  return {
    sdk,
    start(): void {
      if (started) {
        return;
      }
      sdk.start();
      started = true;
    },
    async shutdown(): Promise<void> {
      if (!started || stopped) {
        return;
      }
      stopped = true;
      await sdk.shutdown();
    },
  };
}

/** The signals {@link registerGracefulShutdown} handles. */
const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/** The parts of `process` the signal handler uses, so tests can pass a fake. */
export interface SignalTarget {
  readonly pid: number;
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  removeListener(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  listenerCount(signal: NodeJS.Signals): number;
  kill(pid: number, signal: NodeJS.Signals): unknown;
}

/** Options for {@link registerGracefulShutdown}. */
export interface GracefulShutdownOptions {
  /** The process to listen on; defaults to the real `process`. */
  target?: SignalTarget;
  /** The longest wait for the flush; defaults to {@link DEFAULT_SHUTDOWN_TIMEOUT_MS}. */
  timeoutMillis?: number;
}

/**
 * Register handlers that flush telemetry when the process is asked to stop, so
 * the last spans and metrics are not lost on `SIGTERM`/`SIGINT`, and then let
 * the process stop.
 *
 * Listening for a signal replaces Node's default action for it (exit), so a
 * handler that only flushed would leave any service with an open server running
 * after `SIGTERM`. Once the flush has finished (or `timeoutMillis` has passed),
 * the handler removes itself and, if nothing else is still listening for the
 * signal, sends the signal again so the default action ends the process. When
 * another handler is listening (Nest's `enableShutdownHooks` does this), that
 * handler stays in charge: Nest closes the application and re-sends the signal
 * itself. If Nest re-sends it while the flush is still running, this handler
 * catches it and ends the process when the flush is done, so the flush is not
 * cut short.
 *
 * Errors are reported through the OTel diagnostic channel rather than thrown.
 *
 * @param telemetry - the pipeline to flush.
 * @param options - the process to listen on and the flush time limit.
 */
export function registerGracefulShutdown(
  telemetry: Telemetry,
  options: GracefulShutdownOptions = {},
): void {
  const target = options.target ?? process;
  const timeoutMillis = options.timeoutMillis ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  let flushing: Promise<void> | undefined;

  const flushWithin = async (): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        diag.warn(`telemetry flush did not finish within ${timeoutMillis} ms; stopping anyway`);
        resolve();
      }, timeoutMillis);
      timer.unref?.();
    });
    const flushed = telemetry.shutdown().catch((error: unknown) => {
      diag.error('failed to shut telemetry down cleanly', error);
    });
    await Promise.race([flushed, timedOut]);
    clearTimeout(timer);
  };

  const onSignal = (signal: NodeJS.Signals): void => {
    if (flushing) {
      return;
    }
    flushing = flushWithin().then(() => {
      for (const s of SHUTDOWN_SIGNALS) {
        target.removeListener(s, onSignal);
      }
      if (target.listenerCount(signal) === 0) {
        target.kill(target.pid, signal);
      }
    });
  };

  for (const signal of SHUTDOWN_SIGNALS) {
    target.on(signal, onSignal);
  }
}

/**
 * Create, start, and register graceful shutdown for a service's telemetry in
 * one call. This is the entry point a service's `main` should use, before any
 * application module is imported.
 *
 * @param options - the service's resource identity and exporter tuning.
 * @returns the started telemetry handle.
 */
export function startTelemetry(options: TelemetryOptions): Telemetry {
  const telemetry = createTelemetry(options);
  telemetry.start();
  registerGracefulShutdown(telemetry, { timeoutMillis: options.shutdownTimeoutMillis });
  return telemetry;
}
