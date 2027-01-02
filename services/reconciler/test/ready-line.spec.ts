/**
 * Runs the real reconciler `main.ts` and reads the line it prints once it is
 * running. The line used to say the source gateway would be wired "with the
 * datastore/broker milestone", long after that had shipped, and gave no hint
 * that a reconciler on the in-memory broker cannot see the other services.
 */
import { spawn, type ChildProcess } from 'child_process';
import { join } from 'path';
import { REPO_ROOT, exitWithin, stopIfRunning } from '../../../test/support/service-process';

const ENTRY = join(REPO_ROOT, 'services/reconciler/src/main.ts');

jest.setTimeout(60_000);

/** Start the reconciler with `env` and resolve with its full ready line. */
function readyLine(env: Record<string, string>): { proc: ChildProcess; line: Promise<string> } {
  const proc = spawn(
    process.execPath,
    ['-r', 'ts-node/register', '-r', 'tsconfig-paths/register', ENTRY],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        TS_NODE_TRANSPILE_ONLY: 'true',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
        SIGNALMAN_BROKER: '',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const line = new Promise<string>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(
      () => reject(new Error(`no ready line within 30 s:\n${output}`)),
      30_000,
    );
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      const found = output.split('\n').find((l) => l.includes('reconciler ready'));
      if (found && output.slice(output.indexOf(found) + found.length).startsWith('\n')) {
        clearTimeout(timer);
        resolve(found);
      }
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`reconciler exited early (${code ?? signal}):\n${output}`));
    });
  });
  return { proc, line };
}

describe('reconciler ready line (real main.ts)', () => {
  let proc: ChildProcess | undefined;

  afterEach(async () => {
    if (proc) {
      proc.kill('SIGTERM');
      await exitWithin(proc, 10_000);
      stopIfRunning(proc);
      proc = undefined;
    }
  });

  it('reports the broker, subjects and timing the process was started with', async () => {
    const started = readyLine({
      BROKER: 'memory',
      RECONCILER_INTERVAL_MS: '4321',
      RECONCILER_SETTLE_GRACE_MS: '765',
    });
    proc = started.proc;
    const line = await started.line;

    expect(line).toContain('broker memory, so only events published in this process are seen');
    expect(line).toContain('set BROKER=nats');
    expect(line).toContain('subscribed to inventory.*, supplier.*, ledger.*');
    expect(line).toContain('a pass every 4321 ms, settle grace 765 ms');
    expect(line).not.toMatch(/milestone/);
  });
});
