import type { ChildProcess } from 'child_process';
import { request } from 'http';
import { join } from 'path';
import type { sendUnaryData, ServerUnaryCall } from '@grpc/grpc-js';
import {
  COORDINATOR_GRPC_PACKAGE,
  COORDINATOR_GRPC_SERVICE,
  COORDINATOR_PROTO_PATH,
} from '../src/bookings/proto';
import {
  REPO_ROOT,
  delay,
  exitWithin,
  freePort,
  gate,
  startFakeCollector,
  startFakeGrpcServer,
  startService,
  stopIfRunning,
  type FakeCollector,
  type FakeGrpcServer,
} from '../../../test/support/service-process';

/**
 * Runs the gateway's real `main.ts` and sends it SIGTERM while a
 * `POST /bookings` is waiting on the coordinator. The gateway must let that
 * request finish and answer before it stops. Without Nest shutdown hooks the
 * process stopped as soon as the telemetry flush was done and the caller saw
 * the connection reset.
 */

type Outcome = { status: number; body: Record<string, unknown> } | { error: string };

function postBooking(port: number): Promise<Outcome> {
  const payload = JSON.stringify({ sku: 'seat-economy', qty: 1, amount: 4200, currency: 'USD' });
  return new Promise<Outcome>((resolve) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/bookings',
        method: 'POST',
        agent: false,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
        res.on('error', (error) => resolve({ error: error.message }));
      },
    );
    req.on('error', (error) => resolve({ error: error.message }));
    req.end(payload);
  });
}

describe('gateway on SIGTERM', () => {
  let coordinator: FakeGrpcServer | undefined;
  let gateway: ChildProcess | undefined;
  let collector: FakeCollector | undefined;

  afterEach(() => {
    stopIfRunning(gateway);
    coordinator?.close();
    collector?.close();
  });

  /** A coordinator whose `Book` reply waits until the test releases it. */
  async function heldCoordinator(): Promise<{
    server: FakeGrpcServer;
    bookArrived: Promise<void>;
    release: () => void;
  }> {
    const bookArrived = gate();
    const releaseReply = gate();
    const server = await startFakeGrpcServer([
      {
        protoPath: COORDINATOR_PROTO_PATH,
        package: COORDINATOR_GRPC_PACKAGE,
        service: COORDINATOR_GRPC_SERVICE,
        handlers: {
          Book: (
            call: ServerUnaryCall<{ booking_id: string }, unknown>,
            callback: sendUnaryData<unknown>,
          ) => {
            bookArrived.open();
            void releaseReply.opened.then(() =>
              callback(null, {
                booked: true,
                hold_id: 'hold-1',
                authorization_id: 'auth-1',
                confirmation_id: 'conf-1',
                capture_id: 'cap-1',
                entry_id: 'entry-1',
              }),
            );
          },
        },
      },
    ]);
    return { server, bookArrived: bookArrived.opened, release: () => releaseReply.open() };
  }

  it('answers a booking already in flight before it stops', async () => {
    const held = await heldCoordinator();
    coordinator = held.server;

    const port = await freePort();
    gateway = await startService(
      join(REPO_ROOT, 'services', 'gateway', 'src', 'main.ts'),
      { PORT: String(port), COORDINATOR_GRPC_URL: coordinator.url },
      'gateway listening',
    );

    const outcome = postBooking(port);
    await held.bookArrived;
    gateway.kill('SIGTERM');
    // Give a process that is going to stop without waiting the chance to do so
    // (it stops once the telemetry flush ends), then let the coordinator reply.
    await Promise.race([exitWithin(gateway, 2_000), delay(2_000)]);
    held.release();

    expect(await outcome).toMatchObject({
      status: 201,
      body: { status: 'booked', entryId: 'entry-1' },
    });
    expect(await exitWithin(gateway, 10_000)).toEqual({ code: null, signal: 'SIGTERM' });
  }, 60_000);

  it('still exports the root span of a booking that finishes during the drain', async () => {
    const held = await heldCoordinator();
    coordinator = held.server;
    collector = await startFakeCollector();

    const port = await freePort();
    gateway = await startService(
      join(REPO_ROOT, 'services', 'gateway', 'src', 'main.ts'),
      {
        PORT: String(port),
        COORDINATOR_GRPC_URL: coordinator.url,
        OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
      },
      'gateway listening',
    );

    const outcome = postBooking(port);
    await held.bookArrived;
    gateway.kill('SIGTERM');
    await delay(500); // the drain is under way
    held.release();

    expect(await outcome).toMatchObject({ status: 201 });
    expect(await exitWithin(gateway, 15_000)).toEqual({ code: null, signal: 'SIGTERM' });
    // The SERVER span the interceptor opens around the request is the root of
    // the booking trace; it ends only when the drained request answers.
    expect(collector.spanNames()).toContain('POST /bookings');
  }, 60_000);
});
