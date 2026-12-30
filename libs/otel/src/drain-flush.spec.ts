import { spawn } from 'child_process';
import { join } from 'path';
import { startFakeCollector } from '../../../test/support/service-process';

/**
 * End-to-end check on a real process: a span that ends while the application
 * is draining on SIGTERM must still be exported. When the telemetry flush
 * started on the same signal as Nest's drain, the span processor had already
 * shut down by the time such a span ended, so it was dropped.
 */

const repoRoot = join(__dirname, '..', '..', '..');
const child = join(__dirname, '..', 'test', 'drain-flush-child.ts');

/** Start the child under ts-node and resolve once it reports it is listening. */
function startChild(collectorUrl: string): Promise<ReturnType<typeof spawn>> {
  const proc = spawn(process.execPath, ['-r', 'ts-node/register', child], {
    cwd: repoRoot,
    env: {
      ...process.env,
      TS_NODE_TRANSPILE_ONLY: 'true',
      OTEL_EXPORTER_OTLP_ENDPOINT: collectorUrl,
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

describe('telemetry flush during a Nest-style drain in a real process', () => {
  it('exports a span that ends while the application drains, then stops', async () => {
    const collector = await startFakeCollector();
    try {
      const proc = await startChild(collector.url);
      try {
        proc.kill('SIGTERM');
        const result = await exitWithin(proc, 10_000);
        expect(result).toEqual({ code: null, signal: 'SIGTERM' });
        expect(collector.spanNames()).toContain('drain.in-flight');
      } finally {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      }
    } finally {
      collector.close();
    }
  }, 30_000);
});
