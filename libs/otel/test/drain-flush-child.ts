/**
 * Child process for `drain-flush.spec.ts`: starts telemetry the way every
 * service's `main` does, then registers a stand-in for Nest's shutdown hook
 * (`app.enableShutdownHooks()`). Like Nest, the hook removes itself on SIGTERM,
 * takes a while to close the application, then sends the signal again. A span
 * standing in for a request in flight ends part way through that close, as the
 * gateway's root `POST /bookings` span does while the gateway drains.
 *
 * It prints `ready` once its server is listening. The test sends SIGTERM and
 * expects the `drain.in-flight` span to reach the collector.
 */
import { createServer } from 'net';
import { trace } from '@opentelemetry/api';
import { startTelemetry } from '../src/telemetry';

startTelemetry({ serviceName: 'drain-flush-probe', shutdownTimeoutMillis: 3_000 });

const DRAIN_MS = Number(process.env.DRAIN_MS ?? '300');
const inFlight = trace.getTracer('drain-flush-probe').startSpan('drain.in-flight');

const server = createServer();

const nestLikeHook = (signal: NodeJS.Signals): void => {
  process.removeListener('SIGTERM', nestLikeHook);
  setTimeout(() => {
    inFlight.end();
    server.close();
    process.kill(process.pid, signal);
  }, DRAIN_MS);
};
process.on('SIGTERM', nestLikeHook);

server.listen(0, '127.0.0.1', () => {
  process.stdout.write('ready\n');
});
