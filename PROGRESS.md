# Progress

A living checklist tracking `signalman` against [`spec.md`](spec.md). Status
legend: ☐ not started, ◐ in progress, ☑ done.

## Implementation

Milestones are derived from the spec's milestone table. Each is broken into the
concrete slices needed to call it done.

### M0 — Scaffold ☑

- ☑ NestJS + TypeScript monorepo tooling (`nest-cli.json`, `tsconfig`, strict mode)
- ☑ Jest test runner wired to the monorepo path aliases
- ☑ ESLint (flat config) + Prettier
- ☑ CI workflow: install → lint → typecheck → build → test, plus an `image` job that builds the app image and starts each service from it
- ☑ `libs/propagation` — W3C trace-context inject/extract for broker headers
- ☑ `services/gateway` — the public **HTTP entry point**, the start of a booking
  and of its trace. Beyond the health probe it now serves the booking surface:
  `POST /bookings` validates the request, mints a booking id when absent, and
  drives the saga by calling `Coordinator.Book` over gRPC, recording the outcome;
  `GET /bookings/:id` is the thin status endpoint that reads the recorded outcome
  back (carrying the booking's `traceId` so an operator can jump to its trace).
  Telemetry starts at boot and `ObservabilityModule` wraps every request, so the
  `POST /bookings` SERVER span is the **root** of the booking trace; the
  coordinator client opens a CLIENT child span and injects the W3C `traceparent`
  into the gRPC metadata, so the coordinator continues from the gateway (the
  gateway → coordinator hop of M3). Hexagonal like the coordinator: the booking
  service depends on a `CoordinatorPort` and a `BookingStore`, unit-tested against
  fakes and an in-memory store (Postgres-backed later behind the same token), with
  the live HTTP surface verified end to end via supertest and a booted process
- ☑ All eight services scaffolded:
  - ☑ `inventory` — gRPC `Hold`/`Release` over NestJS microservices, holds +
    per-SKU availability domain, outbox-staged `inventory.held`/`.released`
    events, observability interceptor on every gRPC handler; boots as a
    standalone gRPC microservice and verified end to end with a real client
  - ☑ `payments` — gRPC `Authorize`/`Capture`/`Void` over NestJS microservices,
    payment source of truth wrapping a **simulated PSP** (controllable latency +
    decline/failure injection, each call a CLIENT span — the external boundary
    hop), outbox-staged `payment.authorized`/`.captured`/`.voided` events,
    observability interceptor on every gRPC handler; boots as a standalone gRPC
    microservice and verified end to end with a real client
  - ☑ `supplier` — gRPC `Confirm`/`Cancel` over NestJS microservices, the
    partner source of truth wrapping a **simulated external partner**
    (deliberately slow + flaky: controllable latency + reject/failure injection,
    each call a CLIENT span — the partner boundary hop), outbox-staged
    `supplier.confirmed`/`.cancelled` events, observability interceptor on every
    gRPC handler; boots as a standalone gRPC microservice and verified end to end
    with a real client
  - ☑ `ledger` — gRPC `Commit`/`Reverse` over NestJS microservices, the
    **internal** financial-record source of truth (no external boundary: a commit
    is a posting that always succeeds for a positive amount, a non-positive amount
    is rejected as data), outbox-staged `ledger.committed`/`.reversed` events,
    observability interceptor on every gRPC handler; decodes the `uint64 amount`
    as a JS number at the boundary (`loader: { longs: Number }`) so posted amounts
    and event payloads are plain numbers; boots as a standalone gRPC microservice
    and verified end to end with a real client
  - ☑ `coordinator` — the saga orchestrator. Serves `Coordinator.Book` over
    NestJS gRPC microservices; a single `Book` drives `inventory.hold →
    payments.authorize → supplier.confirm → payments.capture → ledger.commit`
    through four gRPC leg-client ports and unwinds the completed steps in reverse
    on any failure (rejection or outage). Every step and compensation is its own
    span under the `Book` SERVER span; the orchestrator depends only on the leg
    ports so it is unit-tested against in-memory fakes, and the whole booking is
    verified end to end against all four live leg services over gRPC
  - ☑ `notifier` — the async tail of the saga. Boots as a standalone Nest
    application context (a pure event consumer, no synchronous gRPC/HTTP surface);
    a `BookingNotificationConsumer` wraps `@signalman/inbox`'s `IdempotentConsumer`
    (dedup namespace `notifier`) to consume `ledger.committed` on the booking's
    own trace and tell the customer via a **simulated notification provider**
    (`SimulatedNotificationChannel`: controllable latency + failure injection, each
    send a CLIENT span — the provider boundary hop). Idempotent at two layers —
    the inbox skips a redelivered message id, and `NotifierService` notifies each
    booking at most once — so neither redelivery double-sends; a provider outage
    rethrows for NACK without recording. Terminal consumer, so it keeps a
    notification source-of-truth record but stages no outbox event. **Now wired to
    the broker**: the module registers a `BrokerSubscriptionHost`
    (§`@signalman/broker`) that subscribes the consumer to `ledger.committed` off
    the configured broker on application bootstrap, so the terminal event drives the
    notification in a running service. Unit-tested end to end (process-once,
    redelivery, two-layer dedup, trace continuation with the provider hop nested
    under the consume span, NACK-on-outage), plus a module-level wiring test driving
    a real `ledger.committed` event through the registered host onto a shared broker
    (notified once across a redelivery), and verified to boot subscribed
  - ☑ `reconciler` — the periodic comparison of the sources of truth. Boots as a
    standalone Nest application context (a background job, no synchronous gRPC/HTTP
    surface); a `ReconciliationScheduler` runs `ReconcilerService.runOnce` on an
    interval (`RECONCILER_INTERVAL_MS`, surviving a failed pass so the backstop
    keeps running). Each pass pulls settled bookings from a `SourceOfTruthGateway`,
    compares each across inventory/supplier/ledger with the pure
    `detectDivergences` engine (three invariants: `supplier_confirmed_ledger_missing`
    — the headline — `ledger_committed_supplier_unconfirmed`, and `orphaned_hold`),
    and records each new disagreement as a `DivergenceFinding`, idempotent per
    `(bookingId, kind)`. Every pass runs under a `reconcile.pass` span and every
    new finding opens a `reconcile.divergence` span carrying a **span link** back
    to the originating booking trace (and stamps the finding's `traceId`) — the
    "finding linked to the trace" payoff. Unit-tested end to end against the
    in-memory gateway/findings reference stores (detection across all invariants,
    cross-pass idempotency, trace-linked spans, pass-error handling) and verified
    to boot; the gateway is now the broker-backed `BrokerSourceOfTruthGateway`
    (M6), while the findings store is still in memory behind the same DI token
- ☑ `libs/otel` — OpenTelemetry SDK bootstrap: OTLP/HTTP exporters, resource identity, managed start/flush lifecycle
- ☑ `libs/logging` — trace-correlated structured JSON logger (NestJS `LoggerService`, lifts `trace_id`/`span_id`/`trace_flags` from the active span)
- ☑ `libs/interceptor` — NestJS observability interceptor: per-handler SERVER span (active for the call so child spans join the trace) + RED metrics (duration histogram + error counter), HTTP/gRPC mapped to OTel semconv, wired via `ObservabilityModule.forRoot`
- ☑ Remaining libs scaffolded: `outbox` ☑, `inbox` ☑, `broker` ☑
  - ☑ `libs/outbox` — transactional outbox: durable record + trace capture (`createOutboxRecord`), `OutboxStore` contract, `InMemoryOutboxStore` reference (leasing, back-off, dead-letter), and a `OutboxRelay` that publishes each row under a PRODUCER span parented to the staged trace (at-least-once, capped exponential back-off, dead-lettering)
  - ☑ `libs/inbox` — idempotent consumer: `InboxStore.processOnce` dedup contract (marker committed atomically with the handler's side effects), `InMemoryInboxStore` reference (synchronous claim, rollback-on-failure), and an `IdempotentConsumer` that opens a CONSUMER span continuing the message's trace, skips redeliveries (tagged on the span), and rethrows handler errors for NACK — the dedup core that pairs with the outbox for effectively-once
  - ☑ `libs/broker` — the broker boundary that closes the async-event hop: a
    transport-agnostic `MessageBroker` (publish + subject-pattern subscribe, NATS
    wildcards via `subjectMatches`), an `InMemoryBroker` reference (fan-out,
    queue-group load-balancing, at-least-once redelivery on NACK with
    dead-lettering, async delivery awaitable via `drain`), the `BrokerPublisher`
    adapter implementing the outbox relay's `Publisher` over the broker
    (`toBrokerMessage`), and the `toConsumedMessage` bridge onto the inbox
    `IdempotentConsumer`. A cross-library integration test wires
    outbox → relay → broker → inbox and asserts the three hops form one connected
    trace; the NATS-backed adapter swaps in behind the same boundary with the
    docker stack
- ☑ Broker **transport** — the **NATS JetStream adapter** (`NatsBroker`) is built
  behind `libs/broker`'s `MessageBroker` boundary, the production sibling of the
  in-memory reference. It maps the reference semantics onto JetStream: a durable
  stream, native subject-wildcard matching, fan-out via an ephemeral push
  consumer per subscriber, queue-group load-balancing via a shared durable
  consumer, and at-least-once delivery with `nak()` redelivery up to `maxDeliver`
  then `term()` + dead-letter. A header codec round-trips the trace-carrying
  `BrokerHeaders` (and the message id) across the wire. Verified end to end
  against a **live JetStream server** by a gated integration test
  (`nats-broker.integration.spec.ts`, run with `NATS_TEST_URL` set; skipped by
  default so CI stays green) — fan-out, queue groups, redelivery, dead-letter,
  **and the headline async trace continuity** (saga step → JetStream publish →
  consume on one connected trace)
- ☑ Per-service relay/subscription wiring (choosing the broker via env) — **all
  services are now wired end to end**. `@signalman/broker` adds `createBrokerFromEnv`
  (env-driven transport selection: in-memory reference by default, `NatsBroker` when
  `BROKER=nats`, returning the broker, its `kind`, and a `close`) and two
  framework-agnostic lifecycle hosts whose `onApplicationBootstrap`/
  `onApplicationShutdown` match NestJS's hooks structurally: `OutboxRelayHost` on
  the producing side and `BrokerSubscriptionHost` on the consuming side. All four
  producing legs (`inventory`, `payments`, `supplier`, `ledger`) register the relay
  host, the **notifier** registers the subscription host subscribing to
  `ledger.committed`, and the **reconciler** now registers its own subscription host
  subscribing its `BrokerSourceOfTruthGateway` handler to
  `inventory.*`/`supplier.*`/`ledger.*` — so every source-of-truth event from the
  producing services flows into the reconciler's cross-service snapshot in a running
  stack
- ☑ OTel Collector — OTLP/HTTP+gRPC receiver, batch processor, OTLP→Tempo exporter, Prometheus exporter for RED metrics
- ☑ One-command `docker-compose` stack — all eight services + NATS JetStream + **Postgres** + OTel Collector + Grafana Tempo + Grafana; single `Dockerfile` builds every service from the monorepo; `docker-compose up` starts the full demo; gateway exposed at `localhost:3000`, Grafana at `localhost:3001`
- ☑ **Postgres datastore layer** — `libs/outbox` gains `PostgresOutboxStore` (full
  outbox lifecycle against `{schema}.outbox_events` with `SELECT … FOR UPDATE SKIP
  LOCKED` claiming so concurrent relay instances never double-publish) and
  `PgUnitOfWork`/`runInPgTransaction` (a pool client mid-transaction so the
  business-state write and the outbox row share one database transaction — the
  real-database equivalent of the in-memory `UnitOfWork`). `libs/inbox` gains
  `PostgresInboxStore` (`INSERT … ON CONFLICT DO NOTHING` dedup inside the
  handler's own transaction so marker and side effects are atomic). Both are
  gated integration-tested against a live Postgres (`POSTGRES_TEST_URL`,
  skipped by default). `services/inventory` wires `PostgresHoldRepository`
  + `PostgresOutboxStore` behind the existing `HOLD_REPOSITORY`/`OUTBOX_STORE`
  tokens when `POSTGRES_URL` is set, using `runInPgTransaction` as the injected
  `transact` function so hold + outbox row share one real transaction — the
  pattern all other services follow. The docker-compose stack adds a `postgres`
  service (single instance, per-service schemas in `signalman` database) and
  propagates `POSTGRES_URL` to every application container.

### M1 — Happy-path saga ☑

- ☑ gRPC contracts for the synchronous commands — `coordinator.proto` (`Book`),
  `inventory.proto` (`Hold`/`Release`), `payments.proto`
  (`Authorize`/`Capture`/`Void`), `supplier.proto` (`Confirm`/`Cancel`), and
  `ledger.proto` (`Commit`/`Reverse`) defined and served; the notifier is a pure
  event consumer with no gRPC surface
- ☑ `gateway` is the booking's entry point — `POST /bookings` opens the root span
  and calls `Coordinator.Book` over gRPC, returns the recorded outcome, and
  `GET /bookings/:id` reads a booking's fate back; this is how a booking is
  started from outside the system; the gateway now records outcomes through the
  Postgres-backed `PostgresBookingStore` when `POSTGRES_URL` is set
- ☑ Coordinator drives `hold → authorize → confirm → capture → commit` over gRPC
  (verified end to end against the four live leg services); the async `notify`
  step runs in the `notifier` service, which **subscribes to `ledger.committed`
  off the configured broker** (`BrokerSubscriptionHost`) and notifies the customer
  — so the saga's tail is wired end to end over the broker, in-process under the
  in-memory default and cross-service under `BROKER=nats`
- ☑ Per-service state — inventory owns holds and per-SKU availability; payments
  owns authorizations and captures, wrapping a simulated PSP; supplier owns
  partner confirmations, wrapping a simulated external partner; ledger owns the
  financial record (commit/reverse, no external boundary). All five services —
  inventory, payments, supplier, ledger, and gateway — now ship Postgres-backed
  stores that activate when `POSTGRES_URL` is set; the gateway's
  `PostgresBookingStore` (`gateway.bookings`) completes the set, with last-wins
  upsert semantics and the same gated integration test pattern as the saga legs.

### M2 — Outbox ☑

- ☑ Transactional outbox table + relay per service — reusable `libs/outbox`
  (record staging, store contract, trace-aware relay) is built and unit-tested;
  all four producing legs stage their events through an `OutboxStore` alongside
  their state changes. Each leg registers an `OutboxRelayHost` (broker chosen via
  `createBrokerFromEnv`) that drains its outbox onto the broker on application
  bootstrap; the notifier registers a `BrokerSubscriptionHost` consuming
  `ledger.committed`. The Postgres-backed `PostgresOutboxStore` is wired in all
  four producing services when `POSTGRES_URL` is set, completing the
  infrastructure-backed outbox lifecycle end to end
- ☑ Transactional staging (the "transactional" in transactional outbox) —
  `runInTransaction` threads a `UnitOfWork` through a service's business-state
  write and the outbox `add` it accompanies so the two **commit together or not
  at all**, closing the dual-write window in the in-memory reference (not just
  "in Postgres later"). `InMemoryOutboxStore.add(record, tx?)` and every leg
  repository's write now take that unit of work, and **all four legs adopt the
  shape**: ledger (`commit`/`reverse`), inventory (`hold`/`release` — its
  oversell guard stays eager so a would-oversell write rolls the unit of work
  back before anything commits), payments (`authorize`/`capture`/`void`, with the
  PSP call kept outside the transaction as the one side effect that cannot roll
  back), and supplier (`confirm`/`cancel`, with the partner call kept outside
  likewise). Each leg's service test pins the atomicity directly: when the outbox
  `add` throws, the state change rolls back with it — no state without its event.
  The Postgres-backed stores swap in behind the same tokens and get the same
  guarantee from a real database transaction
- ☑ Crash test: no lost and no phantom events — `libs/outbox/durability.spec.ts`
  pins the guarantee against precise crash points: a staging transaction that
  rolls back leaves **no outbox row** (no phantom event ever publishes); a
  committed row is still published when the relay **crashes mid-publish** (its
  lease expires and a restarted relay re-claims it — no lost event); and a crash
  **between the broker accepting the event and the relay recording it**
  re-delivers rather than drops it (at-least-once, the duplicate the idempotent
  inbox absorbs — proven in `@signalman/broker`)

### M3 — Trace propagation ☑

- ☑ One booking = one connected trace across gRPC, async events, external hop —
  **both the synchronous gRPC half and the async-event hop are now wired**. The
  trace now starts at its true origin: the gateway's `POST /bookings` SERVER span
  is the **root**, and the gateway's coordinator client opens a CLIENT span and
  injects the W3C `traceparent` into the gRPC metadata, so the coordinator's
  SERVER span continues from the gateway (the gateway → coordinator hop). From
  there the coordinator's leg clients open a CLIENT span per RPC and inject the
  same `traceparent` (`callWithTrace` / `injectTraceMetadata` in
  `services/coordinator/src/grpc`, mirrored in `services/gateway/src/bookings`),
  and `@signalman/interceptor` extracts that context on the SERVER side
  (`resolveParentContext`) so each leg handler span **continues** the booking
  trace. On the async side, `@signalman/broker` closes the loop: the outbox
  relay publishes each row through `BrokerPublisher` onto the `MessageBroker`
  under a PRODUCER span continuing the staged trace, a subscriber bridges each
  delivery to the inbox `IdempotentConsumer` (`toConsumedMessage`), and its
  CONSUMER span continues that trace. An end-to-end integration test
  (`libs/broker/src/trace-continuity.spec.ts`) asserts the saga step → publish
  (PRODUCER) → consume (CONSUMER) spans share one `traceId` with the right
  lineage (publish parented to the step, consume parented to publish) — the
  async half of the headline. This is now also proven over the **real NATS
  JetStream transport** (`nats-broker.integration.spec.ts`), not just the
  in-memory reference: with `NatsBroker` in the middle the same three spans still
  form one connected trace. The external supplier/PSP CLIENT hops are already
  span-shaped within their legs
- ☑ Span links for fan-out (one event, many consumers) — `IdempotentConsumer`
  gains a `fanOut: boolean` option; when `true` the CONSUMER span opens a new
  root trace and carries a span link back to the PRODUCER span instead of being
  a child of it, so each consumer's trace is independent but navigable to the
  source event. `BookingNotificationConsumer` is now `fanOut: true` (the
  notifier and reconciler both subscribe to `ledger.*`); tested in
  `trace-continuity.spec.ts` (two fans receive the same event, each gets a
  distinct traceId and a link to the producer's spanId)
- ☑ Spans align to OTel RPC + messaging semantic conventions — gRPC hops carry
  `rpc.system`/`rpc.service`/`rpc.method` (CLIENT and SERVER, verified in
  `libs/interceptor/src/operation.spec.ts`); the broker's publish and consume
  spans carry `messaging.operation.name`, `messaging.destination.name`,
  `messaging.message.id`, and `messaging.system` (verified in
  `libs/broker/src/trace-continuity.spec.ts`). This closes the spec's
  quality checklist item: "Spans align to the OTel RPC and messaging semantic
  conventions (verified against current semconv)."

### M4 — Compensations ☑

- ☑ Failure paths unwind in reverse — the coordinator saga runs the completed
  steps' compensations in reverse (`supplier.cancel → payments.void →
  inventory.release`) on any rejection or outage, best-effort over the idempotent
  leg compensations; unit-tested for every failure position (all five injection
  points) and verified end to end against live leg services over gRPC. The
  compensation gRPC calls carry the booking trace (M3). A forced failure is
  demonstrable via the docker-compose stack with the supplier's configurable
  failure rate (`SUPPLIER_FAILURE_RATE`)
- ☑ Compensations visible as spans — each compensation runs in its own
  compensation-flagged span (`signalman.saga.compensation=true`) under the `Book`
  SERVER span, and with M3's gRPC propagation the legs' own SERVER spans fold
  into the same cross-service trace

### M5 — Idempotency ☑

- ☑ Inbox dedup; redelivery-safe consumers — reusable `libs/inbox`
  (`processOnce` dedup contract, in-memory reference store, trace-aware
  `IdempotentConsumer`) is built and unit-tested. The `notifier` wires an
  `IdempotentConsumer` (namespace `notifier`) around its `ledger.committed`
  handler, redelivery-safe and trace-continuing. The dedup is exercised over
  the **actual broker boundary** — the `libs/broker` integration test drives a
  duplicate delivery (→ processed once, second tagged a duplicate) and a NACK
  (handler throws → broker redelivers → reprocessed) through the consumer,
  proving effectively-once over at-least-once delivery. A module-level wiring
  test drives a redelivered event through the registered `BrokerSubscriptionHost`
  and asserts the customer is told exactly once. The Postgres-backed
  `PostgresInboxStore` (`INSERT … ON CONFLICT DO NOTHING` — race-free dedup
  committed in the same transaction as the handler's side effects) is built and
  wired, completing the full Postgres-backed datastore layer for all services

### M6 — Reconciler ☑

- ☑ Periodic comparison of sources of truth (supplier vs ledger vs inventory) —
  the `reconciler` service runs `ReconcilerService.runOnce` on a scheduler, and
  the pure `detectDivergences` engine compares each settled booking's
  inventory/supplier/ledger states against the consistency invariants. The
  comparison, the scheduler, the findings store, and the trace linkage are built
  and unit-tested end to end. The **broker-backed `SourceOfTruthGateway`**
  (`BrokerSourceOfTruthGateway`) is now built and wired: it subscribes to
  `inventory.*`, `supplier.*`, and `ledger.*` via a `BrokerSubscriptionHost`,
  projects each event into a per-booking cross-source snapshot, and applies a
  settle-grace window (`RECONCILER_SETTLE_GRACE_MS`, default 5 s) so in-flight
  bookings are never reconciled before their saga completes. The in-memory
  findings store remains for now; the Postgres-backed store lands with the
  datastore milestone behind the same `FINDING_REPOSITORY` token
- ☑ Projection survives out-of-order and duplicate delivery (fixed 2026-10-06).
  The relay retries a failed row after later rows have gone out, so the
  reconciler could receive `supplier.confirmed` after the `supplier.cancelled`
  that followed it and report a false critical `supplier_confirmed_ledger_missing`
  (or a false `orphaned_hold` from a late `inventory.held`). Broker messages now
  carry `occurredAt` (the outbox staging time, over NATS in the
  `Signalman-Occurred-At` header) and the projection ignores an event older than
  the state it holds for that source. Covered by `delivery-order.spec.ts`, which
  drives the real relay with a transient publish failure. Known limit: ordering
  relies on the producing service's clock, so skew between two instances of one
  service could still misorder events staged within that skew
- ☑ Divergence findings linked to the originating booking trace — each new
  `DivergenceFinding` opens a `reconcile.divergence` span carrying a span link to
  the booking's trace context (lifted from the snapshot) and stamps the finding's
  `traceId`, so a finding is navigable straight back to the trace that explains
  it, even though the reconciler runs out-of-band on its own trace

### M7 — Metrics + logs ☑

- ☑ RED metrics and per-step SLOs in Grafana — RED instrumentation in `libs/interceptor`
  (rate, error ratio, p50/p99 by operation) and the Grafana dashboard wired end to end: a
  "Booking saga — RED" summary row, a "Per-service RED" row, a "Booking saga — per-step SLOs"
  row with **14 stat panels** (one p99-latency SLO + one error-rate SLO per saga step: gateway,
  coordinator, inventory hold, payments authorize, supplier confirm, payments capture, ledger
  commit; each panel shows green / yellow / red against its step-specific threshold), and a trace
  explorer panel. Prometheus metrics are wired through the OTel Collector's Prometheus exporter;
  Tempo is wired as the trace datasource with exemplar trace-ID linking so a metric point jumps
  straight to the originating trace.
- ☑ Trace-correlated structured logging (`trace_id`/`span_id`) — `libs/logging`

### M8 — Harden + ship ☑

- ☑ External-boundary latency/failure injection — the payments `SimulatedPsp`
  injects controllable latency and decline/failure on the PSP hop
  (`PSP_LATENCY_MS`, `PSP_DECLINE_RATE`, `PSP_FAILURE_RATE`), and the supplier
  `SimulatedSupplierPartner` applies the same pattern to the partner boundary
  (deliberately slower and flakier defaults: `SUPPLIER_LATENCY_MS`,
  `SUPPLIER_REJECT_RATE`, `SUPPLIER_FAILURE_RATE`); each external call is an
  errored CLIENT span when it fails, observable in the trace and surfaced by the
  per-step SLO panels in Grafana; a forced supplier failure exercises the saga's
  compensation path end to end
- ☑ README trace anatomy — `README.md` now contains a "Trace anatomy" section
  with annotated span-tree diagrams for the happy path (gateway root span through
  every leg to the notifier's async fan-out), the compensation path (supplier
  failure → `payments.void → inventory.release` with `signalman.saga.compensation`
  flags), and the reconciler divergence finding (span link back to the originating
  booking trace); each `[S]`/`[C]`/`[P]`/`[CON]` span is labelled with its service
  and attributes so the anatomy is readable without a running Grafana instance
- ☑ Release — v1.0.0: spec fully implemented, all 420+ test assertions green,
  one-command docker-compose stack ships the full demo

## Documentation

Reached once the spec is fully implemented and the suite is green. One
deliverable per run.

- ☑ a. Doc comments across the public surface (TSDoc on modules, public functions, types)
- ☑ b. API reference — `docs/api.md` covering the HTTP surface (gateway POST/GET /bookings, GET /health), all five gRPC services (Coordinator, Inventory, Payments, Supplier, Ledger) with every RPC's request/response fields, the async event catalogue (9 subjects across 4 producing services), and the full environment-variable reference per service
- ☑ c. Architecture dossier — `docs/architecture.md`
- ☑ d. Integration guide(s) — `docs/integration.md`: one-command setup, curl walkthroughs for the happy path / compensation / divergence, HTTP and gRPC integration examples from external code, per-library reuse recipes for all seven `@signalman/*` libs, running without Docker, and a complete per-service environment variable reference
- ☑ e. Usage/how-to guides, `docs/` index, final `README.md` pass
- ☑ f. App screenshots — `docs/screenshots/signalman-overview.png` (services, libs, test
  suite, quick-start) and `docs/screenshots/signalman-trace-anatomy.png` (happy-path
  span tree, compensation path, reconciler divergence finding with span link); both
  linked in `README.md` above the Documentation table; generated via Playwright/Chromium
  (`scripts/screenshot.mjs`)

## Known issues

- ☑ No way to induce a reconciler divergence in the docker-compose stack. The
  ledger had no failure injection and nothing read `LEDGER_FAILURE_RATE`, so
  how-to 3 in `docs/index.md` could not be run; a ledger failure alone was not
  enough, since the saga then runs `supplier.cancel` (found 2026-11-08). Fixed
  2026-12-10: `LEDGER_FAILURE_RATE` (default `0`) makes that share of ledger
  commits throw `LedgerUnavailableError`, and `SUPPLIER_CANCEL_FAILURE_RATE`
  fails supplier cancellations on their own rate (unset or blank follows
  `SUPPLIER_FAILURE_RATE`). With both at `1` a booking fails at `ledger.commit`
  and the reconciler reports a new divergence; `docker-compose.yml` passes both
  through, and `RECONCILER_INTERVAL_MS` too. Checked against the services run
  from `dist/` with a local NATS, not the compose stack (see the next item).
- ☑ The `Dockerfile` started each service with
  `node dist/services/${SERVICE_NAME}/main.js`, but `npm run build` writes the
  entry points to `dist/services/<name>/services/<name>/src/main.js`, so every
  app container in `docker-compose up` exited at start-up with "Cannot find
  module" (found 2026-12-10; running the old command against a fresh build gave
  that error for all eight services). Fixed 2026-12-11: the CMD runs the path the
  build writes, and `docker/container-entry.spec.ts` checks it against each
  service's tsconfig `outDir` and, after a build, the file itself. A new
  `.dockerignore` keeps the host's `node_modules` and `dist` out of the build
  context, since `COPY . .` would otherwise overwrite the image's own install.
  The image itself was not built locally (too little free disk); a new `image`
  CI job builds it and starts all eight services from it.
- ☑ The coordinator and gateway did not exit on SIGTERM: started from `dist/`
  with nothing else running, both were still up minutes after `kill`, while the
  other six exited. In a container `docker stop` falls back to SIGKILL after 10
  seconds, so shutdowns are slow and the final telemetry flush may be lost. Found
  2026-12-11. Fixed 2026-12-20: the cause was the OTel handler in `libs/otel`.
  Listening for a signal replaces Node's default exit, and the handler only
  flushed, so a process with an open server (the gateway's HTTP server, the
  coordinator's gRPC server) kept running; the other six exited only because
  Nest's shutdown hooks re-send the signal after closing. The handler now
  re-sends the signal itself once the flush is done (at most
  `shutdownTimeoutMillis`, 5 seconds by default) when nothing else is listening,
  and holds a signal Nest re-sends until the flush has finished, so the flush is
  no longer cut short in the other six either. `libs/otel/src/graceful-shutdown.spec.ts`
  covers the handler against a fake process and `libs/otel/src/sigterm-exit.spec.ts`
  checks a real child process with an open server stops on SIGTERM (it stays up
  on the old handler). All eight built services now stop within about a second of
  SIGTERM. The coordinator and gateway still do not enable Nest shutdown hooks,
  so they stop without closing their servers first (in-flight requests are cut).
- ☑ The gateway and coordinator cut requests in flight on SIGTERM: a
  `POST /bookings` waiting on the coordinator got "socket hang up", and a `Book`
  part way through its saga got `UNAVAILABLE` (found 2026-12-11, see the item
  above). Fixed 2026-12-21: both now call `app.enableShutdownHooks()`, and the
  coordinator's gRPC server is started with `gracefulShutdown: true` (with hooks
  alone Nest force-closes it and the call ends `CANCELLED`). On SIGTERM they stop
  taking new work, finish what is in flight, then stop.
  `services/gateway/test/sigterm-drain.spec.ts` and
  `services/coordinator/test/sigterm-drain.spec.ts` run the real `main.ts` in a
  child process against stand-in gRPC services (helpers in
  `test/support/service-process.ts`), send SIGTERM mid-request and expect the
  request to succeed; both fail on the old entry points.
- ☑ The four leg services (inventory, payments, supplier, ledger) force-closed
  their gRPC servers on shutdown, so a leg call in flight was reset and the
  coordinator unwound the saga (found 2026-12-21). Fixed 2026-12-26: each now
  starts its gRPC server with `gracefulShutdown: true`, like the coordinator.
  `test/leg-services-sigterm-drain.spec.ts` runs each real `main.ts`, opens a
  call, sends SIGTERM before the request message arrives and expects the reply
  (`holdUnaryCall` in `test/support/service-process.ts` holds the call open over
  raw HTTP/2, since these handlers answer at once); all four fail on the old
  entry points.
- ☑ The telemetry flush starts on the same signal as the drain, so spans that
  end while a request is draining (the gateway's root span among them) reach the
  span processor after it has shut down and are dropped. The `libs/otel` handler
  could wait for Nest's re-sent signal before flushing (found 2026-12-21). Fixed
  2026-12-30: when another handler is listening for the signal (Nest's shutdown
  hooks), the handler now waits for Nest to drain the application and re-send
  the signal, then flushes and stops the process. It flushes anyway after
  `drainWaitMillis` (4 seconds by default) if the signal has not come back. That
  wait timer is deliberately not unref'd: signal handles do not keep Node's
  event loop alive, so without it the gateway exited with code 0 once Nest had
  closed its server, before the re-sent signal was handled.
  `libs/otel/src/drain-flush.spec.ts` (a child process with a Nest-like hook)
  and a new case in `services/gateway/test/sigterm-drain.spec.ts` (the real
  gateway answering a booking during the drain) send the spans to a stand-in
  OTLP collector and expect the drained span to arrive; both fail on the old
  handler. The gateway check covers `POST /bookings` only; the coordinator and
  leg services use the same handler.
- ☑ The README's Known limits still said nothing reads `LEDGER_FAILURE_RATE`,
  which has been read since 2026-12-10, and its status line gave 477 tests
  (found and fixed 2026-12-21).
- ☑ The overview screenshot (`docs/screenshots/signalman-overview.png`, built by
  `scripts/screenshot.mjs`) still showed the old quick-start request body with
  `customerId` (found 2026-11-08). Fixed 2026-11-09: it shows the README quick
  start and a real response, the script takes its test counts from a Jest run,
  and `services/gateway/src/bookings/documented-requests.spec.ts` checks every
  documented booking request against the gateway validator and the inventory
  seed (which also caught `SKU-A` in `docs/integration.md`).
- ☐ `spec.md`'s milestone table still shows M3 and M6 as not started and the rest
  as in progress, while every milestone above is done (found 2026-10-06).
- ☐ No project dossier PDF (`docs/dossier/`); `docs/architecture.md` covers the
  design in markdown (found 2026-10-06).
- ☑ The `reconciler ready` log line in `services/reconciler/src/main.ts` still
  said the source gateway is wired "with the datastore/broker milestone"; it has
  been the broker-backed gateway since M6 (found 2026-11-08). Fixed 2027-01-02:
  the line is built by `describeReconcilerReady` (new
  `services/reconciler/src/reconciliation/config.ts`) from the broker the module
  subscribed on and the interval and settle grace it read, provided under new
  `RECONCILER_CONFIG` and exported `MESSAGE_BROKER` tokens. On the in-memory
  broker it says only events published in that process are seen and names
  `BROKER=nats`. The stale doc comments in `main.ts` and `app.module.ts` were
  corrected too (the latter said broker consumes would get SERVER spans from the
  interceptor; the subscription host opens no spans).
  `services/reconciler/test/ready-line.spec.ts` runs the real `main.ts` and
  checks the line (fails on the old entry point), and
  `services/reconciler/src/reconciliation/config.spec.ts` covers the settings,
  the line and the module wiring.
