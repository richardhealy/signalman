import { Test } from '@nestjs/testing';
import { type BrokerFromEnvResult } from '@signalman/broker';
import {
  DEFAULT_RECONCILER_CONFIG,
  RECONCILER_SUBJECTS,
  describeReconcilerReady,
  readReconcilerConfig,
  type ReconcilerConfig,
} from './config';
import { MESSAGE_BROKER, RECONCILER_CONFIG, ReconcilerModule } from './reconciler.module';

describe('readReconcilerConfig', () => {
  it('uses the defaults when nothing is set', () => {
    expect(readReconcilerConfig({})).toEqual({ intervalMs: 30_000, settleGraceMs: 5_000 });
    expect(readReconcilerConfig({})).toEqual(DEFAULT_RECONCILER_CONFIG);
  });

  it('reads both settings from the environment', () => {
    expect(
      readReconcilerConfig({ RECONCILER_INTERVAL_MS: '2000', RECONCILER_SETTLE_GRACE_MS: '500' }),
    ).toEqual({ intervalMs: 2_000, settleGraceMs: 500 });
  });

  it('falls back on values that are not positive integers', () => {
    expect(
      readReconcilerConfig({ RECONCILER_INTERVAL_MS: '0', RECONCILER_SETTLE_GRACE_MS: 'soon' }),
    ).toEqual(DEFAULT_RECONCILER_CONFIG);
    expect(readReconcilerConfig({ RECONCILER_INTERVAL_MS: '1.5' }).intervalMs).toBe(30_000);
  });
});

describe('describeReconcilerReady', () => {
  const config: ReconcilerConfig = { intervalMs: 2_000, settleGraceMs: 500 };

  it('names the broker, the subjects and the timing in force', () => {
    const line = describeReconcilerReady({
      brokerKind: 'nats',
      subjects: RECONCILER_SUBJECTS,
      config,
    });

    expect(line).toBe(
      'reconciler ready (broker nats; subscribed to inventory.*, supplier.*, ledger.*; ' +
        'a pass every 2000 ms, settle grace 500 ms; findings kept in memory)',
    );
  });

  it('says an in-memory broker sees only its own process, and how to change it', () => {
    const line = describeReconcilerReady({
      brokerKind: 'memory',
      subjects: RECONCILER_SUBJECTS,
      config,
    });

    expect(line).toContain('broker memory, so only events published in this process are seen');
    expect(line).toContain('set BROKER=nats');
  });

  it('no longer refers to a milestone that has shipped', () => {
    for (const brokerKind of ['memory', 'nats'] as const) {
      const line = describeReconcilerReady({ brokerKind, subjects: RECONCILER_SUBJECTS, config });
      expect(line).not.toMatch(/milestone/);
    }
  });
});

describe('ReconcilerModule config wiring', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('provides the config it built the scheduler from, and the broker it subscribed on', async () => {
    process.env.RECONCILER_INTERVAL_MS = '1234';
    process.env.RECONCILER_SETTLE_GRACE_MS = '321';
    process.env.BROKER = 'memory';
    delete process.env.SIGNALMAN_BROKER;

    const moduleRef = await Test.createTestingModule({ imports: [ReconcilerModule] }).compile();
    try {
      expect(moduleRef.get<ReconcilerConfig>(RECONCILER_CONFIG)).toEqual({
        intervalMs: 1234,
        settleGraceMs: 321,
      });
      expect(moduleRef.get<BrokerFromEnvResult>(MESSAGE_BROKER).kind).toBe('memory');
    } finally {
      await moduleRef.close();
    }
  });
});
