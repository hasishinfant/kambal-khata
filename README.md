# Kambal Khata 

[![CI](https://github.com/hasishinfant/kambal-khata/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hasishinfant/kambal-khata/actions/workflows/ci.yml)

A custody ledger for donated blankets and jackets going to Delhi's night shelters. Every unit is
always in exactly one place: at a collection point, held for a volunteer, on the road, or
delivered.

**Live app:** https://main.d2l1f4206tge2u.amplifyapp.com (one-tap demo sign-in for every role)

## The problem

Every winter, Delhi's night shelters run by DUSIB (383 of them) fill up on the coldest nights,
and people, NGOs and volunteer groups donate blankets, quilts and jackets to them. The donations
are generous but uncoordinated:

* **Nobody shares one count.** Collection points, volunteers and shelter caretakers each keep
  their own tally, on paper or in chat groups, so no one can say where a given blanket is.
* **Two volunteers go for the same bundle**, or several groups deliver to the same well-known
  shelter while a colder, fuller one a few kilometres away gets nothing.
* **Needs change during the night.** When a shelter says it now needs fewer, the volunteer already
  on the road has no way to hear it and redirect to where the need still is.
* **Mistakes are invisible.** Without a ledger, a lost or double-counted unit is never noticed.

## What Kambal Khata solves

* **One shared, append-only ledger.** Every movement (donated, held, picked up, delivered,
  re-routed, released) is a ledger line. Nothing is edited or deleted, and the books must always
  balance: `donated = at point + held + on the road + delivered`. The balance is checked
  continuously and shown on every screen as "Ledger balanced 0".
* **Exactly one winner per bundle.** When several volunteers tap the same bundle, one gets it and
  the others are immediately shown nearby bundles that are still free.
* **A claim is a time-limited lease.** A volunteer has 45 minutes to pick up. If they don't, the
  bundle goes back on the board automatically, and a late pickup is refused.
* **Urgency-first allocation.** Bundles are ranked by how cold tonight will be at each shelter,
  how full it was last night, how soon the coldest hour comes and how much is still missing,
  using real DUSIB occupancy and the Open-Meteo forecast.
* **Live re-routing.** When a shelter desk lowers its need, any volunteer already heading there
  with surplus is offered the most urgent shelter that still needs it, within a second.
* **Built for the people using it:** shelter desks write needs the way they speak, in Hindi or
  English ("ab sirf 5 kambal chahiye"), and confirm a table before anything is saved. Every
  screen is bilingual, readable outdoors and works on a phone.

Four screens: **Volunteer** (claim, pick up, deliver), **Shelter desk** (post needs, see who is
coming), **Collection point** (record donations, hand over bundles) and **Coordinator board**
(ranked shelters, map, ledger, live proof tests).

### How it works

<table>
<tr><td align="center" valign="top"><img src="docs/screenshots/05-desk.png" alt="Shelter desk" width="120"><br><sub><b>1.</b> Shelter desk posts tonight's need</sub></td><td align="center" valign="top"><img src="docs/screenshots/01-bundles.png" alt="Volunteer bundle list" width="120"><br><sub><b>2.</b> Volunteer sees bundles, most urgent first</sub></td><td align="center" valign="top"><img src="docs/screenshots/02-claimed.png" alt="Claim confirmed" width="120"><br><sub><b>3.</b> Claims one: 45 min to pick up</sub></td><td align="center" valign="top"><img src="docs/screenshots/04-race-lost.png" alt="Lost race" width="120"><br><sub><b>4.</b> Two tap the same bundle: the other gets nearby ones</sub></td></tr>
<tr><td align="center" valign="top"><img src="docs/screenshots/03-lease.png" alt="Lease countdown" width="120"><br><sub><b>5.</b> Picks up before the lease runs out</sub></td><td align="center" valign="top"><img src="docs/screenshots/06-reroute.png" alt="Re-route offer" width="120"><br><sub><b>6.</b> Need drops: re-routed live</sub></td><td align="center" valign="top"><img src="docs/screenshots/07-slide.png" alt="Slide to hand in" width="120"><br><sub><b>7.</b> Slides to confirm hand-in</sub></td><td align="center" valign="top"><img src="docs/screenshots/08-delivered.png" alt="Delivered" width="120"><br><sub><b>8.</b> Delivered, ledger balanced</sub></td></tr>
<tr><td colspan="2" align="center" valign="top"><img src="docs/screenshots/09-board.jpg" alt="Coordinator board" width="360"><br><sub><b>9.</b> Coordinator board: live impact, ranked shelters, map</sub></td><td colspan="2" align="center" valign="top"><img src="docs/screenshots/10-proof.jpg" alt="Proof tests on AWS" width="360"><br><sub><b>10.</b> Live proof tests E1–E6 passing on AWS</sub></td></tr>
</table>

## Test cases solved

Seven evaluation tests, run against the deployed AWS stack (DynamoDB, Step Functions, Lambda in
`eu-north-1`) and against an in-memory store with the same transaction rules. All pass on both.

| Test | What it proves | Pass condition | Result on AWS |
|---|---|---|---|
| E1 | Race on one bundle | 200 concurrent claims on one bundle: exactly 1 success, no double claim | 1 success, 199 conflicts, 0 double claims, drift 0 (4.0 s) |
| E2 | Need saturation | 100 one-unit claims against a remaining need of 10 | 10 committed, 90 told "need filled", 0 remaining, drift 0 |
| E3 | Mixed storm | 500 random claims, pickups, deliveries, releases and need changes: drift 0 after every batch | 500 operations in 20 batches, maximum drift 0, 0 double claims (9.4 s) |
| E4 | Idempotency | One request replayed 5 times: one ledger event | 5 replays, 1 run, 1 ledger event; a changed request is refused (`IDEMPOTENCY_MISMATCH`) |
| E5 | Lease expiry | 60 s lease: released within 70 s, late pickup refused | Released by Step Functions after 60.4 s; late pickup refused (`LEASE_EXPIRED`) |
| E6 | Re-route latency | 30 need cuts: an offer for each, p95 under 3 s | 30 offers; p50 252 ms, p95 341 ms, max 583 ms |
| E7 | Urgency vs first come, first served | Same night, same stock, two policies (simulation) | See below |

E1–E4 also run as integration tests against a real DynamoDB table (`npm run test:it`, 4 of 4
pass), and the full unit suite (104 tests) runs on every push in CI.

**E7, urgency vs first come, first served.** A replay of the night on the real shelters and
forecast, with the same stock. With 6 volunteers from 19:00 there is time for everything and the
two policies tie (92.9% of urgent shelters' need met before their coldest hour). When volunteers
are scarce, allocating by urgency matters:

| Volunteers, start | First come, first served | Urgency |
|---|---|---|
| 1 from 19:00 | 53.6% | 85.7% |
| 1 from 23:00 | 32.1% | 67.9% |
| 2 from 23:00 | 75.0% | 85.7% |
| 3 from 23:00 | 85.7% | 92.9% |

This is a simulation with stated assumptions (18 km/h, 8 min handover, road factor 1.3, fixed
random seed).

## Architecture

```mermaid
flowchart LR
  phone[Phones: volunteer, desk, point, coordinator] -->|HTTPS + Cognito JWT| http[HTTP API]
  phone <-->|WebSocket| ws[WebSocket API]
  http --> cmd[commands λ] & needs[needs λ] & q[queries λ] & proof[proof λ]
  cmd & needs & proof --> ddb[(DynamoDB single table)]
  q --> ddb
  cmd -->|StartExecution| sfn[Step Functions lease]
  sfn -->|register / expire| lease[lease λ] --> ddb
  ddb -->|Streams, filtered| rp[re-planner λ]
  rp --> ddb
  rp -->|offers, drift| ws
  sched[EventBridge Scheduler] --> ingest[ingest λ] --> ddb
  ingest -.-> dusib[DUSIB report] & meteo[Open-Meteo]
  needs -.->|optional| bedrock[Bedrock]
  rp & cmd -->|EMF| cw[CloudWatch alarm + dashboard]
  amplify[Amplify Hosting] --> phone
```

**How correctness is enforced**

* **A claim is one DynamoDB `TransactWriteItems`.** The bundle must still be available at the
  version the volunteer saw, the shelter must still need that many, the stock must still be
  there, and the ledger event is written in the same transaction. If it is cancelled, the
  cancellation reasons say which condition failed, and that decides the answer: "taken, here are
  others" or "filled, take it here instead".
* **Retries are harmless.** Each tap carries an idempotency key, used as the transaction's
  `ClientRequestToken` plus an `IDEMP#` record, so a replay returns the same result and a changed
  request is refused.
* **The lease is a Step Functions Standard execution** waiting on a task token for 45 minutes
  with a 30-minute heartbeat. Pickup completes it; a timeout runs a conditional release, so a late
  pickup and a release can never both apply.
* **Re-planning is driven by DynamoDB Streams.** A need change reaches the re-planner, which
  writes an offer and pushes it over the WebSocket API. Accepting moves the commitment in one
  transaction, and delivery is conditioned on the destination the volunteer saw.
* **The ledger is audited continuously.** After every stream batch and every 5 minutes, the
  balance is recomputed from the ledger and the counters and published as `StockDriftUnits`; a
  CloudWatch alarm fires on any drift above 0.

**AWS services**

| Service | Role |
|---|---|
| DynamoDB (single table, on-demand) | Ledger, stock, needs, bundles and runs; conditional transactions give exactly one winner |
| DynamoDB Streams | Feed the re-planner and the invariant checker |
| Step Functions Standard | 45-minute lease per claim, with heartbeat and timeout |
| API Gateway HTTP API + Lambda | Commands and queries behind a Cognito JWT authoriser |
| API Gateway WebSocket | Live offers, lease expiry and the ledger badge pushed to phones |
| Cognito | Volunteer, shelter desk and coordinator roles |
| EventBridge Scheduler | Daily DUSIB ingest, hourly forecast, invariant check every 5 minutes |
| CloudWatch | Drift and double-claim metrics, alarm and dashboard |
| Bedrock (optional) | Suggests a second reading of a desk's note; the caretaker confirms, it never writes stock |
| Amplify Hosting | Serves the static Next.js web app |

**Code layout**

```
packages/core     domain: ledger service, store port, in-memory store, parser, urgency, re-planner, proof tests, replay
packages/backend  Lambda handlers, DynamoDB store, AWS adapters, local server
packages/web      Next.js web app: volunteer, desk, point and board screens, Hindi and English
packages/infra    AWS CDK stack
data/             DUSIB occupancy and forecast snapshots (no contact details)
specs/            requirements, design decisions and requirement-to-test traceability
```

Data: shelter occupancy © Delhi Urban Shelter Improvement Board (public occupancy report);
forecasts from Open-Meteo (CC BY 4.0); map tiles © OpenStreetMap contributors. Code licensed
under MIT, see [`LICENSE`](LICENSE).
