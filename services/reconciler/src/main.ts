import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type BrokerFromEnvResult } from '@signalman/broker';
import { startTelemetry } from '@signalman/otel';
import { AppModule } from './app.module';
import {
  RECONCILER_SUBJECTS,
  describeReconcilerReady,
  type ReconcilerConfig,
} from './reconciliation/config';
import { MESSAGE_BROKER, RECONCILER_CONFIG } from './reconciliation/reconciler.module';
import { ReconciliationScheduler } from './reconciliation/scheduler';

/**
 * Boots the reconciler as a standalone application context.
 *
 * Like the notifier, the reconciler has no synchronous gRPC/HTTP surface — it is a
 * periodic background job — so it runs as a Nest application context rather than a
 * server: telemetry starts first, then the providers initialise, then the
 * {@link ReconciliationScheduler} starts running passes on its interval. The
 * scheduler's interval timer also keeps the event loop alive (SIGINT/SIGTERM still
 * terminate it as usual). Passes compare what the broker-backed source gateway has
 * seen of `inventory.*`, `supplier.*` and `ledger.*`. The ready line names the
 * broker, the subjects and the timing in force (see {@link describeReconcilerReady}).
 */
async function bootstrap(): Promise<void> {
  startTelemetry({ serviceName: 'reconciler', serviceVersion: '0.1.0' });

  const app = await NestFactory.createApplicationContext(AppModule);
  app.enableShutdownHooks();

  const scheduler = app.get(ReconciliationScheduler);
  scheduler.start();

  const broker = app.get<BrokerFromEnvResult>(MESSAGE_BROKER);
  const config = app.get<ReconcilerConfig>(RECONCILER_CONFIG);
  Logger.log(
    describeReconcilerReady({ brokerKind: broker.kind, subjects: RECONCILER_SUBJECTS, config }),
    'Bootstrap',
  );
}

void bootstrap();
