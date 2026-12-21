/**
 * Helpers for tests that run a service's real `main.ts` in a child process and
 * stand in for the gRPC services it calls. Used by the SIGTERM drain checks in
 * `services/gateway/test` and `services/coordinator/test`.
 */
import { spawn, type ChildProcess } from 'child_process';
import { createServer } from 'net';
import { join } from 'path';
import {
  Server,
  ServerCredentials,
  loadPackageDefinition,
  type GrpcObject,
  type ServiceClientConstructor,
  type UntypedServiceImplementation,
} from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';

export const REPO_ROOT = join(__dirname, '..', '..');

/** How a child process ended, or `still running` if it had not within the wait. */
export type ExitResult = { code: number | null; signal: NodeJS.Signals | null } | 'still running';

/** A port nothing is listening on right now (the OS picks it). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Start `entry` (a service's `main.ts`) under ts-node with the repo's path
 * aliases, and resolve once its output contains `readyText`. Telemetry exports
 * to a port nothing listens on, so the final flush fails fast instead of hanging.
 */
export function startService(
  entry: string,
  env: Record<string, string>,
  readyText: string,
  timeoutMillis = 30_000,
): Promise<ChildProcess> {
  const proc = spawn(
    process.execPath,
    ['-r', 'ts-node/register', '-r', 'tsconfig-paths/register', entry],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        TS_NODE_TRANSPILE_ONLY: 'true',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(
        new Error(`${entry} did not print "${readyText}" within ${timeoutMillis} ms:\n${output}`),
      );
    }, timeoutMillis);
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      if (output.includes(readyText)) {
        clearTimeout(timer);
        resolve(proc);
      }
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`${entry} exited early (${code ?? signal}):\n${output}`));
    });
  });
}

/** Resolve with how the child ended, or `still running` after `ms`. */
export function exitWithin(proc: ChildProcess, ms: number): Promise<ExitResult> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve({ code: proc.exitCode, signal: proc.signalCode });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('still running'), ms);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

/** Kill the child if a failed test left it running. */
export function stopIfRunning(proc: ChildProcess | undefined): void {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    proc.kill('SIGKILL');
  }
}

/** A promise the test opens by hand. */
export interface Gate {
  readonly opened: Promise<void>;
  open(): void;
}

export function gate(): Gate {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** One gRPC service a fake server should answer for. */
export interface FakeService {
  protoPath: string;
  package: string;
  service: string;
  handlers: UntypedServiceImplementation;
}

/** A running fake gRPC server. */
export interface FakeGrpcServer {
  readonly url: string;
  close(): void;
}

/**
 * Serve `services` on a free local port. Fields keep their proto names
 * (`hold_id`, not `holdId`), so handlers reply in snake case.
 */
export async function startFakeGrpcServer(services: FakeService[]): Promise<FakeGrpcServer> {
  const server = new Server();
  for (const fake of services) {
    server.addService(
      serviceClass(fake.protoPath, fake.package, fake.service).service,
      fake.handlers,
    );
  }
  const port = await new Promise<number>((resolve, reject) =>
    server.bindAsync('127.0.0.1:0', ServerCredentials.createInsecure(), (error, bound) =>
      error ? reject(error) : resolve(bound),
    ),
  );
  return { url: `127.0.0.1:${port}`, close: () => server.forceShutdown() };
}

/** The generated client class for `pkg.service`, loaded with proto field names. */
export function serviceClass(
  protoPath: string,
  pkg: string,
  service: string,
): ServiceClientConstructor {
  const definition = loadSync(protoPath, { keepCase: true, longs: Number, defaults: true });
  let node: unknown = loadPackageDefinition(definition);
  for (const part of [...pkg.split('.'), service]) {
    node = (node as GrpcObject)[part];
  }
  return node as ServiceClientConstructor;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
