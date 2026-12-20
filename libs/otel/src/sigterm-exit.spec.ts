import { spawn } from 'child_process';
import { join } from 'path';

/**
 * End-to-end check on a real process: a service that has called
 * `startTelemetry` and holds a server open must stop on SIGTERM. Before the
 * signal handler re-sent the signal after flushing, the gateway and the
 * coordinator (the two services without Nest shutdown hooks) kept running.
 */

const repoRoot = join(__dirname, '..', '..', '..');
const child = join(__dirname, '..', 'test', 'sigterm-child.ts');

/** Start the child under ts-node and resolve once it reports it is listening. */
function startChild(): Promise<ReturnType<typeof spawn>> {
  const proc = spawn(process.execPath, ['-r', 'ts-node/register', child], {
    cwd: repoRoot,
    env: {
      ...process.env,
      TS_NODE_TRANSPILE_ONLY: 'true',
      // Nothing listens here, so the final export fails fast instead of hanging.
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let stderr = '';
    proc.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    proc.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('ready')) resolve(proc);
    });
    proc.once('exit', (code) => reject(new Error(`child exited early (${code}): ${stderr}`)));
  });
}

/** Resolve with how the child ended, or `still running` after `ms`. */
function exitWithin(
  proc: ReturnType<typeof spawn>,
  ms: number,
): Promise<{ code: number | null; signal: NodeJS.Signals | null } | 'still running'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('still running'), ms);
    proc.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

describe('startTelemetry signal handling in a real process', () => {
  it('stops a process that holds a server open when it receives SIGTERM', async () => {
    const proc = await startChild();
    try {
      proc.kill('SIGTERM');
      const result = await exitWithin(proc, 8_000);
      expect(result).toEqual({ code: null, signal: 'SIGTERM' });
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }
  }, 30_000);
});
