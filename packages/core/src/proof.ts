import { computeInvariant } from './invariant';
import type { Item } from './items';
import { GSI, K } from './keys';
import type { KhataService } from './service';
import type { Store } from './store';
import type { Actor, CollectionPoint, LedgerEvent, Need, Run, Shelter } from './types';
import { mulberry32, newId, newKey, percentile, sleep } from './util';

/**
 * Evaluation protocol (report §8, spec E1-E6) as runnable code. Each test builds its own
 * test-zone fixture (never visible on the board), runs the scenario through the same
 * KhataService the API uses, and returns measured numbers. Locally it runs against the
 * in-memory store; deployed, the proof Lambda runs it against DynamoDB (Lambda fan-out).
 */
export const PROOF_TESTS = ['E1', 'E2', 'E3', 'E4', 'E5', 'E6'] as const;
export type ProofTest = (typeof PROOF_TESTS)[number];

export interface ProofResult {
  test: ProofTest;
  title: string;
  pass: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  metrics: Record<string, number | string | boolean | null>;
  notes: string[];
  backend: Store['kind'];
}

export interface ProofKit {
  store: Store;
  /** Test-mode service (config.test = true) with the 60 s lease used by E3 and E5. */
  service: KhataService;
  /** Optional test-mode service with the production lease, so slow runs of E1/E2/E4/E6 are not cut short by expiry. */
  longService?: KhataService;
  log?: (msg: string) => void;
}

const coordinator: Actor = { userId: 'proof-coordinator', name: 'Proof coordinator', roles: ['coordinator'] };
const desk: Actor = { userId: 'proof-desk', name: 'Proof desk', roles: ['desk'] };
const vol = (i: number): Actor => ({ userId: `proof-vol-${i}`, name: `Proof volunteer ${i}`, roles: ['volunteer'] });

interface Fixture {
  tag: string;
  pointId: string;
  shelters: string[];
  bundleIds: string[];
  item: Item;
}

async function makeFixture(kit: ProofKit, opts: { bundles: number; bundleSize: number; needs: number[]; item?: Item }): Promise<Fixture> {
  const tag = newId('').slice(0, 6).toUpperCase();
  const item = opts.item ?? 'blanket';
  const now = new Date().toISOString();
  const point: CollectionPoint = {
    ...K.point(`TP${tag}`),
    GSI1PK: GSI.points(true),
    GSI1SK: `TP${tag}`,
    entity: 'point',
    pointId: `TP${tag}`,
    name: `Proof point ${tag}`,
    nameHi: `प्रूफ़ पॉइंट ${tag}`,
    lat: 28.6315,
    lon: 77.2167,
    zone: 'test',
    demo: true,
    test: true,
  };
  await kit.store.put(point);
  const shelters: string[] = [];
  for (let i = 0; i < opts.needs.length; i++) {
    const ns = `T${tag}${i}`;
    const s: Shelter = {
      ...K.shelter(ns),
      GSI1PK: GSI.shelters(true),
      GSI1SK: ns,
      entity: 'shelter',
      nsCode: ns,
      name: `Proof shelter ${tag}-${i}`,
      type: 'Test',
      cluster: null,
      capacity: 100,
      nightOcc: [80],
      nightDates: [now.slice(0, 10)],
      lastNightOcc: 80 - i * 10,
      lastNightDate: now.slice(0, 10),
      operational: true,
      lat: 28.6315 + i * 0.01,
      lon: 77.2167 + i * 0.01,
      geoPrecision: 'locality',
      geoLabel: 'test',
      zone: 'test',
      source: 'proof fixture',
      sourceUrl: '',
      sourceUpdatedAt: null,
      fetchedAt: now,
      tMinTonight: 6 + i,
      coldestHour: null,
      forecastFetchedAt: null,
      test: true,
    };
    await kit.store.put(s);
    shelters.push(ns);
    const r = await kit.service.updateNeeds(desk, ns, { [item]: opts.needs[i]! });
    if (!r.ok) throw new Error(`fixture need failed: ${r.code}`);
  }
  const bundleIds: string[] = [];
  let left = opts.bundles;
  while (left > 0) {
    const count = Math.min(50, left);
    const r = await kit.service.donate(coordinator, {
      pointId: point.pointId,
      item,
      qty: count * opts.bundleSize,
      bundleSize: opts.bundleSize,
      idempotencyKey: newKey(),
      bundlePrefix: `T${tag}-`,
    });
    if (!r.ok) throw new Error(`fixture donation failed: ${r.code}`);
    bundleIds.push(...r.bundles.map((b) => b.bundleId));
    left -= count;
  }
  return { tag, pointId: point.pointId, shelters, bundleIds, item };
}

async function cleanupRuns(kit: ProofKit, runIds: Iterable<string>) {
  for (const runId of runIds) {
    const run = await kit.store.get<Run>(K.run(runId), true);
    if (run?.status === 'CLAIMED') await kit.service.release(coordinator, runId, 'release');
  }
}

async function invariantNow(kit: ProofKit) {
  return computeInvariant(await kit.store.scanAll());
}

function result(test: ProofTest, title: string, started: number, pass: boolean, metrics: ProofResult['metrics'], notes: string[], kit: ProofKit): ProofResult {
  const finished = Date.now();
  return {
    test,
    title,
    pass,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date(finished).toISOString(),
    durationMs: finished - started,
    metrics,
    notes,
    backend: kit.store.kind,
  };
}

/** E1: N concurrent claims on one bundle → exactly 1 success, N−1 conflicts. */
export async function proofRace(kit: ProofKit, n = 50): Promise<ProofResult> {
  const started = Date.now();
  const svc = kit.longService ?? kit.service;
  const fx = await makeFixture(kit, { bundles: 1, bundleSize: 1, needs: [10] });
  const bundleId = fx.bundleIds[0]!;
  const results = await Promise.all(
    Array.from({ length: n }, (_, i) => svc.claim(vol(i), { bundleId, nsCode: fx.shelters[0]!, idempotencyKey: newKey() })),
  );
  const ok = results.filter((r) => r.ok);
  const conflicts = results.filter((r) => !r.ok && r.code === 'BUNDLE_TAKEN').length;
  const other = results.filter((r) => !r.ok && r.code !== 'BUNDLE_TAKEN').map((r) => (!r.ok ? r.code : ''));
  const inv = await invariantNow(kit);
  await cleanupRuns(kit, ok.map((r) => (r.ok ? r.run.runId : '')));
  const pass = ok.length === 1 && conflicts === n - 1 && inv.doubleClaims === 0 && inv.drift === 0;
  return result('E1', `Single-bundle race: ${n} concurrent claims`, started, pass, {
    concurrentClaims: n,
    successes: ok.length,
    conflicts,
    otherOutcomes: other.length,
    doubleClaims: inv.doubleClaims,
    drift: inv.drift,
  }, other.length ? [`other outcomes: ${[...new Set(other)].join(', ')}`] : [], kit);
}

/** E2: 100 one-unit claims against a need with remaining = 10. */
export async function proofSaturation(kit: ProofKit, claims = 100, remaining = 10): Promise<ProofResult> {
  const started = Date.now();
  const svc = kit.longService ?? kit.service;
  const fx = await makeFixture(kit, { bundles: claims, bundleSize: 1, needs: [remaining] });
  const ns = fx.shelters[0]!;
  const results = await Promise.all(
    fx.bundleIds.map((bundleId, i) => svc.claim(vol(i), { bundleId, nsCode: ns, idempotencyKey: newKey() })),
  );
  const ok = results.filter((r) => r.ok);
  const filled = results.filter((r) => !r.ok && r.code === 'NEED_FILLED').length;
  const need = await kit.store.get<Need>(K.need(ns, fx.item), true);
  const inv = await invariantNow(kit);
  await cleanupRuns(kit, ok.map((r) => (r.ok ? r.run.runId : '')));
  const pass = need?.committed === remaining && need?.remaining === 0 && ok.length === remaining && inv.drift === 0;
  return result('E2', `Need saturation: ${claims} claims vs remaining = ${remaining}`, started, pass, {
    claims,
    successes: ok.length,
    needFilled: filled,
    committed: need?.committed ?? null,
    remaining: need?.remaining ?? null,
    drift: inv.drift,
  }, [], kit);
}

/** E3: random claim/release/pickup/deliver/need-change storm; drift must be 0 after every batch. */
export async function proofStorm(kit: ProofKit, ops = 500, batchSize = 25, maxMs = 120_000): Promise<ProofResult> {
  const started = Date.now();
  const fx = await makeFixture(kit, { bundles: 40, bundleSize: 2, needs: [30, 30, 30] });
  const rng = mulberry32(2026);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rng() * xs.length)]!;
  const runs: { runId: string; owner: Actor }[] = [];
  const counts: Record<string, number> = { claim: 0, pickup: 0, deliver: 0, release: 0, need: 0, okClaims: 0 };
  const drifts: number[] = [];
  let done = 0;
  let doubleClaims = 0;
  while (done < ops && Date.now() - started < maxMs) {
    const batch = Array.from({ length: Math.min(batchSize, ops - done) }, async () => {
      const r = rng();
      if (r < 0.35 || runs.length === 0) {
        counts.claim!++;
        const owner = vol(Math.floor(rng() * 10));
        const res = await kit.service.claim(owner, { bundleId: pick(fx.bundleIds), nsCode: pick(fx.shelters), idempotencyKey: newKey() });
        if (res.ok && !res.replay) {
          counts.okClaims!++;
          runs.push({ runId: res.run.runId, owner });
        }
      } else if (r < 0.55) {
        counts.pickup!++;
        const x = pick(runs);
        await kit.service.pickup(x.owner, x.runId);
      } else if (r < 0.7) {
        counts.deliver!++;
        const x = pick(runs);
        await kit.service.deliver(x.owner, x.runId);
      } else if (r < 0.85) {
        counts.release!++;
        const x = pick(runs);
        await kit.service.release(x.owner, x.runId, 'release');
      } else {
        counts.need!++;
        await kit.service.updateNeeds(desk, pick(fx.shelters), { [fx.item]: Math.floor(rng() * 40) });
      }
    });
    await Promise.all(batch);
    done += batch.length;
    const inv = await invariantNow(kit);
    drifts.push(inv.drift);
    doubleClaims = Math.max(doubleClaims, inv.doubleClaims);
  }
  await cleanupRuns(kit, runs.map((r) => r.runId));
  const finalInv = await invariantNow(kit);
  const pass = done === ops && drifts.every((d) => d === 0) && finalInv.drift === 0 && doubleClaims === 0;
  return result('E3', `Mixed storm: ${ops} random operations in batches of ${batchSize}`, started, pass, {
    operations: done,
    batches: drifts.length,
    maxDriftAfterBatch: Math.max(0, ...drifts),
    finalDrift: finalInv.drift,
    doubleClaims,
    ...counts,
  }, done < ops ? [`stopped at the ${maxMs / 1000}s limit`] : [], kit);
}

/** E4: one idempotency key replayed 5 times → a single ledger event. */
export async function proofIdempotency(kit: ProofKit): Promise<ProofResult> {
  const started = Date.now();
  const svc = kit.longService ?? kit.service;
  const fx = await makeFixture(kit, { bundles: 1, bundleSize: 1, needs: [5, 5] });
  const key = newKey();
  const input = { bundleId: fx.bundleIds[0]!, nsCode: fx.shelters[0]!, idempotencyKey: key };
  const first = await svc.claim(vol(1), input);
  const second = await svc.claim(vol(1), input);
  const rest = await Promise.all([1, 2, 3].map(() => svc.claim(vol(1), input)));
  const all = [first, second, ...rest];
  const runIds = new Set(all.map((r) => (r.ok ? r.run.runId : `fail:${r.code}`)));
  const runId = first.ok ? first.run.runId : '';
  const events = (await kit.store.query<LedgerEvent>(`LEDGER#${fx.item}`)).filter((e) => e.runId === runId && e.cause === 'claim');
  const mismatch = await svc.claim(vol(1), { ...input, nsCode: fx.shelters[1]! });
  await cleanupRuns(kit, [runId]);
  const pass = all.every((r) => r.ok) && runIds.size === 1 && events.length === 1 && !mismatch.ok && mismatch.code === 'IDEMPOTENCY_MISMATCH';
  return result('E4', 'Idempotency: one key replayed 5 times', started, pass, {
    replays: all.length,
    successes: all.filter((r) => r.ok).length,
    distinctRuns: runIds.size,
    claimLedgerEvents: events.length,
    changedParamsOutcome: mismatch.ok ? 'accepted (wrong)' : mismatch.code,
  }, [], kit);
}

/** E5: 60-second lease → release within 70 s; late pickup rejected with a clear message. */
export async function proofLease(kit: ProofKit, timeoutMs = 100_000): Promise<ProofResult> {
  const started = Date.now();
  const fx = await makeFixture(kit, { bundles: 1, bundleSize: 1, needs: [5] });
  const claim = await kit.service.claim(vol(7), { bundleId: fx.bundleIds[0]!, nsCode: fx.shelters[0]!, idempotencyKey: newKey() });
  if (!claim.ok) return result('E5', 'Lease expiry', started, false, { claim: claim.code }, ['claim failed'], kit);
  const runId = claim.run.runId;
  const claimedAt = Date.parse(claim.run.claimedAt);
  let released: Run | undefined;
  // One "still coming" heartbeat early on, so it is the 60 s lease (not the heartbeat window) that fires.
  const heartbeatAt = Math.min(20_000, (claim.run.leaseSeconds * 1000) / 3);
  let heartbeatSent = false;
  while (Date.now() - started < timeoutMs) {
    await sleep(Math.min(1000, heartbeatAt));
    if (!heartbeatSent && Date.now() - claimedAt >= heartbeatAt) {
      heartbeatSent = true;
      await kit.service.heartbeat(vol(7), runId);
    }
    const r = await kit.store.get<Run>(K.run(runId), true);
    if (r?.status === 'RELEASED') {
      released = r;
      break;
    }
  }
  const releaseSeconds = released?.releasedAt ? (Date.parse(released.releasedAt) - claimedAt) / 1000 : null;
  const late = await kit.service.pickup(vol(7), runId);
  const bundleBack = (await kit.store.get<{ status: string }>(K.bundle(fx.bundleIds[0]!), true))?.status;
  const pass = releaseSeconds != null && releaseSeconds <= 70 && !late.ok && late.code === 'LEASE_EXPIRED' && bundleBack === 'AVAILABLE';
  return result('E5', `Lease expiry: ${claim.run.leaseSeconds}s lease, ${claim.run.heartbeatSeconds}s heartbeat`, started, pass, {
    leaseSeconds: claim.run.leaseSeconds,
    heartbeatSeconds: claim.run.heartbeatSeconds,
    releasedAfterSeconds: releaseSeconds,
    releaseCause: released?.releaseCause ?? null,
    heartbeatSent,
    latePickup: late.ok ? 'accepted (wrong)' : late.code,
    latePickupMessage: late.ok ? '' : late.message.en,
    bundleStatusAfter: bundleBack ?? null,
  }, [], kit);
}

/** E6: 30 need cuts; time from the need write until the re-route offer is on the run. */
export async function proofRerouteLatency(kit: ProofKit, cuts = 30, timeoutMs = 10_000): Promise<ProofResult> {
  const started = Date.now();
  const svc = kit.longService ?? kit.service;
  const fx = await makeFixture(kit, { bundles: cuts, bundleSize: 1, needs: [100, 100, 100] });
  const [a] = fx.shelters as [string];
  const runIds: string[] = [];
  for (let i = 0; i < cuts; i++) {
    const r = await svc.claim(vol(i % 10), { bundleId: fx.bundleIds[i]!, nsCode: a, idempotencyKey: newKey() });
    if (r.ok) runIds.push(r.run.runId);
  }
  const latencies: number[] = [];
  let missed = 0;
  for (let i = 0; i < runIds.length; i++) {
    // Each cut leaves the shelter over-committed by one more unit → one more offer.
    const t0 = Date.now();
    const res = await kit.service.updateNeeds(desk, a, { [fx.item]: runIds.length - (i + 1) });
    if (!res.ok) continue;
    const updatedAt = res.needs[0]!.updatedAt;
    let seen = false;
    while (Date.now() - t0 < timeoutMs) {
      const runs = await kit.store.queryIndex<Run>('GSI1', GSI.dest(a));
      if (runs.some((r) => r.offer?.needUpdatedAt === updatedAt)) {
        seen = true;
        break;
      }
      await sleep(25);
    }
    if (seen) latencies.push(Date.now() - t0);
    else missed++;
  }
  await cleanupRuns(kit, runIds);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const pass = latencies.length === cuts && p95 != null && p95 < 3000;
  return result('E6', `Re-route latency: ${cuts} need cuts`, started, pass, {
    cuts,
    offersObserved: latencies.length,
    missed,
    p50Ms: p50,
    p95Ms: p95,
    maxMs: latencies.length ? Math.max(...latencies) : null,
  }, ['Measured from the need write to the offer being readable on the run (polled every 25 ms). WebSocket delivery time is measured separately by the load-test script.'], kit);
}

export async function runProof(kit: ProofKit, test: ProofTest, opts: { n?: number } = {}): Promise<ProofResult> {
  switch (test) {
    case 'E1':
      return proofRace(kit, opts.n ?? 50);
    case 'E2':
      return proofSaturation(kit);
    case 'E3':
      return proofStorm(kit);
    case 'E4':
      return proofIdempotency(kit);
    case 'E5':
      return proofLease(kit);
    case 'E6':
      return proofRerouteLatency(kit);
  }
}
