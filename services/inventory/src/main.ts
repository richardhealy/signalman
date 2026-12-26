import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { startTelemetry } from '@signalman/otel';
import { AppModule } from './app.module';
import { INVENTORY_GRPC_PACKAGE, INVENTORY_PROTO_PATH } from './proto';

/** Where the gRPC server binds; overridable so docker-compose can address it. */
const GRPC_URL = process.env.INVENTORY_GRPC_URL ?? '0.0.0.0:50051';

/**
 * Boots the inventory gRPC microservice. Telemetry starts first so spans and
 * RED metrics flow from the very first request, then the gRPC transport comes up
 * bound to the `Inventory` proto contract.
 *
 * Shutdown hooks are enabled so the {@link OutboxRelayHost} the module registers
 * stops its relay, flushes once, and closes the broker on `SIGTERM`/`SIGINT`. The
 * relay itself starts on application bootstrap (when `listen` fires the lifecycle
 * hooks), draining staged `inventory.*` events onto the configured broker.
 *
 * `gracefulShutdown` makes the gRPC server stop taking new calls on shutdown
 * while letting a call already in flight finish and reply. Without it Nest
 * force-closes the server and resets the call, so the coordinator sees this leg
 * fail and unwinds a saga that had nothing wrong with it.
 */
async function bootstrap(): Promise<void> {
  startTelemetry({ serviceName: 'inventory', serviceVersion: '0.1.0' });

  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.GRPC,
    options: {
      package: INVENTORY_GRPC_PACKAGE,
      protoPath: INVENTORY_PROTO_PATH,
      url: GRPC_URL,
      gracefulShutdown: true,
    },
  });

  app.enableShutdownHooks();
  await app.listen();
  Logger.log(`inventory gRPC listening on ${GRPC_URL}`, 'Bootstrap');
}

void bootstrap();
