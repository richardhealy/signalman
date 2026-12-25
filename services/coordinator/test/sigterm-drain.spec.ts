import type { ChildProcess } from 'child_process';
import { join } from 'path';
import {
  credentials,
  type Client,
  type sendUnaryData,
  type ServerUnaryCall,
  type ServiceError,
} from '@grpc/grpc-js';
import {
  COORDINATOR_GRPC_PACKAGE,
  COORDINATOR_GRPC_SERVICE,
  COORDINATOR_PROTO_PATH,
  INVENTORY_GRPC_PACKAGE,
  INVENTORY_GRPC_SERVICE,
  INVENTORY_PROTO_PATH,
  LEDGER_GRPC_PACKAGE,
  LEDGER_GRPC_SERVICE,
  LEDGER_PROTO_PATH,
  PAYMENTS_GRPC_PACKAGE,
  PAYMENTS_GRPC_SERVICE,
  PAYMENTS_PROTO_PATH,
  SUPPLIER_GRPC_PACKAGE,
  SUPPLIER_GRPC_SERVICE,
  SUPPLIER_PROTO_PATH,
} from '../src/proto';
import {
  REPO_ROOT,
  delay,
  exitWithin,
  freePort,
  gate,
  serviceClass,
  startFakeGrpcServer,
  startService,
  stopIfRunning,
  type FakeGrpcServer,
} from '../../../test/support/service-process';

/**
 * Runs the coordinator's real `main.ts` against stand-in leg services and sends
 * it SIGTERM while a `Book` is part way through its saga (waiting on
 * `inventory.hold`). The coordinator must finish that saga and reply before it
 * stops. Before, the process stopped as soon as the telemetry flush was done;
 * with shutdown hooks alone Nest force-closes the gRPC server, which cancels the
 * call. Either way the gateway saw an error for a booking whose legs ran.
 */

type Reply = Record<string, unknown>;
type BookCall = (
  request: Reply,
  callback: (error: ServiceError | null, response: Reply) => void,
) => void;
type Handler = (call: ServerUnaryCall<Reply, Reply>, callback: sendUnaryData<Reply>) => void;

const reply =
  (body: Reply): Handler =>
  (_call, callback) =>
    callback(null, body);

describe('coordinator on SIGTERM', () => {
  let legs: FakeGrpcServer | undefined;
  let coordinator: ChildProcess | undefined;
  let client: Client | undefined;

  afterEach(() => {
    client?.close();
    stopIfRunning(coordinator);
    legs?.close();
  });

  it('finishes a booking saga already in flight before it stops', async () => {
    const holdArrived = gate();
    const releaseHold = gate();
    legs = await startFakeGrpcServer([
      {
        protoPath: INVENTORY_PROTO_PATH,
        package: INVENTORY_GRPC_PACKAGE,
        service: INVENTORY_GRPC_SERVICE,
        handlers: {
          Hold: ((_call, callback) => {
            holdArrived.open();
            void releaseHold.opened.then(() =>
              callback(null, { held: true, hold_id: 'hold-1', available: 99 }),
            );
          }) as Handler,
          Release: reply({ released: true, hold_id: 'hold-1' }),
        },
      },
      {
        protoPath: PAYMENTS_PROTO_PATH,
        package: PAYMENTS_GRPC_PACKAGE,
        service: PAYMENTS_GRPC_SERVICE,
        handlers: {
          Authorize: reply({ authorized: true, payment_id: 'pay-1', authorization_id: 'auth-1' }),
          Capture: reply({ captured: true, payment_id: 'pay-1', capture_id: 'cap-1' }),
          Void: reply({ voided: true, payment_id: 'pay-1' }),
        },
      },
      {
        protoPath: SUPPLIER_PROTO_PATH,
        package: SUPPLIER_GRPC_PACKAGE,
        service: SUPPLIER_GRPC_SERVICE,
        handlers: {
          Confirm: reply({ confirmed: true, confirmation_id: 'conf-1' }),
          Cancel: reply({ cancelled: true, confirmation_id: 'conf-1' }),
        },
      },
      {
        protoPath: LEDGER_PROTO_PATH,
        package: LEDGER_GRPC_PACKAGE,
        service: LEDGER_GRPC_SERVICE,
        handlers: {
          Commit: reply({ committed: true, entry_id: 'entry-1' }),
          Reverse: reply({ reversed: true, entry_id: 'entry-1' }),
        },
      },
    ]);

    const url = `127.0.0.1:${await freePort()}`;
    coordinator = await startService(
      join(REPO_ROOT, 'services', 'coordinator', 'src', 'main.ts'),
      {
        COORDINATOR_GRPC_URL: url,
        INVENTORY_GRPC_URL: legs.url,
        PAYMENTS_GRPC_URL: legs.url,
        SUPPLIER_GRPC_URL: legs.url,
        LEDGER_GRPC_URL: legs.url,
      },
      'coordinator gRPC listening',
    );

    const Coordinator = serviceClass(
      COORDINATOR_PROTO_PATH,
      COORDINATOR_GRPC_PACKAGE,
      COORDINATOR_GRPC_SERVICE,
    );
    const coordinatorClient = new Coordinator(url, credentials.createInsecure());
    client = coordinatorClient;
    const outcome = new Promise<Reply | { error: string }>((resolve) => {
      const book = (coordinatorClient as unknown as Record<string, BookCall>).Book;
      book.call(
        coordinatorClient,
        { booking_id: 'booking-1', sku: 'seat-economy', qty: 1, amount: 4200, currency: 'USD' },
        (error: ServiceError | null, response: Reply) =>
          resolve(error ? { error: `${error.code} ${error.details}` } : response),
      );
    });

    await holdArrived.opened;
    coordinator.kill('SIGTERM');
    // Give a process that is going to stop or cancel the call the chance to do
    // so, then let the saga carry on.
    await Promise.race([exitWithin(coordinator, 2_000), delay(2_000)]);
    releaseHold.open();

    expect(await outcome).toMatchObject({
      booked: true,
      hold_id: 'hold-1',
      authorization_id: 'auth-1',
      confirmation_id: 'conf-1',
      capture_id: 'cap-1',
      entry_id: 'entry-1',
    });
    expect(await exitWithin(coordinator, 10_000)).toEqual({ code: null, signal: 'SIGTERM' });
  }, 60_000);
});
