import { Module } from '@nestjs/common';
import { ObservabilityModule } from '@signalman/interceptor';
import { ReconcilerModule } from './reconciliation/reconciler.module';

/**
 * Root module for the reconciler service.
 *
 * `ObservabilityModule.forRoot` registers the global interceptor as in every other
 * service, but the reconciler has no Nest controllers or message handlers for it to
 * wrap: its `inventory.*`, `supplier.*` and `ledger.*` events arrive through a
 * `BrokerSubscriptionHost`, which opens no spans. The reconciler's spans are the
 * `reconcile.pass` and `reconcile.divergence` spans the {@link ReconcilerService}
 * opens. {@link ReconcilerModule} contributes the broker-backed source gateway, the
 * comparison engine, the findings store and the periodic scheduler.
 */
@Module({
  imports: [ObservabilityModule.forRoot({ scope: 'reconciler' }), ReconcilerModule],
})
export class AppModule {}
