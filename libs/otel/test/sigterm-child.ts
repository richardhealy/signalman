/**
 * Child process for `sigterm-exit.spec.ts`: starts telemetry the way every
 * service's `main` does, then holds the event loop open with a TCP server, as
 * the gateway's HTTP server and the coordinator's gRPC server do. It prints
 * `ready` once both are up; the test then sends SIGTERM and expects it to stop.
 */
import { createServer } from 'net';
import { startTelemetry } from '../src/telemetry';

startTelemetry({ serviceName: 'sigterm-probe', shutdownTimeoutMillis: 2_000 });

const server = createServer();
server.listen(0, '127.0.0.1', () => {
  process.stdout.write('ready\n');
});
