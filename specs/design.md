# Kambal Khata: design

This file pins down what the report (§7) leaves open, so the code has one reading to follow.
The architecture itself is the report's Figure 6 and is not changed here.

## 1. Single table `KambalKhata` (report §7.3)

| Entity | PK | SK | GSI1PK / GSI1SK | GSI2PK / GSI2SK |
|---|---|---|---|---|
| Shelter | `SHELTER#<ns>` | `META` | `SHELTERS` / `<ns>` | |
| Need | `SHELTER#<ns>` | `NEED#<item>` | `NEEDS` / `<ns>#<item>` | |
| Collection point | `POINT#<id>` | `META` | `POINTS` / `<id>` | |
| Point stock | `POINT#<id>` | `STOCK#<item>` | | |
| Bundle | `BUNDLE#<id>` | `META` | `BOARD#<zone>#AVAILABLE` / `<urgency 0000-1000>#<id>` (only while AVAILABLE) | |
| Run | `RUN#<id>` | `META` | `DEST#<ns>` / `<status>#<runId>` (only while active) | `VOL#<userId>` / `updatedAt` |
| Ledger event | `LEDGER#<item>` | `EVT#<isoTs>#<eventId>` | | |
| Idempotency | `IDEMP#<key>` | `META` (TTL 24 h) | | |
| Connection | `CONN#<connectionId>` | `META` (TTL 3 h) | `CONNS#<role>` / `<connectionId>` | `USER#<userId>` / `<connectionId>` |
| System record | `SYS#<name>` | `META` | | |

Test-only entities used by the proof runner carry `test: true`, live in zone `test`, and use
`NEEDS_TEST`, `POINTS_TEST` and `SHELTERS_TEST` in GSI1, so they never appear on the board.

### Counters

* Point stock: `onHand` (physically at the point), `reserved` (claimed, not yet handed over),
  `available = onHand − reserved` (stored explicitly), `donated` (lifetime intake).
* Need: `requested` (total asked for tonight, including what was delivered), `delivered`,
  `committed` (claimed or in transit towards this shelter), `remaining`, `overBy`.
  With `outstanding = requested − delivered`:
  `remaining = max(0, outstanding − committed)` and `overBy = max(0, committed − outstanding)`.
  A claim moves `remaining → committed` and a delivery moves `committed → delivered`. Neither
  changes `overBy`, so both run without a version check (`ADD`-style updates with a
  `remaining >= n` or `committed >= n` condition). Release, re-route and desk edits recompute
  `remaining`/`overBy` from a read and are conditioned on the need's `version`.
* A desk edit gives the number of units *still needed tonight, including what is on the way*.
  So `requested = delivered + stillNeeded`.

## 2. Transactions (one `TransactWriteItems` each)

`n` is the bundle's quantity for each item. Op labels are used to read `CancellationReasons`.

| Command | Ops (label: condition) |
|---|---|
| claim | `bundle`: status=AVAILABLE ∧ version=v · `need:<item>`: remaining ≥ n · `run`: not exists · `stock:<item>`: available ≥ n · `ledger:<item>`: not exists (point→reserved) · `idem`: not exists. ClientRequestToken = idempotency key. |
| pickup | `run`: status=CLAIMED ∧ version=v · `bundle`: status=CLAIMED ∧ runId=r · `stock:<item>`: reserved ≥ n · `ledger:<item>` (reserved→transit). Then `SendTaskSuccess`. |
| deliver | `run`: status=PICKED_UP ∧ version=v · `bundle` · `need:<item>`: committed ≥ n · `ledger:<item>` (transit→shelter). |
| release / lease-expired | `run`: status=CLAIMED ∧ volunteerId=V ∧ version=v · `bundle`: status=CLAIMED ∧ runId=r (back on the board) · `stock:<item>`: reserved ≥ n · `need:<item>`: version=v (recomputed) · `ledger:<item>` (reserved→point). |
| re-route accept | `run`: version=v ∧ offerId=o · `bundle`: runId=r · `oldNeed:<item>`: version=v (recomputed) · `newNeed:<item>`: remaining ≥ n · `ledger:<item>` (same state, `fromShelter`→`toShelter`). |
| desk need edit | `need:<item>`: version=v, or not exists for a new need. |
| donation intake | `stock:<item>` · `bundle:<k>` not exists (≤ 50 per transaction) · `ledger:<item>` (donor→point) · `idem`. |

Offers, lease tokens and heartbeats do not bump a run's version, so they never invalidate a
volunteer's pending pickup or delivery.

## 3. Lease (Step Functions Standard)

```
WaitForPickup  lambda:invoke.waitForTaskToken  {action: register, runId, token}
               TimeoutSecondsPath = $.leaseSeconds, HeartbeatSecondsPath = $.heartbeatSeconds
               Catch States.Timeout, States.HeartbeatTimeout → ReleaseOnTimeout
ReleaseOnTimeout  lambda:invoke {action: expire, runId, volunteerId}
```

* Production: lease 2700 s, heartbeat 1800 s. Test mode: lease 60 s, heartbeat 50 s.
* `register` stores the token on the run, conditioned on `status = CLAIMED`. If that fails, the
  run was already picked up or released, so it calls `SendTaskSuccess` itself.
* The execution name is the run ID, so starting it twice is harmless.
* A sweeper in the invariant check releases any CLAIMED run that is 30 s past `leaseExpiresAt`.
  This is a safety net if an execution failed to start. The check runs on every stream batch and,
  so that quiet nights are covered too, every 5 minutes from EventBridge Scheduler.

## 4. Urgency score (heuristic, published)

```
score = 0.35·shortfall + 0.30·cold + 0.15·soon + 0.20·occupancy − 0.015·distanceKm
shortfall = remaining / requested                       (0..1)
cold      = clamp((10 − tMinTonight) / 10, 0, 1)        (degrees below 10 °C)
soon      = clamp(1 − hoursUntilColdest / 12, 0, 1)     (0.5 if unknown)
occupancy = clamp(lastNightOccupancy / capacity, 0, 1)
```

The board stores `round(score·1000)` zero-padded in GSI1SK and reads it in descending order.

## 5. Invariant (`StockDriftUnits`)

For each item, *materialised* totals:
`atPoint = Σ stock.available`, `reserved = Σ stock.reserved`,
`inTransit = Σ items of runs in PICKED_UP`, `delivered = Σ need.delivered`, `donated = Σ stock.donated`.

*Ledger* totals: replay every event, crediting `to` and debiting `from`, keyed by state.

```
drift(item) = |donated − (atPoint + reserved + inTransit + delivered)|
            + Σ_state |ledger(state) − materialised(state)|
            + |Σ items of CLAIMED runs − reserved|
StockDriftUnits = Σ_item drift(item)
DoubleClaims    = number of bundles with more than one run that is not RELEASED
```

A DynamoDB Scan is not isolated from concurrent transactions, so the checker re-reads up to
twice when it sees drift. It reports drift only if every read shows it, and counts the
transient reads as `snapshotSkew`.

## 6. Re-planning

1. Stream filter: only `NEED#`, `RUN#`, `BUNDLE#`, `POINT#` and `LEDGER#` changes reach the
   re-planner. It never reacts to `SYS#` or `CONN#` items, so its own writes cannot loop.
2. For a need with `overBy > 0` and a new version: take the active runs towards that shelter
   carrying the item. CLAIMED runs come first (oldest claim first), then PICKED_UP runs with the
   most recent pickup first, as a proxy for least distance covered (there is no GPS). Runs are
   taken until their units cover Δ. A run that already has an open offer counts towards Δ.
3. For each run, the best alternative is the need for that item with `remaining ≥ n` and the
   highest `score`. The distance is measured from the collection point for a CLAIMED run, and
   from the current destination for a PICKED_UP run.
4. The offer is written on the run (no version bump) and pushed to the volunteer. The latency,
   from the need's `updatedAt` to the WebSocket push, is published as `RerouteLatencyMs` and
   appended to `SYS#latency`.
5. A need that rises (or any change to `remaining`) recomputes GSI1SK for available bundles of
   that item. A rise also notifies connected volunteers ("need-rose").
6. Every batch ends with the invariant check, which broadcasts `{type: invariant, drift}`.

## 7. HTTP API (JWT authoriser; local mode accepts dev tokens)

| Route | Role | Lambda |
|---|---|---|
| `GET /health` | none | queries |
| `GET /me` | any | queries |
| `GET /board` | any | queries |
| `GET /shelters/{ns}` | any | queries |
| `GET /points` | any | queries |
| `GET /runs/mine` | volunteer | queries |
| `GET /runs/active` | coordinator | queries |
| `GET /ledger?item=&limit=` | coordinator | queries |
| `GET /invariant` | any | queries |
| `GET /latency` | coordinator | queries |
| `GET /proof/{test}` | coordinator | queries |
| `POST /bundles/{id}/claim` `{nsCode, idempotencyKey}` | volunteer | commands |
| `POST /runs/{id}/pickup` | volunteer (owner) or coordinator | commands |
| `POST /runs/{id}/deliver` | volunteer (owner) | commands |
| `POST /runs/{id}/release` | volunteer (owner) or coordinator | commands |
| `POST /runs/{id}/heartbeat` | volunteer (owner) | commands |
| `POST /runs/{id}/reroute/accept` `{offerId}` | volunteer (owner) | commands |
| `POST /runs/{id}/reroute/decline` `{offerId}` | volunteer (owner) | commands |
| `POST /points/{id}/donations` `{item, qty, bundleSize, idempotencyKey}` | coordinator | commands |
| `POST /needs/parse` `{text}` | desk | needs |
| `PUT /shelters/{ns}/needs` `{items, text?}` | desk | needs |
| `POST /proof/{test}` | coordinator | proof (async fan-out) |
| `POST /replay/policy` | coordinator | proof |

Errors: `{ok: false, code, message: {en, hi}, ...next}`. Codes: `BUNDLE_TAKEN` (409, with
`alternatives`), `NEED_FILLED` (409, with `suggestion`), `LEASE_EXPIRED` (409),
`IDEMPOTENCY_MISMATCH` (409), `OFFER_STALE` (409), `STATE_CONFLICT` (409), `FORBIDDEN` (403),
`NOT_FOUND` (404), `INVALID` (400), `BUSY` (503).

WebSocket messages (server→client): `hello`, `reroute-offer`, `need-rose`, `changed`,
`invariant`, `lease-expired`, `proof`.

## 8. Decisions on points the report leaves open

| Topic | Decision | Why |
|---|---|---|
| Who confirms "handed over" | The volunteer's *Picked up* tap or the point screen's *Handed over* tap. Both call the same pickup command. | §6.3 gives both personas a pickup action, and §7.2 has three Cognito groups. Point keepers sign in as `coordinator`. |
| Bundles | A bundle is a fixed set of units of one or more items at one point. Seeds use single-item bundles. | Report: "bundle B with n blankets". |
| Need text meaning | The number is "still needed tonight, including what is on the way". | Matches "ab sirf 5 kambal chahiye" in the demo script. |
| Shelter coordinates | DUSIB publishes none. A locality gazetteer gives approximate coordinates, and unmatched names fall back to the city centre with `geoPrecision: city`. | §6.5: "labelled approximate". |
| Zones | Five zones (central, north, south, east, west) by distance and bearing from Connaught Place. | GSI1PK needs a zone. |
| Replay | The app's demo state is a simulated night on the latest real DUSIB occupancy and the live forecast. The banner says which parts are simulated. | §6.5, §7.1 honesty. |
| Local mode | `npm run dev` runs the same domain code against an in-memory store that applies the same transaction semantics (atomic ops, indexed cancellation reasons, client tokens). Timers stand in for Step Functions, an in-process change feed for Streams, and the `ws` package for API Gateway WebSockets. | Makes the app usable with no AWS account. The proof numbers that count are the ones run on deployed AWS. |
