/**
 * Helpers for tests that run a service's real `main.ts` in a child process and
 * stand in for the gRPC services it calls. Used by the SIGTERM drain checks in
 * `services/gateway/test`, `services/coordinator/test` and
 * `test/leg-services-sigterm-drain.spec.ts`, and a stand-in OTLP collector for
 * the checks that the spans of a drained request are still exported.
 */
import { spawn, type ChildProcess } from 'child_process';
import { createServer as createHttpServer } from 'http';
import { connect, type IncomingHttpHeaders } from 'http2';
import { createServer, type AddressInfo } from 'net';
import { join } from 'path';
import {
  Server,
  ServerCredentials,
  loadPackageDefinition,
  type GrpcObject,
  type MethodDefinition,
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

/** How a held unary call ended: its gRPC status and, on success, the decoded reply. */
export interface HeldCallOutcome {
  /** The `grpc-status` trailer, or `null` if the stream closed without one. */
  status: number | null;
  /** The `grpc-message` trailer, or why the stream closed early. */
  message: string;
  reply?: Record<string, unknown>;
}

/** A unary call whose request message has not been sent yet. */
export interface HeldCall {
  /** Send the request message and end the request side of the call. */
  finish(): void;
  readonly outcome: Promise<HeldCallOutcome>;
}

/**
 * Open a unary gRPC call to `method` on the server at `url` and send its
 * headers but not its request message, so the server has the call in flight
 * with no handler running yet. `finish()` sends `request`. This keeps a call in
 * flight for as long as a test needs, for services whose handlers answer at
 * once. Spoken over raw HTTP/2 because a gRPC client sends the message straight
 * after the headers.
 */
export async function holdUnaryCall(
  url: string,
  method: MethodDefinition<unknown, unknown>,
  request: Record<string, unknown>,
): Promise<HeldCall> {
  const session = connect(`http://${url}`);
  session.on('error', () => undefined);
  const stream = session.request(
    {
      ':method': 'POST',
      ':path': method.path,
      'content-type': 'application/grpc',
      te: 'trailers',
    },
    { endStream: false },
  );

  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  let trailers: IncomingHttpHeaders | undefined;
  stream.on('trailers', (received) => {
    trailers = received;
  });
  stream.on('response', (headers) => {
    // A trailers-only reply carries the status in the response headers.
    if (headers['grpc-status'] !== undefined) trailers = headers;
  });
  stream.on('error', () => undefined);

  const outcome = new Promise<HeldCallOutcome>((resolve) => {
    stream.once('close', () => {
      session.close();
      if (!trailers || trailers['grpc-status'] === undefined) {
        resolve({ status: null, message: `stream closed (RST_STREAM code ${stream.rstCode})` });
        return;
      }
      const status = Number(trailers['grpc-status']);
      const message = decodeURIComponent(String(trailers['grpc-message'] ?? ''));
      const body = Buffer.concat(chunks);
      const reply =
        status === 0 && body.length >= 5
          ? (method.responseDeserialize(body.subarray(5)) as Record<string, unknown>)
          : undefined;
      resolve({ status, message, reply });
    });
  });

  await new Promise<void>((resolve) => stream.once('ready', () => resolve()));

  const finish = (): void => {
    const message = method.requestSerialize(request);
    const frame = Buffer.alloc(5 + message.length);
    frame.writeUInt8(0, 0); // not compressed
    frame.writeUInt32BE(message.length, 1);
    message.copy(frame, 5);
    stream.end(frame);
  };
  return { finish, outcome };
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A stand-in OTLP/HTTP collector that keeps the spans it is sent. */
export interface FakeCollector {
  /** The base URL to pass as `OTEL_EXPORTER_OTLP_ENDPOINT`. */
  readonly url: string;
  /** Names of every span received so far, in arrival order. */
  spanNames(): string[];
  close(): void;
}

/**
 * Start an OTLP/HTTP collector on a free local port. The trace exporter posts
 * JSON to `/v1/traces`; the collector answers 200 to every request and records
 * the span names from each trace export.
 */
export async function startFakeCollector(): Promise<FakeCollector> {
  const names: string[] = [];
  const server = createHttpServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      if (req.url === '/v1/traces') {
        const parsed = JSON.parse(body) as {
          resourceSpans?: { scopeSpans?: { spans?: { name: string }[] }[] }[];
        };
        for (const resource of parsed.resourceSpans ?? []) {
          for (const scope of resource.scopeSpans ?? []) {
            for (const span of scope.spans ?? []) names.push(span.name);
          }
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    spanNames: () => [...names],
    close: () => server.close(),
  };
}
