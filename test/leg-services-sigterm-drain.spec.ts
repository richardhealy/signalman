import type { ChildProcess } from 'child_process';
import { join } from 'path';
import type { MethodDefinition } from '@grpc/grpc-js';
import {
  INVENTORY_GRPC_PACKAGE,
  INVENTORY_GRPC_SERVICE,
  INVENTORY_PROTO_PATH,
} from '../services/inventory/src/proto';
import {
  LEDGER_GRPC_PACKAGE,
  LEDGER_GRPC_SERVICE,
  LEDGER_PROTO_PATH,
} from '../services/ledger/src/proto';
import {
  PAYMENTS_GRPC_PACKAGE,
  PAYMENTS_GRPC_SERVICE,
  PAYMENTS_PROTO_PATH,
} from '../services/payments/src/proto';
import {
  SUPPLIER_GRPC_PACKAGE,
  SUPPLIER_GRPC_SERVICE,
  SUPPLIER_PROTO_PATH,
} from '../services/supplier/src/proto';
import {
  REPO_ROOT,
  delay,
  exitWithin,
  freePort,
  holdUnaryCall,
  serviceClass,
  startService,
  stopIfRunning,
} from './support/service-process';

/**
 * Runs each leg service's real `main.ts` and sends it SIGTERM while a call from
 * the coordinator is in flight. The leg must answer that call before it stops.
 * Before, Nest force-closed the gRPC server on shutdown, which reset the call,
 * so the coordinator saw the leg fail and unwound a saga that had nothing wrong
 * with it.
 *
 * The call is held open by sending its headers and holding back the request
 * message (see `holdUnaryCall`), since these handlers answer at once.
 */

interface Leg {
  name: string;
  urlEnv: string;
  protoPath: string;
  pkg: string;
  service: string;
  method: string;
  request: Record<string, unknown>;
  expected: Record<string, unknown>;
  env?: Record<string, string>;
}

const legs: Leg[] = [
  {
    name: 'inventory',
    urlEnv: 'INVENTORY_GRPC_URL',
    protoPath: INVENTORY_PROTO_PATH,
    pkg: INVENTORY_GRPC_PACKAGE,
    service: INVENTORY_GRPC_SERVICE,
    method: 'Hold',
    request: { booking_id: 'booking-1', sku: 'seat-economy', qty: 1 },
    expected: { held: true },
  },
  {
    name: 'payments',
    urlEnv: 'PAYMENTS_GRPC_URL',
    protoPath: PAYMENTS_PROTO_PATH,
    pkg: PAYMENTS_GRPC_PACKAGE,
    service: PAYMENTS_GRPC_SERVICE,
    method: 'Authorize',
    request: { booking_id: 'booking-1', amount: 4200, currency: 'USD' },
    expected: { authorized: true },
    env: { PSP_LATENCY_MS: '0', PSP_FAILURE_RATE: '0', PSP_DECLINE_RATE: '0' },
  },
  {
    name: 'supplier',
    urlEnv: 'SUPPLIER_GRPC_URL',
    protoPath: SUPPLIER_PROTO_PATH,
    pkg: SUPPLIER_GRPC_PACKAGE,
    service: SUPPLIER_GRPC_SERVICE,
    method: 'Confirm',
    request: { booking_id: 'booking-1', sku: 'seat-economy', qty: 1 },
    expected: { confirmed: true },
    env: { SUPPLIER_LATENCY_MS: '0', SUPPLIER_FAILURE_RATE: '0', SUPPLIER_REJECT_RATE: '0' },
  },
  {
    name: 'ledger',
    urlEnv: 'LEDGER_GRPC_URL',
    protoPath: LEDGER_PROTO_PATH,
    pkg: LEDGER_GRPC_PACKAGE,
    service: LEDGER_GRPC_SERVICE,
    method: 'Commit',
    request: { booking_id: 'booking-1', amount: 4200, currency: 'USD' },
    expected: { committed: true },
    env: { LEDGER_FAILURE_RATE: '0' },
  },
];

describe.each(legs)('$name on SIGTERM', (leg) => {
  let proc: ChildProcess | undefined;

  afterEach(() => stopIfRunning(proc));

  it(`answers the ${leg.method} call already in flight before it stops`, async () => {
    const url = `127.0.0.1:${await freePort()}`;
    proc = await startService(
      join(REPO_ROOT, 'services', leg.name, 'src', 'main.ts'),
      { [leg.urlEnv]: url, ...leg.env },
      `${leg.name} gRPC listening`,
    );

    const method = serviceClass(leg.protoPath, leg.pkg, leg.service).service[
      leg.method
    ] as MethodDefinition<unknown, unknown>;
    const call = await holdUnaryCall(url, method, leg.request);
    // Let the server take the call's headers before the signal arrives.
    await delay(300);

    proc.kill('SIGTERM');
    // Give a process that is going to stop or reset the call the chance to do
    // so, then send the request.
    await Promise.race([exitWithin(proc, 2_000), delay(2_000)]);
    call.finish();

    const outcome = await call.outcome;
    expect(outcome).toMatchObject({ status: 0, reply: leg.expected });
    expect(await exitWithin(proc, 10_000)).toEqual({ code: null, signal: 'SIGTERM' });
  }, 60_000);
});
