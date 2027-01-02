# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.0.0] — 2026-06-30

### Added — 2026-06-30
- **Trace anatomy and v1.0.0 release** (M8 complete) — `README.md` gains a
  "Trace anatomy" section with annotated span-tree diagrams covering all three
  key scenarios: the **happy-path** (gateway root `[S]` → coordinator `Book` →
  every leg gRPC pair → ledger outbox PRODUCER `[P]` → notifier fan-out CONSUMER
  `[CON]` including the simulated-provider CLIENT hop), the **compensation path**
  (supplier failure → `saga.compensation.*` spans flagged
  `signalman.saga.compensation=true` for `supplier.cancel → payments.void →
  inventory.release`), and the **reconciler divergence** (`reconcile.divergence`
  span carrying a span link back to the originating booking trace so Tempo's
  link-navigation jumps straight to the root cause). Each span is labelled with
  its service, type (`[S]`/`[C]`/`[P]`/`[CON]`), and key attributes, making the
  trace anatomy readable without a running Grafana instance. The Status section is
  updated to reflect the completed v1.0.0 milestone table. Marks M8 fully done and
  closes the spec's definition-of-done checklist.

## [Unreleased]

### Fixed (2027-01-02)
- **The reconciler's ready line states its real wiring.** It said the source
  gateway would be wired "with the datastore/broker milestone", which shipped in
  M6, and said nothing about which broker it was on. A reconciler on the
  in-memory broker, the default, sees none of the other services' events and
  finds nothing, with no sign of why. The line now names the broker, the
  subjects, the pass interval and the settle grace in force, and on the
  in-memory broker says only events published in that process are seen and
  names `BROKER=nats`. The settings come from `readReconcilerConfig` under a new
  `RECONCILER_CONFIG` token, so the line reports what the scheduler and gateway
  were built with. Stale doc comments in the reconciler's `main.ts` and
  `app.module.ts` were corrected. New tests run the real entry point and check
  the line (it fails on the old one); 517 to 525 tests.

### Fixed (2026-12-30)
- **Spans that end during the shutdown drain are exported.** The `libs/otel`
  signal handler started the telemetry flush on the first `SIGTERM`, while Nest
  was still draining requests, so the span processor had shut down before those
  requests' spans ended and they were dropped (the gateway's root
  `POST /bookings` span among them). When another handler is listening (Nest's
  shutdown hooks), the flush now waits for Nest to close the application and
  re-send the signal, then runs and stops the process; after `drainWaitMillis`
  (new option, 4 seconds by default) it starts anyway. Covered by
  `libs/otel/src/drain-flush.spec.ts`, a new export check in
  `services/gateway/test/sigterm-drain.spec.ts` (both against a stand-in OTLP
  collector, `startFakeCollector` in `test/support/service-process.ts`) and new
  unit cases in `libs/otel/src/graceful-shutdown.spec.ts`.

### Fixed (2026-12-26)
- **The leg services answer calls in flight on SIGTERM.** Inventory, payments,
  supplier and ledger enabled Nest shutdown hooks but did not start their gRPC
  servers with `gracefulShutdown`, so Nest force-closed each server and reset a
  call it was serving; the coordinator saw the leg fail and unwound the saga.
  All four now set `gracefulShutdown: true`. New test
  `test/leg-services-sigterm-drain.spec.ts` runs each real `main.ts`, holds a
  call open by sending its headers and not yet its request message (new helper
  `holdUnaryCall`), sends SIGTERM and expects the reply; all four cases fail on
  the old entry points.
- README: the status line gives 513 tests (it said 509), the coordinator
  section names the leg services' drain, and the shutdown Known limit now covers
  only the spans dropped during the drain. `docs/integration.md` updated to
  match.

### Fixed (2026-12-21)
- **The gateway and coordinator finish requests in flight on SIGTERM.** Neither
  enabled Nest shutdown hooks, so once the telemetry flush ended the process
  stopped with requests still open: a `POST /bookings` waiting on the
  coordinator got "socket hang up" and a `Book` part way through its saga got
  `UNAVAILABLE`. Both now call `app.enableShutdownHooks()`, and the coordinator's
  gRPC server is started with `gracefulShutdown: true`, without which Nest
  force-closes it and cancels the call. New tests
  `services/gateway/test/sigterm-drain.spec.ts` and
  `services/coordinator/test/sigterm-drain.spec.ts` run each real `main.ts` in a
  child process against stand-in gRPC services and send SIGTERM mid-request
  (shared helpers in `test/support/service-process.ts`).
- README: the status line gives 509 tests (it said 477), and Known limits no
  longer says nothing reads `LEDGER_FAILURE_RATE`; it now describes what the
  shutdown drain does not cover.

### Fixed (2026-12-20)
- **The coordinator and gateway stop on SIGTERM.** The `SIGTERM`/`SIGINT`
  handler in `libs/otel` flushed telemetry but, by listening for the signal,
  also turned off Node's default exit, so the two services without Nest
  shutdown hooks kept running after `kill` (and `docker stop` had to fall back to
  SIGKILL). The handler now sends the signal again once the flush is done, unless
  another handler (Nest's) is still listening; it waits at most
  `shutdownTimeoutMillis` (new `TelemetryOptions` field, default 5 seconds), and
  holds a signal Nest re-sends until the flush finishes, so the final export is
  not cut short. `registerGracefulShutdown` is now exported. New tests:
  `libs/otel/src/graceful-shutdown.spec.ts` (fake process) and
  `libs/otel/src/sigterm-exit.spec.ts` (a real child process with an open server).

### Fixed (2026-12-11)
- **The app containers start.** The `Dockerfile` ran
  `dist/services/${SERVICE_NAME}/main.js`, which `npm run build` never writes
  (it writes `dist/services/<name>/services/<name>/src/main.js`), so every
  service in `docker-compose up` exited with "Cannot find module". The CMD now
  runs the built file. New `.dockerignore` keeps the host's `node_modules`,
  `dist` and `.git` out of the build context. New
  `docker/container-entry.spec.ts` checks the CMD path against each service's
  build output, and a new `image` CI job builds the image and starts all eight
  services from it.

### Added (2026-12-10)
- **A reconciler divergence can be induced on purpose.** How-to 3 in
  `docs/index.md` could not be run: nothing read `LEDGER_FAILURE_RATE` and the
  ledger had no failure injection. `LedgerService` now takes a `failureRate`
  (from `LEDGER_FAILURE_RATE`, default `0`) that makes that share of commits
  throw `LedgerUnavailableError` before writing anything; `reverse` is not
  affected. `SimulatedSupplierPartner` takes a `cancelFailureRate` (from
  `SUPPLIER_CANCEL_FAILURE_RATE`), which defaults to the existing failure rate,
  so `SUPPLIER_FAILURE_RATE` alone still drives both calls. With
  `LEDGER_FAILURE_RATE=1 SUPPLIER_CANCEL_FAILURE_RATE=1` a booking fails at
  `ledger.commit`, the `supplier.cancel` compensation fails, and the reconciler
  logs `1 new divergence(s)`. `docker-compose.yml` passes both knobs and
  `RECONCILER_INTERVAL_MS` through from the shell, and blank values count as
  unset in the ledger and supplier. How-to 3, `docs/integration.md` §5 (which
  also showed a made-up reconciler log line), `docs/api.md`,
  `docs/architecture.md` and the README are updated with output from a real run.

### Fixed (2026-11-09)
- **The overview screenshot shows a request the gateway accepts.** It still
  showed `{"customerId":"c1","skuId":"sku-1","amount":100}`, which the gateway
  answers with `400 sku must be a non-empty string`, a made-up response with
  `"status": "confirmed"` (the gateway returns `booked` or `failed`) and test
  counts from June. `scripts/screenshot.mjs` now shows the README quick-start
  request and a shortened response from a real local run, runs the Jest suite
  first and puts its real counts in the image (stopping if a test fails), keeps
  the `\` line continuations in the curl command, uses `docker-compose up` like
  the README, and uses Playwright's own Chromium unless
  `PLAYWRIGHT_CHROMIUM_PATH` is set (the old default was a Linux-only path).
  `docs/screenshots/signalman-overview.png` is regenerated; the trace-anatomy
  image is unchanged.
- **New test: documented requests match the running stack.**
  `services/gateway/src/bookings/documented-requests.spec.ts` reads the README,
  `docs/*.md`, `docker-compose.yml` and the screenshot script, runs every
  documented `POST /bookings` body through the gateway's `parseBookingRequest`,
  checks that every `curl`/`grpcurl` body names a seeded SKU, and checks that
  the overview shows the README quick start. On main's files it fails 4 of 26
  cases. The inventory seed moves to `services/inventory/src/holds/demo-stock.ts`
  so the test can import it, and `docs/integration.md`'s Inventory `Hold`
  example books `seat-economy` instead of the unseeded `SKU-A` (which was
  refused with `insufficient_stock`).

### Fixed (2026-11-08)
- **The README quick start works as written.** Its booking request sent
  `skuId`, `quantity` and `customerId`, which the gateway rejects with
  `400 sku must be a non-empty string`; it now sends
  `{"sku":"seat-economy","qty":1,"amount":4200,"currency":"USD"}` and says which
  SKUs the inventory service is seeded with. The compensation recipe ran
  `docker-compose up -e SUPPLIER_FAILURE_RATE=1`, which Compose refuses
  (`unknown shorthand flag: 'e'`), and a shell variable never reached the
  container; `docker-compose.yml` now passes the six simulated-boundary
  variables (`PSP_*`, `SUPPLIER_*`) through with the services' own defaults, and
  the README, `docs/integration.md` and the compose header use
  `SUPPLIER_FAILURE_RATE=1 docker-compose up`. The docs' example SKU `"ECO"` is
  not seeded (bookings failed with `insufficient_stock`), so `docs/api.md`,
  `docs/index.md` and `docs/integration.md` now use `"seat-economy"`, and
  `docs/architecture.md`'s request shape matches the gateway.
- **README brought up to date with the code.** The Status line was a sentence
  fragment with old test counts (now 66 suites, 450 tests, 3 gated suites
  skipped). The service sections said the Postgres stores were still to come,
  though gateway, inventory, payments, supplier and ledger switch to them when
  `POSTGRES_URL` is set; the library sections said the same of
  `PostgresOutboxStore`, `PostgresInboxStore` and the JetStream adapter. The
  reconciler run notes said its gateway was the in-memory reference; it is the
  broker-backed gateway, which only sees events when every service shares NATS.
  A new Known limits section lists clock-ordered reconciliation, the stores that
  stay in memory, findings with no API, the need for NATS across processes, no
  Kafka adapter, no switch for inducing a divergence, and the simulated partners.
  `docs/index.md`'s divergence walkthrough is marked as not runnable yet, since
  no service reads the `LEDGER_FAILURE_RATE` it sets.

### Fixed (2026-10-06)
- **Reconciler no longer reports false divergences when events arrive out of
  order.** The outbox relay retries a failed publish after later rows have gone
  out, and a relay crash can redeliver an event, so the reconciler could see
  `supplier.confirmed` after the `supplier.cancelled` that followed it. Its
  projection took the last event to arrive, so a booking whose saga had unwound
  correctly was reported as a critical `supplier_confirmed_ledger_missing` (and a
  late `inventory.held` as an `orphaned_hold`). `BrokerMessage` gains an optional
  `occurredAt`, set by `toBrokerMessage` from the outbox record's staging time and
  carried over JetStream in the adapter-internal `Signalman-Occurred-At` header.
  The reconciler's projection now ignores an event older than the state it already
  holds for that source, and falls back to arrival order when `occurredAt` is
  missing. New tests: `delivery-order.spec.ts` (real relay, in-memory broker and
  reconciler, with a transient publish failure), projection ordering rules in
  `source-gateway.spec.ts` and `broker-gateway.spec.ts`, the header codec, and a
  gated JetStream round trip in `nats-broker.integration.spec.ts`.

### Documentation — 2026-06-30
- **App screenshots** (`docs/screenshots/`) — two Playwright-generated PNG screenshots
  added to the repository and linked in `README.md` above the Documentation table:
  `signalman-overview.png` shows the full service map, shared-library list, test-suite
  summary, and quick-start commands in a styled terminal window; `signalman-trace-anatomy.png`
  shows the annotated span tree for all three key scenarios (happy path, compensation
  unwind, reconciler divergence finding with span link). Generated by
  `scripts/screenshot.mjs` using Playwright/Chromium.

### Documentation — 2026-06-30
- **Usage/how-to guides, `docs/` index, and final `README.md` pass** — `docs/index.md`
  is added as the documentation hub: a table linking to all three existing documents
  (api.md, architecture.md, integration.md), four self-contained how-to guides
  (trigger a booking and trace it; force a compensation; induce a reconciler divergence;
  run without Docker), a key-concepts table pointing into the architecture dossier, and
  instructions for running the default and gated integration test suites. `README.md`
  gains a "Documentation" table near the top that links to `docs/index.md` and all
  three docs/ files so newcomers land on the right page, a callout in "Getting started"
  pointing to the integration guide and docs index for step-by-step walkthroughs, and
  an expanded "Development" section referencing the gated tests and linking back to the
  docs. Marks documentation item (e) done — the documentation phase is complete.

### Documentation — 2026-06-30
- **Integration guide** (`docs/integration.md`) — complete guide for standing the system up and integrating against it: prerequisites and the one-command `docker-compose up` workflow; how to trigger a booking, read back its status, and browse the connected trace in Grafana Tempo; how to force a compensation path via supplier failure injection and read the compensation spans; how to induce and observe a reconciler divergence finding via span links; calling the gateway HTTP API from external code (with W3C trace-context propagation); calling every gRPC surface directly with `grpcurl` examples; running all eight services locally without Docker; per-library reuse recipes for all seven `@signalman/*` libraries (`otel`, `logging`, `interceptor`, `outbox`, `inbox`, `broker` — including Postgres-backed variants and env-driven transport selection); and a complete per-service environment variable reference. Marks documentation item (d) done.

### Documentation — 2026-06-30
- **Architecture dossier** (`docs/architecture.md`) — comprehensive nine-section dossier covering: system overview and one-liner motivation; full component map with ASCII diagrams and monorepo layout; data and control flow for the happy-path booking saga, the compensation unwind path, the async outbox→broker→inbox event pipeline (with subject routing table), and the reconciliation pass; per-library deep-dives for `@signalman/{otel,propagation,logging,interceptor,outbox,inbox,broker}`; per-service descriptions for all eight services with transport, responsibilities, gRPC surface, external boundaries, outbox events, and datastore notes; the full observability pipeline (trace propagation across gRPC, broker, and external hops; RED metrics and per-step SLO dashboards; trace-correlated structured logging); seven key design decisions with rationale (orchestrated saga, hexagonal ports, transactional outbox, idempotency at the legs, fan-out span links, settle-grace window, external calls outside the transaction); external dependencies table; and a spec-to-code traceability matrix. Marks documentation item (c) done.

### Documentation — 2026-06-30
- **API reference** (`docs/api.md`) — complete reference for all three integration surfaces: the HTTP API (gateway `POST /bookings`, `GET /bookings/:id`, `GET /health` with full request/response field tables and error catalogue), all five internal gRPC services (`Coordinator.Book`, `Inventory.Hold`/`Release`, `Payments.Authorize`/`Capture`/`Void`, `Supplier.Confirm`/`Cancel`, `Ledger.Commit`/`Reverse`) with every request and reply field annotated, the async event catalogue (nine subjects across four producing services with payload fields and fan-out consumer notes), and a per-service environment-variable reference covering simulation knobs (`PSP_LATENCY_MS`, `SUPPLIER_FAILURE_RATE`, etc.), Postgres, broker, and OTel configuration. Marks documentation item (b) done.

### Documentation — 2026-06-30
- **TSDoc package-level comments on all library barrel files** — each `index.ts`
  in `libs/otel`, `libs/propagation`, `libs/logging`, `libs/interceptor`,
  `libs/outbox`, `libs/inbox`, and `libs/broker` now carries a
  `@packageDocumentation` block summarising the library's purpose and its key
  public exports. All other public modules, classes, functions, and types were
  already documented in previous increments. Marks documentation item (a) done.

### Added — 2026-06-30
- **Messaging semantic conventions verification** (M3 complete) — the async-event
  hop test (`libs/broker/src/trace-continuity.spec.ts`) now explicitly asserts
  the OTel messaging semconv attributes on every publish and consume span:
  `messaging.operation.name` (`'publish'` on the PRODUCER, `'process'` on the
  CONSUMER), `messaging.destination.name` (the event subject, e.g.
  `'ledger.committed'`), `messaging.message.id` (the outbox record id, the dedup
  key), and `messaging.system` (the transport, e.g. `'memory'` or `'nats'`). This
  closes the spec's quality-checklist item "Spans align to the OTel RPC and
  messaging semantic conventions (verified against current semconv)" — gRPC spans
  were already covered by `libs/interceptor/src/operation.spec.ts`
  (`rpc.system`/`rpc.service`/`rpc.method`). M3 is now fully done: trace
  propagation across gRPC, async broker events, and external hops is wired and
  verified; fan-out spans carry links; all span attributes match current semconv.

### Added — 2026-06-30
- **Postgres booking store for the gateway** — `PostgresBookingStore` persists
  booking outcomes in a `gateway.bookings` table (booking id, status, request
  fields, trace id, recorded-at, and all optional saga-reference and failure
  fields as nullable columns). The `BookingModule` now activates it when
  `POSTGRES_URL` is set and falls back to the in-memory reference otherwise,
  following the same env-driven selection pattern as the four saga legs
  (inventory, payments, supplier, ledger). Writes are last-wins on the primary
  key so a retried `POST /bookings` overwrites the previous outcome. A gated
  integration test (`pg-booking-store.integration.spec.ts`, skipped by default,
  run with `POSTGRES_TEST_URL`) covers save-and-retrieve for both `booked` and
  `failed` records, unknown-id lookups, and the last-wins overwrite semantics.
  Completes the Postgres datastore layer across all services in the docker-compose
  stack.

### Added — 2026-06-30
- **Postgres wiring for payments, supplier, and ledger** — the three remaining
  event-producing services now activate Postgres-backed stores when `POSTGRES_URL`
  is set, completing the datastore layer for all saga legs. Each service gains a
  dedicated Postgres repository (`PostgresPaymentRepository`,
  `PostgresConfirmationRepository`, `PostgresLedgerRepository`) that upserts its
  domain row in the service's own schema (`payments`, `supplier`, `ledger`) and
  accepts a `PgUnitOfWork` so the domain write and its outbox row share one
  database `BEGIN … COMMIT`. The services (`PaymentsService`, `SupplierService`,
  `LedgerService`) gain an injectable `transact` option (defaulting to the
  in-memory `runInTransaction`) so existing unit tests run unchanged and the
  module swaps in `runInPgTransaction` when Postgres is configured. All three
  modules follow the same env-driven selection pattern as the inventory leg: when
  `POSTGRES_URL` is absent the in-memory references stand in, keeping the test
  suite and single-process demos infrastructure-free; when set, `ensureSchema`
  creates the tables on first boot. The `PostgresOutboxStore` is activated for all
  three services in the same conditional, so the full outbox lifecycle (staging,
  `SKIP LOCKED` claiming, publish marking, dead-lettering) runs against Postgres
  in the docker-compose stack.

### Added — 2026-06-30
- **Postgres datastore layer** — the spec's "Postgres per service" requirement
  now has a complete implementation path. `libs/outbox` gains `PostgresOutboxStore`
  (full outbox lifecycle — staging, `SELECT … FOR UPDATE SKIP LOCKED` claiming,
  publish marking, dead-lettering — against a `{schema}.outbox_events` table) and
  the `PgUnitOfWork`/`runInPgTransaction` primitives that replace `runInTransaction`
  when a real database is in play, so a service's business-state write and its
  outbox row share one `BEGIN … COMMIT`. `libs/inbox` gains `PostgresInboxStore`
  (`INSERT … ON CONFLICT DO NOTHING` dedup marker committed in the same transaction
  as the handler's side effects — race-free under concurrent redelivery).
  `services/inventory` is the first fully Postgres-wired leg: when `POSTGRES_URL`
  is set it activates `PostgresHoldRepository` (with `SELECT … FOR UPDATE` oversell
  guard) and `PostgresOutboxStore` behind the same `HOLD_REPOSITORY`/`OUTBOX_STORE`
  tokens, using `runInPgTransaction` as the injected `transact` function so the
  hold write and the outbox row remain atomic. Both Postgres stores are verified in
  a gated integration test suite (`pg-store.integration.spec.ts`, skipped by
  default, run with `POSTGRES_TEST_URL` set) covering atomicity, rollback, publish
  lifecycle, and `SKIP LOCKED` double-claim prevention. The docker-compose stack
  adds a `postgres:16-alpine` service (single instance, `signalman` database,
  per-service schemas) with `POSTGRES_URL` propagated to every application
  container and a `postgres` health check as a dependency gate.

### Added — 2026-06-30
- **Per-step SLOs in Grafana** (M7) — the "Booking saga — per-step SLOs" section is now wired
  in the Grafana dashboard (`docker/grafana/dashboards/signalman.json`). Fourteen stat panels cover
  every forward step of the booking saga — gateway, coordinator, inventory hold, payments authorize,
  supplier confirm, payments capture, and ledger commit — with one **p99-latency** panel and one
  **error-rate** panel per step. Each panel renders green / yellow / red against a step-specific
  threshold (e.g. gateway p99 < 2 s, ledger commit p99 < 100 ms, supplier error budget < 10 %
  given its deliberately-flaky external boundary). Panels read from the Prometheus exporter that
  the OTel Collector already exposes; the Tempo datasource is linked for exemplar trace-ID
  navigation so a metric point jumps straight to the originating booking trace. The existing RED
  summary row and per-service row are unchanged; the trace explorer is preserved at the bottom.
  Completes M7 (metrics + logs).

### Added — 2026-06-30
- **Fan-out span links** (M3) — `IdempotentConsumer` gains a `fanOut: boolean`
  option that, when `true`, opens a new root trace for each delivery and carries
  a span link back to the PRODUCER span instead of creating a child span. This
  is the correct OTel fan-out tracing pattern: each consumer's trace is
  independent (different traceId) but navigable to the source event via the link.
  `BookingNotificationConsumer` is marked `fanOut: true` because both the notifier
  and the reconciler subscribe to `ledger.*`, making every `ledger.committed`
  delivery a fan-out. Two new test assertions cover the shape: the
  `trace-continuity.spec.ts` fan-out case (two consumers, each gets a distinct
  root trace with one link to the producer's spanId) and the notifier consumer
  tracing test (consume span has no parent, has one link, provider hop is on the
  consume trace not the publish trace).

### Added — 2026-06-29
- **Reconciler broker-backed SourceOfTruthGateway** (M6) — the reconciler now
  receives real source-of-truth events from the producing services rather than
  relying on pre-seeded in-memory data. `BrokerSourceOfTruthGateway` subscribes to
  `inventory.*`, `supplier.*`, and `ledger.*` via a `BrokerSubscriptionHost` (broker
  chosen via `createBrokerFromEnv` — in-memory by default, NATS when `BROKER=nats`)
  and projects each delivery into a per-booking cross-source snapshot. A
  settle-grace window (`RECONCILER_SETTLE_GRACE_MS`, default 5 s) filters out
  bookings whose last source event is too recent, so a still-in-flight booking whose
  saga steps are still arriving is never mistaken for a divergence — only bookings
  whose events have gone quiet are eligible for reconciliation. The `ReconcilerModule`
  is updated to register the concrete `BrokerSourceOfTruthGateway` (the subscription
  host injects it directly to call `.handler()`), forward it behind the existing
  `SOURCE_OF_TRUTH_GATEWAY` interface token (the reconciler service depends on the
  interface, not the concrete type), and start the broker subscription on application
  bootstrap. This closes the last gap in M6: the spec's payoff — detecting a
  `supplier_confirmed_ledger_missing` divergence induced via real broker events — now
  works end to end in the running stack. Unit-tested across all six event subjects
  (inventory/supplier/ledger, both directions), the settle-grace window logic
  (including reset on new event, clock boundary, and zero-grace variants), and trace
  context pass-through; a module-level wiring test drives events for all three subject
  families off a shared in-memory broker and proves the reconciler can detect the
  headline divergence from broker-fed state.

### Added — 2026-06-29
- **One-command docker-compose stack** (M0) — `docker-compose up` brings the full
  demo online: NATS JetStream (broker), OTel Collector (OTLP/HTTP + gRPC receiver,
  Prometheus exporter for RED metrics, OTLP→Tempo export for traces), Grafana Tempo
  (trace backend), Grafana (pre-provisioned Tempo + Prometheus datasources and a
  Signalman booking dashboard at `localhost:3001`), and all eight application services
  wired together. A single `Dockerfile` builds any service from the monorepo via a
  `SERVICE_NAME` env var; docker-compose uses the same image for every service,
  setting the variable per container. Services receive `BROKER=nats`/`NATS_URL` so
  all outbox relays and broker consumers use the shared JetStream broker, and
  `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318` so every span and metric
  flows through the collector to Tempo and Prometheus. The gateway HTTP surface is
  exposed at `localhost:3000`; `curl -X POST http://localhost:3000/bookings` triggers
  a full saga and produces a connected trace visible in the Grafana Explore view.

### Added — 2026-06-29
- **Notifier broker subscription** — the consuming side of the broker is now wired
  in a service, the mirror of the producing legs' outbox relay. `@signalman/broker`
  adds `BrokerSubscriptionHost`, the consume-side sibling of `OutboxRelayHost`: it
  owns a set of subscriptions over a `MessageBroker`, **establishing them on
  `onApplicationBootstrap`** and on `onApplicationShutdown` **dropping them and
  closing the transport**. Those method names match NestJS's lifecycle interfaces
  structurally, so the library stays framework-agnostic while a service registers
  the host as a provider and Nest drives it; the host owns subscription *lifecycle*,
  not consume *semantics*, so each handler is an ordinary broker handler (a throw
  NACKs the message). The **notifier registers it**, behind a `MESSAGE_BROKER` token
  (broker chosen via `createBrokerFromEnv`) and with shutdown hooks enabled,
  subscribing its `BookingNotificationConsumer` to `ledger.committed`; a small
  `subscription.ts` seam bridges a delivered `BrokerMessage` to the consumer's
  `DeliveredEvent` and lets a provider outage propagate so the broker redelivers. So
  a booking's terminal `ledger.committed` event now actually drives the customer
  notification in a running service — closing the saga's `… -> notify` tail end to
  end over the broker (in-process under the in-memory default, cross-service under
  `BROKER=nats`) rather than only in unit tests. Covered by `BrokerSubscriptionHost`
  lifecycle tests (subscribe/unsubscribe/close, idempotent start, NACK redelivery),
  the bridge/handler unit tests (mapping + NACK propagation), and a module-level
  wiring test that drives a real `ledger.committed` event — and a redelivery of it —
  through the registered host onto a shared broker, asserting the customer is told
  exactly once; the notifier is verified to boot subscribed. The reconciler's
  consuming side (a broker-backed `SourceOfTruthGateway`) is the remaining
  subscription, landing with the reconciler's source gateway.
- **Per-service outbox relay wiring** — the producing services now actually drain
  their outbox onto a broker, closing the gap where every leg *staged* events but
  nothing published them. Two new pieces in `@signalman/broker` make it uniform:
  `createBrokerFromEnv` selects the transport from the environment — the in-memory
  reference by default (so the unit suite and a single-process demo need no
  infrastructure), the NATS JetStream adapter when `BROKER=nats` (servers from
  `NATS_URL`/`NATS_SERVERS`) — returning the broker, its `kind` (also the
  `messaging.system` span attribute), and a `close` for teardown; an unrecognised
  value fails fast. `OutboxRelayHost` owns the relay lifecycle: it composes an
  `OutboxRelay` over the service's `OutboxStore` and a `BrokerPublisher` on that
  broker, starts polling on application bootstrap, and on shutdown stops, flushes
  once, and closes the transport. Its `onApplicationBootstrap`/
  `onApplicationShutdown` methods match NestJS's lifecycle interfaces structurally,
  so the library stays framework-agnostic while a service registers the host as a
  provider and Nest drives it. All four producing legs — `inventory`, `payments`,
  `supplier`, `ledger` — register the host behind a `MESSAGE_BROKER` token and
  enable shutdown hooks, so their staged `inventory.*`/`payment.*`/`supplier.*`/
  `ledger.*` events now flow to the broker on the trace they were born under. The
  relay mechanics (and trace continuity through the publish) carry their own
  coverage in `@signalman/broker`; this increment adds unit tests for the env
  selection and the host lifecycle, plus a module-level test that drives a real
  `inventory.held` event from the wired `InventoryService` through the registered
  host onto a shared broker. The consuming-side subscriptions (notifier,
  reconciler) and the Postgres-backed outbox store land next, behind the same
  tokens.

### Changed — 2026-06-29
- **Transactional staging across every producing leg** — the dual-write window is
  now closed in all four event-producing services, not just the ledger. The
  inventory (`hold`/`release`), payments (`authorize`/`capture`/`void`), and
  supplier (`confirm`/`cancel`) legs each wrap their business-state write and the
  outbox `add` it accompanies in `runInTransaction`, threading one `UnitOfWork`
  through both so they **commit together or not at all** — closing M2's
  "transactional staging" item, which the ledger leg opened. Each leg repository's
  write method (`HoldRepository.commitHold`/`commitRelease`,
  `PaymentRepository.commit`, `ConfirmationRepository.commit`) now takes the
  optional unit of work and defers its in-memory mutation into it, so the state
  change lands atomically with the event in the reference rather than "in Postgres
  later." Two subtleties are preserved: inventory's oversell guard stays **eager**
  (a would-oversell write throws before anything is enlisted, rolling the whole
  unit of work back), and the external calls that **cannot** roll back — the
  payments PSP and the supplier partner — run **before** the transaction, so a
  rollback never strands a charged PSP or a confirmed partner without its recorded
  state (a retry replays them idempotently). Each leg's service test pins the
  guarantee directly: when the outbox `add` throws, the state change rolls back
  with it — no state without its event, no event without its state.

### Added — 2026-06-29
- `@signalman/outbox`: **transactional staging** — the "transactional" in
  transactional outbox. `runInTransaction` threads a `UnitOfWork` through a
  service's business-state write and the outbox `add` it accompanies so the two
  **commit together or not at all**, closing the dual-write window in the
  in-memory reference rather than deferring it to "Postgres later":
  `InMemoryOutboxStore.add(record, tx?)` and the `OutboxStore` contract now take
  the unit of work, and the **ledger** leg is the first adopter (its
  `commit`/`reverse` paths wrap the entry write and its event in one
  transaction). Proven under crash (`durability.spec.ts`, M2 / definition-of-done
  #3): a staging transaction that rolls back leaves **no outbox row** so no
  phantom event publishes; a committed row is still published when the relay
  **crashes mid-publish** (the lease expires and a restarted relay re-claims it)
  so **no event is lost**; and a crash **between the broker accepting an event
  and the relay recording it** re-delivers rather than drops — the at-least-once
  duplicate the idempotent inbox absorbs.
- `services/gateway`: the public **HTTP entry point** — where a booking, and its
  trace, begins. The gateway was a bare health probe; it now serves the booking
  surface the spec calls for. `POST /bookings` validates the request, mints a
  booking id when the caller omits one, and drives the saga by calling
  `Coordinator.Book` over gRPC, then records and returns the outcome; a business
  failure is a `201` with `status: "failed"` (the attempt is a real, recorded
  thing), a malformed body a `400`, and a coordinator outage a `502` (the gateway
  is up, its downstream is not). `GET /bookings/:id` is the thin **status
  endpoint** that reads the recorded outcome back, carrying the booking's
  `traceId` so an operator can jump straight to its trace. Telemetry now starts at
  boot and `ObservabilityModule` wraps every request, so the `POST /bookings`
  SERVER span is the **root** of the booking trace — its true origin. The
  coordinator client opens a CLIENT child span and injects the W3C `traceparent`
  into the gRPC metadata (the same `callWithTrace`/`injectTraceMetadata` seam the
  coordinator uses for its legs), so the coordinator's SERVER span **continues**
  from the gateway: the gateway → coordinator hop of "one booking is one connected
  trace" (M3), the hop above the coordinator → leg hops already wired. Hexagonal
  like the coordinator — the booking service depends on a `CoordinatorPort` and a
  `BookingStore`, so it is unit-tested against fakes and an in-memory store
  (Postgres-backed later behind the same token). Verified end to end: unit tests
  for the validation, the request→command→record mapping, and the CLIENT-span
  trace continuity (parent lineage + injected `traceparent` asserted against an
  in-memory exporter); a supertest pass over the live HTTP routes (`201`/`400`/
  `404`/`502`); and a booted process answering `GET /health`, `POST /bookings`,
  and `GET /bookings/:id`. The Postgres-backed booking store lands with the
  datastore milestone.
- `libs/broker`: the **NATS JetStream adapter** (`NatsBroker`) — the first *real*
  transport behind the `MessageBroker` boundary, the production sibling of the
  in-memory reference, and the start of M0's "broker transport" work. It maps the
  reference semantics onto JetStream primitives so a service swaps it in behind
  the same DI token: a publish lands in a durable **stream** (the event survives a
  broker restart, the durability the outbox assumes on the other side); subject
  matching is JetStream's own NATS wildcards; **fan-out** is an *ephemeral* push
  consumer per subscriber (each gets its own copy) while a **queue group** is a
  shared *durable* consumer its members load-balance; and delivery is
  **at-least-once** — the handler resolving `ack()`s, throwing `nak()`s for
  redelivery up to `maxDeliver`, after which the message is `term()`-inated and
  surfaced to `onDeadLetter`, the same attempt budget and dead-letter seam the
  reference models. A pure header codec (`encodeNatsHeaders`/`decodeNatsHeaders`)
  round-trips the trace-carrying `BrokerHeaders` and the message id across the
  wire (stripping NATS- and adapter-internal headers from the consumer's view),
  so the booking trace continues through the broker. `NatsBroker.create` adapts an
  existing connection; `NatsBroker.connect` owns one and provisions the stream
  idempotently; `whenReady()` closes the subscribe start-up race; `close()` drains
  and tears down. Verified **end to end against a live JetStream server** by a
  gated integration test (`nats-broker.integration.spec.ts` — runs only with
  `NATS_TEST_URL` set, skipped by the default `npm test` and in CI so the suite
  stays green without a broker): fan-out, queue-group load-balancing, NACK
  redelivery, dead-letter after `maxDeliver`, and **the spec's headline async
  half** — a staged outbox event drained by the relay through JetStream and
  consumed by the idempotent inbox keeps the saga step → PRODUCER publish →
  CONSUMER consume spans on **one connected trace**, now with NATS in the middle
  rather than the in-memory broker. The pure header codec and durable-name
  derivation carry unit coverage in the default suite.
- `libs/broker`: the broker boundary that **closes the async-event hop** — the
  transport between the transactional outbox and the idempotent inbox, and the
  async half of the headline "one booking = one trace" (M3). `MessageBroker` is
  the transport-agnostic surface (`publish` a message on its subject, `subscribe`
  a handler to subject patterns), so the rest of the system depends on "a broker"
  rather than on NATS or Kafka. `InMemoryBroker` is the reference implementation,
  modelling the semantics a real broker gives the system: **subject matching**
  with NATS wildcards (`subjectMatches` — `*` for one token, `>` for the tail),
  **fan-out** so every matching subscription gets its own copy (with **queue
  groups** to load-balance a subject across members instead), and
  **at-least-once delivery** — a handler that throws (NACK) is redelivered up to
  `maxDeliver` attempts, then dead-lettered. Delivery is async and decoupled from
  publish; `drain()` awaits quiescence for deterministic tests and graceful
  shutdown. Two thin adapters wire it to the libraries either side:
  `BrokerPublisher` implements the outbox relay's `Publisher` over a broker
  (`toBrokerMessage` maps a record's `eventType` to the subject and preserves the
  trace-carrying headers), and `toConsumedMessage` turns a delivered
  `BrokerMessage` into the inbox's `ConsumedMessage` — so a service composes
  outbox → relay → broker → inbox in one subscription, turning at-least-once
  delivery plus inbox dedup into effectively-once processing. A cross-library
  integration test (`trace-continuity.spec.ts`) wires the whole hop end to end
  and asserts the saga-step span, the relay's **PRODUCER** publish span, and the
  inbox's **CONSUMER** consume span share **one connected trace** with correct
  lineage (publish parented to the step, consume parented to publish), and that
  the hop is redelivery-safe (a duplicate is processed once; a NACK is
  redelivered and reprocessed). The NATS-backed transport swaps in behind the
  same `MessageBroker` boundary with the docker stack.
- Trace propagation across the synchronous gRPC hops (M3, the headline's
  synchronous half): a booking now stays **one connected trace** as the
  coordinator drives the legs over gRPC. The coordinator's leg clients open a
  **CLIENT span** per RPC and inject the W3C `traceparent` into the request
  metadata (`callWithTrace` / `injectTraceMetadata` in
  `services/coordinator/src/grpc/leg-clients.ts`, following the OTel RPC
  semantic conventions), and `@signalman/interceptor` lifts that context on the
  SERVER side (`resolveParentContext`) so each leg's handler span **continues**
  the caller's trace instead of starting an orphan. HTTP at the gateway and any
  non-RPC handler carry no upstream parent, so their spans remain trace roots.
  Verified round-trip end to end in unit tests — client inject → server extract
  → same `traceId` with the CLIENT span as the remote parent — plus CLIENT-span
  shape, error marking, and the SERVER-side continuation. The async-event hop
  (outbox PRODUCER → broker → inbox CONSUMER) folds onto the same trace with the
  broker milestone.

### Added — 2026-06-29
- `services/reconciler`: the periodic comparison of the sources of truth (M6) —
  the spec's payoff, catching silent **divergence** between the systems that each
  own part of a booking's truth. Like the notifier it has no synchronous surface;
  a `ReconciliationScheduler` runs `ReconcilerService.runOnce` on an interval
  (`RECONCILER_INTERVAL_MS`, default 30s) and survives a failed pass so the
  backstop keeps running when something else is going wrong. Each pass pulls every
  *settled* booking from a `SourceOfTruthGateway` as a cross-source snapshot and
  runs the pure `detectDivergences` engine over it — three invariants:
  `supplier_confirmed_ledger_missing` (the partner confirmed a booking with no
  committed financial record — the headline case), `ledger_committed_supplier_unconfirmed`
  (money posted for a booking the partner is not holding), and `orphaned_hold`
  (inventory still held for a booking that did not complete). Each new
  disagreement becomes a `DivergenceFinding`, **idempotent per `(bookingId, kind)`**
  so a recurring drift is recorded once, not once per pass. Every finding is
  **linked back to the booking trace**: the pass runs under a `reconcile.pass`
  span, and each new finding opens a `reconcile.divergence` span carrying a **span
  link** to the originating booking's trace context (and stamps the finding's
  `traceId`), so a divergence is navigable straight to the trace that explains it
  even though the reconciler runs out-of-band on its own trace. Keeping liveness
  in the gateway lets the comparison stay a pure function of the snapshot. It boots
  as a standalone Nest application context and is unit-tested end to end —
  detection across all invariants, cross-pass idempotency, trace-linked finding
  spans, and pass-error handling. The broker/Postgres-backed gateway (subscribing
  to `inventory.*`/`supplier.*`/`ledger.*`) and findings store land with later
  milestones, behind the same DI tokens.
- `services/notifier`: the async **tail** of the saga — the `… -> notify` step,
  and the first real consumer of `@signalman/inbox`. Unlike the four legs the
  notifier is not a synchronous gRPC participant; it is a pure **event consumer**
  that reacts to a booking's terminal `ledger.committed` event off the broker and
  tells the customer. A `BookingNotificationConsumer` wraps the
  `IdempotentConsumer` (dedup namespace `notifier`): it continues the booking's
  trace — the consume span is a CONSUMER child of the publisher's span, so the
  notification lands on the *same* trace — and dedups by message id, turning
  at-least-once delivery into effectively-once processing. A `NotifierService`
  does the work **idempotently per booking** (notified at most once), so a second
  message about the same booking sends nothing twice. Behind it sits a **simulated
  notification provider** (`SimulatedNotificationChannel`) — another external
  boundary with controllable latency/failure (`NOTIFIER_LATENCY_MS`,
  `NOTIFIER_FAILURE_RATE`), every send a **CLIENT span** on the booking trace; a
  provider **outage** propagates so the consumer NACKs and the broker redelivers,
  recording nothing so the redelivery genuinely retries. Being terminal, the
  notifier keeps a notification source-of-truth record (a fourth thing the
  reconciler can check) but stages no outbox event. It boots as a standalone Nest
  application context (no synchronous surface) and is unit-tested end to end —
  process-once, redelivery, two-layer dedup, trace continuation with the provider
  hop nested under the consume span, and NACK-on-outage. The Postgres-backed
  notification/inbox stores and the broker subscription that feeds the consumer
  land with later milestones.

### Added — 2026-06-28
- `services/coordinator`: the saga orchestrator — the coordinating heart of the
  system, and the happy-path booking end to end (M1). A NestJS gRPC microservice
  serves the `Coordinator` contract (`Book`, `proto/coordinator.proto`); a single
  `Book` drives the booking through five legs in order — `inventory.hold →
  payments.authorize → supplier.confirm → payments.capture → ledger.commit` — and
  returns either every leg's truth handle or the step that stopped the saga, its
  reason, and whether the completed steps were unwound. On any **rejection** (a
  leg's business "no", returned as data) or **outage** (a thrown error) the saga
  runs the completed steps' **compensations in reverse** (`supplier.cancel →
  payments.void → inventory.release`), best-effort over the idempotent leg
  compensations so a partial unwind still completes (M4 in shape). Idempotency is
  delegated to the legs (every downstream command is keyed by `booking_id`), so a
  retried `Book` replays the saga without double-booking. Every forward step and
  compensation runs in its own span under the `Book` SERVER span — a rejection
  annotates its span with the outcome and reason, an outage marks it errored, and
  a compensation span is flagged. The orchestrator depends only on four leg
  **ports**, so it is unit-tested against in-memory fakes; in production those
  ports are gRPC client adapters dialling the real services (`INVENTORY_GRPC_URL`,
  `PAYMENTS_GRPC_URL`, `SUPPLIER_GRPC_URL`, `LEDGER_GRPC_URL`). The service boots
  as a standalone gRPC microservice with telemetry started first, and the whole
  booking — happy path and a first-step rejection — is verified end to end against
  all four live leg services over gRPC.
- `services/ledger`: the fourth saga participant — the financial-record source of
  truth, the `capture + commit to ledger` leg of the booking saga. A NestJS gRPC
  microservice serves the `Ledger` contract (`Commit`/`Reverse`,
  `proto/ledger.proto`) and owns the record of what actually happened
  financially. `Commit` posts the booking's money and is idempotent per booking
  (a retry returns the standing entry; a non-positive amount is reported as data
  with a reason), and `Reverse` — the saga compensation — is an idempotent no-op
  once already reversed or absent. Unlike the inventory, payments, and supplier
  legs the ledger wraps **no external boundary**: it is our own authoritative
  record, so a commit has no outage path, only the business rejection. The
  `uint64 amount` field is decoded as a JS number at the gRPC boundary
  (`loader: { longs: Number }`) so the posted amount and its event payloads are
  plain numbers — what the reconciler later compares against the other sources of
  truth. Each state change stages a `ledger.committed`/`.reversed` event through
  `@signalman/outbox`, and every gRPC handler is wrapped in
  `@signalman/interceptor`'s SERVER span. In-memory ledger and outbox stores stand
  in until the Postgres-backed stores land; the service boots as a standalone gRPC
  microservice with telemetry started first, verified end to end with a real gRPC
  client.

### Added — 2026-06-28
- `services/supplier`: the third saga participant — the partner source of truth,
  the confirmation leg of the booking saga. A NestJS gRPC microservice serves the
  `Supplier` contract (`Confirm`/`Cancel`, `proto/supplier.proto`) and owns
  partner confirmations. `Confirm` is idempotent per booking (a retry returns the
  standing confirmation; a partner rejection is reported as data with a reason),
  and `Cancel` — the saga compensation — is an idempotent no-op once already
  cancelled or absent. Behind it sits a **simulated external partner**
  (`SimulatedSupplierPartner`) — the source of truth the spec calls *deliberately
  slow and flaky*, where divergence is born — with controllable latency and
  reject/failure injection (`SUPPLIER_LATENCY_MS`, `SUPPLIER_REJECT_RATE`,
  `SUPPLIER_FAILURE_RATE`, defaulting slower/flakier than the PSP); every partner
  call is a CLIENT span (the external boundary hop), and the service distinguishes
  a rejection (returned data) from a partner outage (a thrown error that errors
  the gRPC span so the hop is observable). Each state change stages a
  `supplier.confirmed`/`.cancelled` event through `@signalman/outbox`, and every
  gRPC handler is wrapped in `@signalman/interceptor`'s SERVER span. In-memory
  confirmation and outbox stores stand in until the Postgres-backed stores land;
  the service boots as a standalone gRPC microservice with telemetry started
  first, verified end to end with a real gRPC client.

### Added — 2026-06-28
- `services/payments`: the second saga participant — the payments source of
  truth, the money leg of the booking saga. A NestJS gRPC microservice serves
  the `Payments` contract (`Authorize`/`Capture`/`Void`, `proto/payments.proto`)
  and owns authorizations and captures. `Authorize` is idempotent per booking (a
  retry returns the standing authorization; a PSP decline is reported as data
  with a reason), `Capture` is the idempotent money-taking step, and `Void` —
  the saga compensation — is an idempotent no-op once already voided or absent.
  Behind it sits a **simulated PSP** (`SimulatedPsp`) — the external source of
  truth the spec calls out as where divergence is born — with controllable
  latency and decline/failure injection (`PSP_LATENCY_MS`, `PSP_DECLINE_RATE`,
  `PSP_FAILURE_RATE`); every PSP call is a CLIENT span (the external boundary
  hop), and the service distinguishes a decline (returned data) from a PSP outage
  (a thrown error that errors the gRPC span so the hop is observable). Each state
  change stages a `payment.authorized`/`.captured`/`.voided` event through
  `@signalman/outbox`, and every gRPC handler is wrapped in
  `@signalman/interceptor`'s SERVER span. In-memory payment and outbox stores
  stand in until the Postgres-backed stores land; the service boots as a
  standalone gRPC microservice with telemetry started first, verified end to end
  with a real gRPC client.

### Added — 2026-06-28
- `services/inventory`: the first downstream saga participant — the inventory
  source of truth. A NestJS gRPC microservice serves the `Inventory` contract
  (`Hold`/`Release`, `proto/inventory.proto`) and owns holds plus per-SKU
  availability. `Hold` is idempotent per booking (a retry returns the standing
  reservation rather than reserving twice; an over-capacity request is rejected
  with a reason), and `Release` — the saga compensation — is an idempotent no-op
  once a hold is already released or absent, so it can fire repeatedly without
  over-restoring stock. Each state change stages an `inventory.held` /
  `inventory.released` event through `@signalman/outbox`, and every gRPC handler
  is wrapped in `@signalman/interceptor`'s SERVER span (the inventory hop of the
  booking trace) so the staged events continue from it. In-memory hold and
  outbox stores stand in until the Postgres-backed stores land; the service
  boots as a standalone gRPC microservice with telemetry started first, verified
  end to end with a real gRPC client.

### Added — 2026-06-28
- `libs/inbox`: idempotent inbox — the dedup half of effectively-once delivery.
  `InboxStore.processOnce` is the atomic dedup primitive: it records a per-consumer
  marker in the **same transaction** as the handler's side effects, so a first
  delivery runs the handler and commits both together while a redelivery is
  skipped without re-running it. `InMemoryInboxStore` is the reference
  implementation — it claims synchronously (interleaved redeliveries cannot both
  run) and rolls the marker back when the handler throws, modelling
  `INSERT … ON CONFLICT DO NOTHING` plus the handler under one transaction.
  `IdempotentConsumer` wraps a broker handler: it extracts the upstream trace
  context and opens a CONSUMER span continuing the publish trace (so the consume
  span joins the same booking trace), skips redeliveries (tagged
  `signalman.inbox.duplicate` on the span rather than dropped silently), and
  records then rethrows handler errors so the caller can NACK. Dedup is namespaced
  per consumer so fan-out consumers each process a message once. Pairs with
  `libs/outbox` for effectively-once processing.

### Added — 2026-06-28
- `libs/outbox`: transactional outbox. `createOutboxRecord` stages an event into
  a durable record, capturing the active trace context into its headers, so a
  service can write its state and its outbox row in one local transaction and
  defeat the dual-write problem (no lost or phantom events). `OutboxStore` is the
  broker- and database-agnostic persistence contract; `InMemoryOutboxStore` is a
  reference implementation modelling leasing, back-off rescheduling, and
  dead-lettering. `OutboxRelay` drains the store and publishes each row under a
  PRODUCER span parented to the staged trace — re-injecting that span's context
  into the outgoing headers — so the saga step, publish hop, and consume span
  form one connected booking trace. Delivery is at-least-once (claim leasing with
  crash recovery) with capped exponential back-off, dead-lettering after a
  configurable attempt budget, and an overlap-safe polling scheduler.

### Added — 2026-06-28
- `libs/interceptor`: NestJS observability interceptor. Wraps every inbound
  handler in a SERVER span made active for the call (so child spans join the
  trace) and records RED metrics — a `signalman.operation.duration` histogram
  (rate via count, duration via distribution) and a `signalman.operation.errors`
  counter — tagged with low-cardinality `operation`/transport/`outcome`
  dimensions. Resolves HTTP and gRPC contexts onto the OTel RPC/HTTP semantic
  conventions, marks errored spans with `error.type` and a recorded exception,
  and ships an `ObservabilityModule.forRoot({ scope })` that wires it (globally
  by default) using the `@signalman/otel` tracer and meter.

### Added — 2026-06-28
- `libs/logging`: trace-correlated structured JSON logger. `createLogger`/
  `StructuredLogger` emit one JSON object per line carrying `timestamp`, `level`,
  `service`, and the active span's `trace_id`/`span_id`/`trace_flags`, so logs
  link back to the span (and booking) they were written under. Implements the
  NestJS `LoggerService` interface (drops into `app.useLogger`), supports
  `child()` bindings for per-unit-of-work context/fields, level thresholds, and
  defensive serialisation of `Error`/`bigint`/circular field values.

### Added — 2026-06-28
- `libs/otel`: OpenTelemetry SDK bootstrap for services — `startTelemetry`
  wires resource identity, OTLP/HTTP trace and metric exporters (resolved from
  the standard `OTEL_EXPORTER_OTLP_*` env vars, defaulting to the local
  Collector), and a managed start/flush lifecycle with graceful shutdown on
  `SIGTERM`/`SIGINT`. Includes `getTracer`/`getMeter` accessors.

### Changed — 2026-06-28
- Upgraded the OpenTelemetry stack to the 2.x line (`@opentelemetry/core` 2.x,
  `semantic-conventions` 1.41) for a single consistent SDK major.

### Added — 2026-06-28
- NestJS + TypeScript monorepo scaffold with strict TypeScript, Jest, ESLint
  (flat config), Prettier, and a GitHub Actions CI pipeline (lint → typecheck →
  build → test).
- `libs/propagation`: W3C trace-context inject/extract helpers that carry
  `traceparent`/`tracestate` across broker message headers, normalising
  string, string-array (NATS), and `Buffer` (Kafka) carrier shapes.
- `services/gateway`: HTTP entry point exposing a `/health` probe.
