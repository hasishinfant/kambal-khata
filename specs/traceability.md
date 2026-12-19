# Traceability

Each requirement in [`requirements.md`](requirements.md), where it is implemented and what tests it.
Paths are relative to `packages/`. "Board" means the coordinator's proof panel in the web app,
which runs the same proof code against whichever store is behind it (in-memory locally,
DynamoDB when deployed).

## Ledger and transactions

| ID | Implemented in | Tested by |
|---|---|---|
| L1 | `core/src/service.ts` (custody moves), `core/src/types.ts` (`Location`) | `core/test/ledger.test.ts` "moves units through all four custody states with drift 0" |
| L2 | `core/src/service.ts` (every command is one `store.transact`), `backend/src/aws/dynamo-store.ts` (`TransactWriteItems`) | `core/test/ledger.test.ts` "is all-or-nothing…"; `backend/test/dynamo-store.test.ts` |
| L3 | `core/src/invariant.ts`, `core/src/replanner.ts` `checkInvariant` | `core/test/pure.test.ts` "L3 invariant" (balanced, lost update, missing event, double claim); E3 |
| L4 | `core/src/service.ts` ledger puts use `not_exists`; `core/src/keys.ts` `LEDGER#<item>` / `EVT#<ts>#<id>` | `backend/test/api.test.ts` "records a donation… (L4)" |
| C1 | `core/src/service.ts` `claim` | `core/test/ledger.test.ts` "reserves stock, commits the need and writes one ledger event per item"; E1, E2 |
| C2 | `core/src/service.ts` `claim` (reason index → alternatives / suggestion), `core/src/messages.ts` | `core/test/ledger.test.ts` "gives the losing tap three nearby bundles", "suggests another shelter when the need was just filled"; `backend/test/api.test.ts` E1 over HTTP |
| C3 | `core/src/service.ts` (`IDEMP#` record + `ClientRequestToken` on the first attempt), `core/src/memory-store.ts`, `backend/src/aws/dynamo-store.ts` | `core/test/ledger.test.ts` "treats a replayed client token…"; `backend/test/dynamo-store.test.ts` "maps IdempotentParameterMismatchException"; E4 |
| C4 | `core/src/service.ts` (jittered retry on conflict only), `backend/src/aws/dynamo-store.ts` `mapReason` | E1 (200 racers), E3 |

## Lease (Step Functions)

| ID | Implemented in | Tested by |
|---|---|---|
| S1 | `infra/lib/stack.ts` `LeaseMachine` (Standard, `waitForTaskToken`, `TimeoutSecondsPath`, `HeartbeatSecondsPath`), `backend/src/aws/adapters.ts` `SfnLeases`, `backend/src/lambda/lease.ts` `register` | `infra/test/stack.test.ts` "S1/S3…"; E5 |
| S2 | `core/src/service.ts` `pickup` → `leases.complete` → `SendTaskSuccess` | `core/test/ledger.test.ts` "a pickup that wins the race makes the lease release a no-op" |
| S3 | `infra/lib/stack.ts` `Catch` → `ReleaseOnTimeout`; `backend/src/lambda/lease.ts` `expire`; `core/src/service.ts` `release` | `core/test/ledger.test.ts` "a lease timeout releases the claim…"; E5 |
| S4 | `core/src/service.ts` `pickup` (`LEASE_EXPIRED`), `core/src/messages.ts` | E5 (`latePickup: LEASE_EXPIRED` with the message) |

## Delivery, needs, re-planning

| ID | Implemented in | Tested by |
|---|---|---|
| D1 | `core/src/service.ts` `deliver` (run version + `expectedShelter`) | `core/test/ledger.test.ts` "a delivery and a re-route acceptance cannot both succeed"; `backend/test/api.test.ts` (old `expectedShelter` → 409) |
| N1 | `core/src/service.ts` `updateNeeds`, `backend/src/shared/router.ts` (desk only) | `core/test/ledger.test.ts` "desk bound to one shelter cannot edit another"; `backend/test/api.test.ts` "enforces roles" |
| N2 | `core/src/parser.ts` (lexicon), `backend/src/aws/adapters.ts` `bedrockProposer` (optional, proposal only), `web/app/desk/page.tsx` (confirm table) | `core/test/pure.test.ts` "N2 lexicon parser" |
| N3 | `core/src/service.ts` `recomputeNeed` (`overBy`) | `core/test/pure.test.ts` "computes remaining and over-commitment" |
| R1 | `infra/lib/stack.ts` stream event source with key filters, `backend/src/lambda/replanner.ts`, `core/src/replanner.ts` | `infra/test/stack.test.ts` "R1…"; `core/test/ledger.test.ts` "a need cut mid-route offers the run a new shelter…"; E6 |
| R2 | `core/src/service.ts` `acceptReroute`, `backend/src/aws/adapters.ts` `WsNotifier`, `backend/src/lambda/ws.ts`, `web/app/volunteer/page.tsx` (offer sheet) | `backend/test/api.test.ts` "pushes a re-route offer over the WebSocket…" |
| R3 | `core/src/replanner.ts` (`need-rose`, GSI1 re-sort) | `core/test/ledger.test.ts` "re-sorts the board when a need rises" |
| R4 | `core/src/replanner.ts` `checkInvariant` on every batch; also every 5 minutes from Scheduler (`backend/src/lambda/ingest.ts` `invariant`) | `infra/test/stack.test.ts` "I1/I2…" (5-minute schedule); E3 |
| U1 | `core/src/urgency.ts` | `core/test/pure.test.ts` "U1 urgency score" |

## Ingest, auth, UI, operations

| ID | Implemented in | Tested by |
|---|---|---|
| I1 | `core/src/dusib.ts`, `backend/src/shared/ingest.ts` `ingestDusib`, `scripts/fetch-dusib.ts`, `data/dusib-snapshot.json`, Scheduler in `infra/lib/stack.ts` | `core/test/dusib.test.ts`; `infra/test/stack.test.ts` "I1/I2…" |
| I2 | `core/src/forecast.ts`, `backend/src/shared/ingest.ts` `ingestForecast`, `scripts/fetch-forecast.ts`, `data/forecast-snapshot.json` | `core/test/pure.test.ts` "I1/I2 data helpers"; `infra/test/stack.test.ts` |
| A1 | `infra/lib/stack.ts` (Cognito, 3 groups, JWT authoriser), `backend/src/shared/auth.ts`, `backend/src/shared/router.ts` (role per route) | `backend/test/api.test.ts` "enforces roles", "Cognito claims → actor"; `infra/test/stack.test.ts` "A1…" |
| UI1 | `web/lib/i18n.tsx`, `web/components/Shell.tsx` `LangToggle` | Browser walk-through (README "Judge it in 90 seconds") |
| UI2 | `web/app/volunteer/page.tsx` | Browser walk-through |
| UI3 | `core/src/messages.ts` (bilingual next-action messages) | `backend/test/api.test.ts` E1 over HTTP ("Kisi aur ne le liya") |
| UI4 | `web/components/Shell.tsx` `DriftBadge` (live over the WebSocket) | Browser walk-through |
| UI5 | `web/components/Shell.tsx` `Source`; every screen | `backend/test/api.test.ts` "serves health and the board with source and age…" |
| UI6 | `web/components/Shell.tsx` `ReplayBanner` (in the layout of every screen) | Browser walk-through |
| UI7 | `web/app/board/page.tsx`, `web/components/BoardMap.tsx` (OpenStreetMap via Leaflet) | Browser walk-through |
| UI8 | `web/app/desk/page.tsx`, `web/app/point/page.tsx` | Browser walk-through |
| UI9 | `core/src/dusib.ts` (contact column dropped), `scripts/fetch-dusib.ts` (refuses to write a 10-digit number) | `core/test/dusib.test.ts` "drops contact names and phone numbers" |
| M1 | `backend/src/aws/adapters.ts` `EmfMetrics`; alarms and dashboard in `infra/lib/stack.ts` | `infra/test/stack.test.ts` "M1…" |
| F1 | Version conditions and ledger event IDs throughout `core/src/service.ts`; partial-batch retry in `backend/src/lambda/replanner.ts` | E3, E4 |
| F2 | `web/lib/live.tsx` (reconnect with back-off, re-fetch on reconnect, 2 s polling while disconnected) | Browser walk-through |
| F3 | `backend/src/shared/ingest.ts` (keep last good snapshot, stale flag), `core/src/dusib.ts` (format check), lexicon fallback in `backend/src/shared/router.ts` | `core/test/dusib.test.ts` "rejects a page whose format changed" |

## Evaluation protocol

| ID | Implemented in | Run by |
|---|---|---|
| E1 | `core/src/proof.ts` `proofRace`, `scripts/loadtest.ts` (over HTTP) | `core/test/ledger.test.ts`, `backend/test/api.test.ts`, `backend/test/dynamo.it.test.ts`, Board, `npm run loadtest` |
| E2 | `core/src/proof.ts` `proofSaturation` | `core/test/ledger.test.ts`, `backend/test/dynamo.it.test.ts`, Board |
| E3 | `core/src/proof.ts` `proofStorm` | `core/test/ledger.test.ts`, `backend/test/dynamo.it.test.ts`, Board |
| E4 | `core/src/proof.ts` `proofIdempotency` | `core/test/ledger.test.ts`, `backend/test/api.test.ts`, `backend/test/dynamo.it.test.ts`, Board |
| E5 | `core/src/proof.ts` `proofLease` | `core/test/ledger.test.ts` (short lease), Board (60 s lease; on AWS this goes through Step Functions) |
| E6 | `core/src/proof.ts` `proofRerouteLatency` | `core/test/ledger.test.ts`, Board (on AWS: through DynamoDB Streams) |
| E7 | `core/src/replay.ts` `comparePolicies` (with a scarcity sweep) | `core/test/ledger.test.ts`, `backend/test/api.test.ts`, Board, `npm run replay` |
