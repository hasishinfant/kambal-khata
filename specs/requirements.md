# Kambal Khata: requirements

Source: *Winter Logistics for Delhi's Night Shelters … Kambal Khata, a Custody-Ledger System on AWS*,
Version 2, 18 December 2026 ("the report"). Section numbers below refer to the report.

Every requirement has an ID. Code comments and test names cite these IDs, and
[`traceability.md`](traceability.md) maps each one to its implementation and its tests.

## Problem (report §6)

> On cold Delhi nights, donated blankets and jackets reach the wrong night shelters, arrive twice,
> or arrive too late, because no one holds an exact, shared count of where each unit is and what
> each shelter still needs.

The system must keep the count of every unit exact under concurrent actions and changing needs,
and re-direct in-transit units within seconds when a shelter's need changes, prioritising
shelters facing the coldest hours.

## L: custody ledger (§7.1, Figure 5)

| ID | Requirement |
|---|---|
| L1 | A unit is always in exactly one custody state: `AT_POINT`, `RESERVED`, `IN_TRANSIT`, `DELIVERED`. |
| L2 | Every state transition is one `TransactWriteItems` (all-or-nothing) that includes its ledger event(s). Transitions: claim (point→reserved), pickup (reserved→in transit), deliver (in transit→delivered), lease timeout / release (reserved→point), re-route (destination change, same state). |
| L3 | Invariant per item: `donated = at point + reserved + in transit + delivered`. It is recomputed from the ledger and from the materialised counters, and the difference is published as `StockDriftUnits`, which must be 0. |
| L4 | The ledger is append-only: events are written with `attribute_not_exists` and never updated or deleted. Event: `from, to, qty, actor, cause, idempotencyKey`. |

## C: claims (§7.4)

| ID | Requirement |
|---|---|
| C1 | A claim is one transaction: `[0]` bundle `status=AVAILABLE AND version=:v`; `[1]` need `remaining >= :n` (remaining is decremented and committed incremented in the same update); `[2]` run `attribute_not_exists(PK)`; `[3]` ledger event point→reserved, cause=claim. Point stock moves available→reserved in the same transaction. |
| C2 | `TransactionCanceledException` is read by `CancellationReasons` index and turned into a next action, not an error: bundle failed → "Kisi aur ne le liya / Someone else claimed this" plus 3 nearby bundles; need failed → "This shelter's need was just filled; redirect to <best shelter>?". |
| C3 | Idempotency: `ClientRequestToken = key`. The same key within 10 minutes is a harmless retry; the same key with changed parameters is `IdempotentParameterMismatch` (HTTP 409). An `IDEMP#<key>` item with TTL keeps the guarantee after 10 minutes. 5 identical retries give 1 effect. |
| C4 | A cancellation caused only by `TransactionConflict` is retried with jittered back-off; no other reason is retried. |

## S: leases (§7.4 "Lease")

| ID | Requirement |
|---|---|
| S1 | A successful claim starts a Step Functions **Standard** execution whose `waitForTaskToken` task has `TimeoutSeconds` = pickup window (45 min; 60 s in test mode) and a shorter `HeartbeatSeconds`. |
| S2 | Pickup is a conditional transaction followed by `SendTaskSuccess`. |
| S3 | On timeout a `Catch` runs a release transaction conditioned on `status = CLAIMED`, `claimedBy = V` and the current version, so a late pickup and a release cannot both apply. The release restores `remaining` and writes a `lease-expired` ledger event. |
| S4 | A late pickup after release is rejected with a clear message. |

## D: delivery (§7.4)

| ID | Requirement |
|---|---|
| D1 | Delivery is a transaction conditioned on the run's version, so a re-route and a delivery arriving together cannot both succeed. |

## N: needs (§6.3, §7.2, §7.6)

| ID | Requirement |
|---|---|
| N1 | Only shelter desks edit needs. A need stores `requested, remaining, committed, delivered, version, updatedAt, urgency`. `remaining` is stored explicitly, because DynamoDB conditions cannot evaluate arithmetic. |
| N2 | Free-text needs in Hindi or English ("aaj raat 20 kambal aur 10 bachchon ki jacket chahiye") are parsed by a deterministic lexicon parser (kambal, razai, jacket, sweater, topi, moze; Hindi and English numerals). Bedrock is optional and only *proposes* a reading; the caretaker confirms before anything is written. No model output can change stock. |
| N3 | When a caretaker lowers a need below what is already committed, the shelter is over-committed by Δ and the version increments. |

## R: re-planning (§7.5)

| ID | Requirement |
|---|---|
| R1 | DynamoDB Streams deliver each need change to the re-planner. If Δ > 0, affected runs are chosen (not-yet-picked-up first, then in-transit with the least distance covered) and each is offered the best alternative shelter by the urgency score. |
| R2 | The offer is pushed over the WebSocket API. Accepting runs one transaction: decrement the old shelter's committed, decrement the new shelter's remaining if `remaining ≥ n`, update the run on its version, append a ledger event. |
| R3 | If a need rises, urgency is raised, the board re-sorts (GSI1 sort key) and idle volunteers are notified. |
| R4 | On every Stream batch the invariant checker recomputes totals from the ledger and publishes `StockDriftUnits` (and `DoubleClaims`). |

## U: urgency (§7.5 step 3)

| ID | Requirement |
|---|---|
| U1 | Deterministic score from: shortfall ratio (remaining / requested), cold factor (degrees below 10 °C of tonight's minimum), hours until the coldest hour, last-night occupancy ratio, minus a distance penalty. Weights are published and labelled heuristic. |

## I: ingest (§6.5, §7.2)

| ID | Requirement |
|---|---|
| I1 | EventBridge Scheduler runs a daily DUSIB ingest: shelter list, NS codes, capacity, type, 7-night occupancy. Contact names and phone numbers are dropped and never stored. On failure the last good snapshot is kept and shown stale with its fetch time. A snapshot is committed as a fixture. |
| I2 | EventBridge Scheduler runs an hourly Open-Meteo refresh: tonight's minimum temperature and coldest hour at geocoded shelter coordinates, labelled approximate. |

## A: access (§7.2)

| ID | Requirement |
|---|---|
| A1 | Cognito with three groups: `volunteer` (claims), `desk` (edits needs), `coordinator` (audits). The HTTP API uses a JWT authoriser and every route checks the role. |

## UI: usability and honesty (§6.3, §7.1, §7.6)

| ID | Requirement |
|---|---|
| UI1 | Hindi/English toggle on every screen. |
| UI2 | Volunteer flow has three states only (Claimed, Picked up, Delivered), large tap targets and one action per screen. |
| UI3 | Conflicts are phrased as next actions. |
| UI4 | A running "drift = 0" badge. |
| UI5 | Source and age on every number (DUSIB fetch time, forecast fetch time, "demo stock"). |
| UI6 | A permanent banner in replay mode. |
| UI7 | Coordinator board ranked by tonight's minimum temperature and real occupancy, with an OpenStreetMap map, and a ledger audit view. |
| UI8 | Shelter desk posts free-text needs and sees what is committed and delivered. The collection-point screen shows large stock numbers and a single "handed over" confirmation. |
| UI9 | No caretaker phone numbers are shown anywhere. |

## M: metrics (§7.2)

| ID | Requirement |
|---|---|
| M1 | Embedded-metric-format metrics: `StockDriftUnits`, `DoubleClaims`, `ClaimSuccess`, `ClaimConflicts`, `RerouteLatencyMs`, `LeaseReleased`. A CloudWatch alarm fires on non-zero drift. A dashboard shows them. |

## F: failure handling (§7.6, §10)

| ID | Requirement |
|---|---|
| F1 | Retries and Stream redelivery are harmless: every write is guarded by a version condition or a ledger event ID. |
| F2 | WebSocket disconnects: the client re-fetches state on reconnect; the server is the only source of truth. If the WebSocket is unavailable the client falls back to 2-second polling and says so. |
| F3 | DUSIB outage or format change: keep the last good snapshot, flagged stale. Bedrock unavailable: the lexicon parser is used. |

## E: evaluation (§6.4, §8)

| ID | Test | Pass condition |
|---|---|---|
| E1 | 50, then 200, concurrent claims on one bundle | exactly 1 success, N−1 conflicts |
| E2 | 100 claims of 1 unit against a need with remaining = 10 | committed = 10, remaining = 0 |
| E3 | 500 random claim/release/pickup/deliver/need-change operations | drift = 0 after every batch |
| E4 | one key replayed 5 times | a single ledger event |
| E5 | 60-second lease | release within 70 s; late pickup rejected with a clear message |
| E6 | 30 need cuts | p50 and p95 re-route latency reported; p95 < 3 s |
| E7 | replay of one night on real shelters and forecasts, same seeded stock | urgency policy vs first-come-first-served, "urgent need met before the coldest hour", reported as simulation |

Integration tests run against real DynamoDB in a separate test table, because DynamoDB Local does not
reproduce transaction-conflict behaviour faithfully. Unit tests cover the urgency score, the parser
and the invariant.
