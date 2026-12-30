import { EventEmitter } from 'events';
import { diag } from '@opentelemetry/api';
import { registerGracefulShutdown, type SignalTarget, type Telemetry } from './telemetry';

/**
 * A stand-in for `process`: signals are emitted by hand and `kill` is recorded
 * instead of ending the test run.
 */
class FakeProcess extends EventEmitter implements SignalTarget {
  readonly pid = 4242;
  readonly kill = jest.fn<unknown, [number, NodeJS.Signals]>();
}

/** A telemetry handle whose flush resolves (or rejects) when the test says so. */
function controllableTelemetry(): {
  telemetry: Telemetry;
  shutdown: jest.Mock<Promise<void>, []>;
  finish: () => void;
  fail: (error: Error) => void;
} {
  let finish: () => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const pending = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  const shutdown = jest.fn<Promise<void>, []>(() => pending);
  const telemetry = { sdk: {} as Telemetry['sdk'], start: jest.fn(), shutdown };
  return { telemetry, shutdown, finish: () => finish(), fail: (e) => fail(e) };
}

/** Let queued promise callbacks run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('registerGracefulShutdown', () => {
  it('flushes on SIGTERM, then re-sends the signal so the process stops', async () => {
    const target = new FakeProcess();
    const { telemetry, shutdown, finish } = controllableTelemetry();
    registerGracefulShutdown(telemetry, { target });

    target.emit('SIGTERM', 'SIGTERM');
    expect(shutdown).toHaveBeenCalledTimes(1);
    await settle();
    expect(target.kill).not.toHaveBeenCalled(); // still flushing

    finish();
    await settle();

    expect(target.kill).toHaveBeenCalledTimes(1);
    expect(target.kill).toHaveBeenCalledWith(4242, 'SIGTERM');
    expect(target.listenerCount('SIGTERM')).toBe(0);
    expect(target.listenerCount('SIGINT')).toBe(0);
  });

  it('re-sends SIGINT, not SIGTERM, when SIGINT was the signal', async () => {
    const target = new FakeProcess();
    const { telemetry, finish } = controllableTelemetry();
    registerGracefulShutdown(telemetry, { target });

    target.emit('SIGINT', 'SIGINT');
    finish();
    await settle();

    expect(target.kill).toHaveBeenCalledWith(4242, 'SIGINT');
  });

  it('waits for another handler that is still listening (Nest shutdown hooks) before it flushes', async () => {
    const target = new FakeProcess();
    const { telemetry, shutdown, finish } = controllableTelemetry();
    registerGracefulShutdown(telemetry, { target });
    const nestHook = jest.fn();
    target.on('SIGTERM', nestHook);

    target.emit('SIGTERM', 'SIGTERM');
    await settle();

    expect(nestHook).toHaveBeenCalledTimes(1);
    // Nest is still draining, so spans can still end: no flush yet.
    expect(shutdown).not.toHaveBeenCalled();
    expect(target.kill).not.toHaveBeenCalled();

    // Nest has closed the app: it removes its hook and re-sends the signal.
    target.removeListener('SIGTERM', nestHook);
    target.emit('SIGTERM', 'SIGTERM');
    expect(shutdown).toHaveBeenCalledTimes(1);
    finish();
    await settle();

    expect(target.kill).toHaveBeenCalledTimes(1);
    expect(target.kill).toHaveBeenCalledWith(4242, 'SIGTERM');
    expect(target.listenerCount('SIGTERM')).toBe(0);
  });

  it('flushes only after a span that ends during the drain has ended', async () => {
    const target = new FakeProcess();
    const order: string[] = [];
    const telemetry: Telemetry = {
      sdk: {} as Telemetry['sdk'],
      start: jest.fn(),
      shutdown: jest.fn(async () => {
        order.push('flush');
      }),
    };
    registerGracefulShutdown(telemetry, { target });
    // Nest's hook: removes itself, drains (a request in flight ends its span),
    // then re-sends the signal.
    const nestHook = (signal: NodeJS.Signals): void => {
      target.removeListener('SIGTERM', nestHook);
      setImmediate(() => {
        order.push('span ended');
        target.emit(signal, signal);
      });
    };
    target.on('SIGTERM', nestHook);

    target.emit('SIGTERM', 'SIGTERM');
    await settle();
    await settle();

    expect(order).toEqual(['span ended', 'flush']);
    expect(target.kill).toHaveBeenCalledTimes(1);
  });

  it('flushes anyway when the other handler has not finished draining in time', async () => {
    jest.useFakeTimers();
    try {
      const target = new FakeProcess();
      const { telemetry, shutdown, finish } = controllableTelemetry();
      const warnSpy = jest.spyOn(diag, 'warn').mockImplementation(() => undefined);
      registerGracefulShutdown(telemetry, { target, drainWaitMillis: 1_000 });
      const nestHook = jest.fn(); // never re-sends the signal
      target.on('SIGTERM', nestHook);

      target.emit('SIGTERM', 'SIGTERM');
      await jest.advanceTimersByTimeAsync(999);
      expect(shutdown).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);
      expect(shutdown).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        'application did not drain within 1000 ms; flushing telemetry anyway',
      );

      finish();
      await jest.advanceTimersByTimeAsync(0);
      // Nest is still listening, so stopping is left to its own re-send.
      expect(target.kill).not.toHaveBeenCalled();
      expect(target.listenerCount('SIGTERM')).toBe(1);
      warnSpy.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });

  it('holds a signal re-sent while the flush is running, then stops once', async () => {
    jest.useFakeTimers();
    try {
      const target = new FakeProcess();
      const { telemetry, shutdown, finish } = controllableTelemetry();
      const warnSpy = jest.spyOn(diag, 'warn').mockImplementation(() => undefined);
      registerGracefulShutdown(telemetry, { target, drainWaitMillis: 1_000 });
      const nestHook = jest.fn();
      target.on('SIGTERM', nestHook);

      target.emit('SIGTERM', 'SIGTERM');
      await jest.advanceTimersByTimeAsync(1_000); // the drain ran late: flush started
      expect(shutdown).toHaveBeenCalledTimes(1);

      // Nest finishes now, while the flush is still running, and re-sends.
      target.removeListener('SIGTERM', nestHook);
      target.emit('SIGTERM', 'SIGTERM');
      await jest.advanceTimersByTimeAsync(0);
      expect(target.kill).not.toHaveBeenCalled(); // held until the flush is done
      expect(shutdown).toHaveBeenCalledTimes(1); // and it did not flush again

      finish();
      await jest.advanceTimersByTimeAsync(0);
      expect(target.kill).toHaveBeenCalledTimes(1);
      expect(target.kill).toHaveBeenCalledWith(4242, 'SIGTERM');
      warnSpy.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops anyway when the flush fails, and reports the error', async () => {
    const target = new FakeProcess();
    const { telemetry, fail } = controllableTelemetry();
    const errorSpy = jest.spyOn(diag, 'error').mockImplementation(() => undefined);
    registerGracefulShutdown(telemetry, { target });

    target.emit('SIGTERM', 'SIGTERM');
    fail(new Error('collector unreachable'));
    await settle();

    expect(target.kill).toHaveBeenCalledWith(4242, 'SIGTERM');
    expect(errorSpy).toHaveBeenCalledWith(
      'failed to shut telemetry down cleanly',
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });

  it('stops after the time limit when the flush hangs', async () => {
    jest.useFakeTimers();
    try {
      const target = new FakeProcess();
      const { telemetry } = controllableTelemetry(); // never finishes
      const warnSpy = jest.spyOn(diag, 'warn').mockImplementation(() => undefined);
      registerGracefulShutdown(telemetry, { target, timeoutMillis: 2_000 });

      target.emit('SIGTERM', 'SIGTERM');
      await jest.advanceTimersByTimeAsync(1_999);
      expect(target.kill).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1);
      expect(target.kill).toHaveBeenCalledWith(4242, 'SIGTERM');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      warnSpy.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });
});
