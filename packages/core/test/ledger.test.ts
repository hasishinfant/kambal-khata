import { afterEach, describe, expect, it } from 'vitest';
import {
  type Bundle,
  comparePolicies,
  computeInvariant,
  IdempotentParameterMismatch,
  K,
  KhataService,
  MemoryStore,
  type Need,
  type PointStock,
  proofIdempotency,
  proofLease,
  proofRace,
  proofRerouteLatency,
  proofSaturation,
  proofStorm,
  type Run,
  TxCancelled,
  newKey,
} from '../src';
import { aman, anyDesk, coord, makeWorld, ritu, settle, sunita, TimerLeases } from './helpers';

const worlds: { leases: TimerLeases }[] = [];
afterEach(() => worlds.splice(0).forEach((w) => w.leases.stopAll()));
async function world(...args: Parameters<typeof makeWorld>) {
  const w = await makeWorld(...args);
  worlds.push(w);
  return w;
}

describe('MemoryStore transaction semantics', () => {
  it('is all-or-nothing and reports reasons by index', async () => {
    const s = new MemoryStore();
    await s.put({ PK: 'A', SK: 'M', n: 1 });
    const err = await s
      .transact([
        { type: 'update', label: 'a', key: { PK: 'A', SK: 'M' }, inc: { n: 1 } },
        { type: 'update', label: 'b', key: { PK: 'B', SK: 'M' }, inc: { n: 1 }, conds: [{ attr: 'PK', op: 'exists' }] },
      ])
      .catch((e) => e);
    expect(err).toBeInstanceOf(TxCancelled);
    expect(err.reasons).toEqual(['None', 'ConditionalCheckFailed']);
    expect((await s.get<{ n: number }>({ PK: 'A', SK: 'M' }))!.n).toBe(1);
    expect(await s.get({ PK: 'B', SK: 'M' })).toBeUndefined();
  });
  it('treats a replayed client token as a no-op and a changed one as a mismatch (C3)', async () => {
    const s = new MemoryStore();
    const op = { type: 'update' as const, label: 'a', key: { PK: 'A', SK: 'M' }, inc: { n: 1 } };
    await s.transact([op], 'tok-123456');
    await s.transact([op], 'tok-123456');
    expect((await s.get<{ n: number }>({ PK: 'A', SK: 'M' }))!.n).toBe(1);
    await expect(s.transact([{ ...op, inc: { n: 2 } }], 'tok-123456')).rejects.toBeInstanceOf(IdempotentParameterMismatch);
  });
});

describe('claim (C1-C2)', () => {
  it('reserves stock, commits the need and writes one ledger event per item', async () => {
    const { store, service } = await world();
    const r = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.message?.en).toMatch(/Aapko mil gaya/);
    const need = await store.get<Need>(K.need('011', 'blanket'));
    expect(need).toMatchObject({ requested: 40, remaining: 30, committed: 10 });
    const stock = await store.get<PointStock>(K.stock('P1', 'blanket'));
    expect(stock).toMatchObject({ onHand: 40, available: 30, reserved: 10 });
    const bundle = await store.get<Bundle>(K.bundle('B1'));
    expect(bundle).toMatchObject({ status: 'CLAIMED', claimedBy: 'vol-ritu', destShelter: '011' });
    expect(bundle!.GSI1PK).toBeUndefined(); // off the board
    expect(computeInvariant(await store.scanAll()).drift).toBe(0);
  });

  it('gives the losing tap three nearby bundles (Kisi aur ne le liya)', async () => {
    const { service } = await world();
    const [a, b] = await Promise.all([
      service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() }),
      service.claim(aman, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() }),
    ]);
    const loser = [a, b].find((x) => !x.ok)!;
    expect([a, b].filter((x) => x.ok)).toHaveLength(1);
    expect(loser.ok).toBe(false);
    if (loser.ok) return;
    expect(loser.code).toBe('BUNDLE_TAKEN');
    expect(loser.message.en).toMatch(/Kisi aur ne le liya/);
    expect(loser.alternatives).toHaveLength(3);
    expect(loser.alternatives!.every((x) => x.items.blanket)).toBe(true);
  });

  it('suggests another shelter when the need was just filled', async () => {
    const { service } = await world();
    // NS 001 needs 10 blankets: the first bundle fills it.
    expect((await service.claim(ritu, { bundleId: 'B1', nsCode: '001', idempotencyKey: newKey() })).ok).toBe(true);
    const r = await service.claim(aman, { bundleId: 'B2', nsCode: '001', idempotencyKey: newKey() });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('NEED_FILLED');
    expect(r.suggestion?.nsCode).toBeTruthy();
    expect(r.suggestion?.nsCode).not.toBe('001');
  });

  it('only volunteers can claim (A1)', async () => {
    const { service } = await world();
    const r = await service.claim(sunita, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    expect(r.ok ? 'ok' : r.code).toBe('FORBIDDEN');
  });
});

describe('claim race reported by DynamoDB as a stock failure (seen on AWS, E1)', () => {
  // DynamoDB can cancel a loser's claim as bundle=TransactionConflict, need=TransactionConflict,
  // stock=ConditionalCheckFailed: the winner reserved the stock first. That is "taken", not a
  // state conflict: the loser must re-read and get BUNDLE_TAKEN with alternatives.
  it('re-reads and answers BUNDLE_TAKEN', async () => {
    const { store, service } = await world();
    const orig = store.transact.bind(store);
    let injected = false;
    store.transact = async (ops, token) => {
      if (!injected && ops.some((o) => o.label === 'run') && token === 'ritu-race-key-1') {
        injected = true;
        expect((await service.claim(aman, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() })).ok).toBe(true);
        throw new TxCancelled(
          ops.map((o) => (o.label.startsWith('stock:') ? 'ConditionalCheckFailed' : o.label === 'bundle' || o.label.startsWith('need:') ? 'TransactionConflict' : 'None')),
          ops.map((o) => o.label),
        );
      }
      return orig(ops, token);
    };
    const r = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: 'ritu-race-key-1' });
    expect(injected).toBe(true);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe('BUNDLE_TAKEN');
    const inv = computeInvariant(await store.scanAll());
    expect(inv.doubleClaims).toBe(0);
    expect(inv.drift).toBe(0);
  });
});

describe('pickup, delivery, release (S2-S4, D1)', () => {
  it('moves units through all four custody states with drift 0', async () => {
    const { store, service } = await world();
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    expect((await service.pickup(ritu, c.run.runId)).ok).toBe(true);
    expect(await store.get<PointStock>(K.stock('P1', 'blanket'))).toMatchObject({ onHand: 30, reserved: 0, available: 30 });
    const d = await service.deliver(ritu, c.run.runId, { expectedShelter: '011' });
    expect(d.ok).toBe(true);
    expect(await store.get<Need>(K.need('011', 'blanket'))).toMatchObject({ committed: 0, delivered: 10, remaining: 30 });
    const inv = computeInvariant(await store.scanAll());
    expect(inv.drift).toBe(0);
    expect(inv.perItem.blanket!.materialised.DELIVERED).toBe(10);
  });

  it('release restores the need and puts the bundle back on the board', async () => {
    const { store, service } = await world();
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    const r = await service.release(ritu, c.run.runId);
    expect(r.ok).toBe(true);
    expect(await store.get<Need>(K.need('011', 'blanket'))).toMatchObject({ committed: 0, remaining: 40 });
    const b = await store.get<Bundle>(K.bundle('B1'));
    expect(b).toMatchObject({ status: 'AVAILABLE', GSI1PK: 'BOARD#central#AVAILABLE' });
    expect(computeInvariant(await store.scanAll()).drift).toBe(0);
  });

  it('a lease timeout releases the claim and a late pickup is rejected', async () => {
    const { store, service } = await world({ leaseSeconds: 1, heartbeatSeconds: 1 });
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    await settle(1300);
    expect(await store.get<Run>(K.run(c.run.runId))).toMatchObject({ status: 'RELEASED', releaseCause: 'lease-expired' });
    const late = await service.pickup(ritu, c.run.runId);
    expect(late.ok ? 'ok' : late.code).toBe('LEASE_EXPIRED');
    if (!late.ok) expect(late.message.en).toMatch(/expired/);
  });

  it('a pickup that wins the race makes the lease release a no-op', async () => {
    const { store, service } = await world();
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    const [p, rel] = await Promise.all([
      service.pickup(ritu, c.run.runId),
      service.release('system', c.run.runId, 'lease-expired', { volunteerId: ritu.userId }),
    ]);
    const outcomes = [p.ok, rel.ok && !('already' in rel && rel.already)];
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(computeInvariant(await store.scanAll()).drift).toBe(0);
  });
});

describe('needs and re-planning (N1, N3, R1-R2)', () => {
  it('desk bound to one shelter cannot edit another', async () => {
    const { service } = await world();
    const r = await service.updateNeeds(sunita, '007', { blanket: 5 });
    expect(r.ok ? 'ok' : r.code).toBe('FORBIDDEN');
  });

  it('a need cut mid-route offers the run a new shelter, and accepting moves the commitment', async () => {
    const { store, service, notifier } = await world();
    const c1 = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    const c2 = await service.claim(aman, { bundleId: 'B2', nsCode: '011', idempotencyKey: newKey() });
    if (!c1.ok || !c2.ok) throw new Error('claims failed');
    await service.pickup(aman, c2.run.runId);
    // "ab sirf 10 kambal chahiye": 20 committed, now only 10 needed → over-committed by 10.
    const upd = await service.updateNeeds(sunita, '011', { blanket: 10 }, 'ab sirf 10 kambal chahiye');
    expect(upd.ok && upd.overBy).toBe(10);
    await settle(60);
    const r1 = await store.get<Run>(K.run(c1.run.runId));
    const r2 = await store.get<Run>(K.run(c2.run.runId));
    // Not-yet-picked-up run is chosen first; the picked-up one keeps going.
    expect(r1!.offer).toBeTruthy();
    expect(r2!.offer).toBeFalsy();
    expect(notifier.messages.some((m) => m.to === 'user:vol-ritu' && m.msg.type === 'reroute-offer')).toBe(true);

    const to = r1!.offer!.toShelter;
    const before = await store.get<Need>(K.need(to, 'blanket'));
    const acc = await service.acceptReroute(ritu, c1.run.runId, r1!.offerId!);
    expect(acc.ok).toBe(true);
    expect(await store.get<Need>(K.need('011', 'blanket'))).toMatchObject({ committed: 10, overBy: 0, remaining: 0 });
    expect(await store.get<Need>(K.need(to, 'blanket'))).toMatchObject({ committed: before!.committed + 10, remaining: before!.remaining - 10 });
    expect(computeInvariant(await store.scanAll()).drift).toBe(0);
  });

  it('a delivery and a re-route acceptance cannot both succeed (D1)', async () => {
    const { store, service } = await world();
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    await service.pickup(ritu, c.run.runId);
    await service.updateNeeds(sunita, '011', { blanket: 0 });
    await settle(60);
    const run = await store.get<Run>(K.run(c.run.runId));
    expect(run!.offerId).toBeTruthy();
    const [d, a] = await Promise.all([
      service.deliver(ritu, c.run.runId, { expectedShelter: '011' }),
      service.acceptReroute(ritu, c.run.runId, run!.offerId!),
    ]);
    expect([d.ok, a.ok].filter(Boolean)).toHaveLength(1);
    expect(computeInvariant(await store.scanAll()).drift).toBe(0);
  });

  it('re-sorts the board when a need rises (R3)', async () => {
    const { store, service, notifier } = await world();
    const boardKeys = async () =>
      new Map((await store.queryIndex<Bundle>('GSI1', 'BOARD#central#AVAILABLE')).filter((b) => b.items.blanket).map((b) => [b.bundleId, `${b.GSI1SK}|${b.bestShelter}`]));
    // Jama Masjid-1 (099) is the most urgent blanket destination at seed. Its desk says "none needed" …
    await service.updateNeeds(anyDesk, '099', { blanket: 0 });
    await settle(60);
    const before = await boardKeys();
    expect([...before.values()].some((v) => v.endsWith('|099'))).toBe(false);
    // … then raises it again: the board must re-sort back towards 099 and tell coordinators.
    await service.updateNeeds(anyDesk, '099', { blanket: 60 });
    await settle(60);
    expect(notifier.messages.some((m) => m.msg.type === 'need-rose' && m.msg.nsCode === '099')).toBe(true);
    const after = await boardKeys();
    expect([...after].filter(([id, v]) => before.get(id) !== v).length).toBeGreaterThan(0);
    expect([...after.values()].some((v) => v.endsWith('|099'))).toBe(true);
  });
});

describe('evaluation protocol on the in-memory store (E1-E6)', () => {
  const kit = async (lease = { leaseSeconds: 60, heartbeatSeconds: 50 }) => {
    const w = await world();
    const leases = new TimerLeases();
    worlds.push({ leases });
    const service = new KhataService(w.store, leases, undefined, { ...lease, test: true });
    leases.release = (run) => service.release('system', run.runId, 'lease-expired', { volunteerId: run.volunteerId });
    const longService = new KhataService(w.store, leases, undefined, { leaseSeconds: 2700, heartbeatSeconds: 1800, test: true });
    return { store: w.store, service, longService };
  };

  it('E1: 50 and 200 concurrent claims on one bundle → exactly one success', async () => {
    const k = await kit();
    for (const n of [50, 200]) {
      const r = await proofRace(k, n);
      expect(r.metrics).toMatchObject({ successes: 1, conflicts: n - 1, doubleClaims: 0, drift: 0 });
      expect(r.pass).toBe(true);
    }
  });

  it('E2: need saturation → committed 10, remaining 0', async () => {
    const r = await proofSaturation(await kit());
    expect(r.metrics).toMatchObject({ successes: 10, committed: 10, remaining: 0, drift: 0 });
    expect(r.pass).toBe(true);
  });

  it('E3: 500-operation storm → drift 0 after every batch', async () => {
    const r = await proofStorm(await kit());
    expect(r.metrics.operations).toBe(500);
    expect(r.metrics.maxDriftAfterBatch).toBe(0);
    expect(r.pass).toBe(true);
  });

  it('E4: one key replayed 5 times → one ledger event; changed params → mismatch', async () => {
    const r = await proofIdempotency(await kit());
    expect(r.metrics).toMatchObject({ successes: 5, distinctRuns: 1, claimLedgerEvents: 1, changedParamsOutcome: 'IDEMPOTENCY_MISMATCH' });
    expect(r.pass).toBe(true);
  });

  it('E5: short lease releases and late pickup is rejected', async () => {
    const r = await proofLease(await kit({ leaseSeconds: 2, heartbeatSeconds: 2 }), 10_000);
    expect(r.metrics.latePickup).toBe('LEASE_EXPIRED');
    expect(r.pass).toBe(true);
  });

  it('E6: 30 need cuts → every cut produces an offer, p95 < 3 s', async () => {
    const r = await proofRerouteLatency(await kit());
    expect(r.metrics.offersObserved).toBe(30);
    expect(r.pass).toBe(true);
  });
});

describe('E7 policy comparison (simulation)', () => {
  it('is deterministic and reports both policies on the same seed', async () => {
    const { shelters, seed } = await world();
    const now = new Date('2026-12-19T15:00:00Z');
    const a = comparePolicies(shelters, seed, now);
    const b = comparePolicies(shelters, seed, now);
    expect(a.fcfs.unitsDelivered).toBe(b.fcfs.unitsDelivered);
    expect(a.urgency.urgentMetPct).toBe(b.urgency.urgentMetPct);
    expect(a.label).toMatch(/SIMULATION/);
    expect(a.fcfs.trips.length).toBeGreaterThan(0);
    expect(a.urgency.trips.length).toBeGreaterThan(0);
  });

  it('reports a scarcity sweep, not one tuned scenario', async () => {
    const { shelters, seed } = await world();
    const c = comparePolicies(shelters, seed, new Date('2026-12-19T15:00:00Z'));
    expect(c.sweep).toHaveLength(8);
    expect(new Set(c.sweep.map((r) => r.startIst))).toEqual(new Set(['19:00', '23:00']));
    expect(c.sweep.map((r) => r.volunteers)).toEqual([1, 2, 3, 6, 1, 2, 3, 6]);
    for (const r of c.sweep) {
      expect(r.fcfsUrgentMetPct).toBeGreaterThanOrEqual(0);
      expect(r.urgencyUrgentMetPct).toBeLessThanOrEqual(100);
    }
  });
});

describe('donation intake', () => {
  it('creates bundles, stock and a donor→point ledger event atomically', async () => {
    const { store, service } = await world();
    const r = await service.donate(coord, { pointId: 'P2', item: 'sweater', qty: 23, bundleSize: 10, idempotencyKey: newKey() });
    expect(r.ok && r.bundles.map((b) => b.items.sweater)).toEqual([10, 10, 3]);
    expect(await store.get<PointStock>(K.stock('P2', 'sweater'))).toMatchObject({ onHand: 23, available: 23, donated: 23, reserved: 0 });
    expect(computeInvariant(await store.scanAll()).drift).toBe(0);
  });
});

describe('donation limits', () => {
  it('refuses a quantity above 5000 instead of letting the database reject it', async () => {
    const { service } = await world();
    const big = await service.donate(coord, { pointId: 'P2', item: 'blanket', qty: 5001, bundleSize: 10, idempotencyKey: newKey() });
    expect(big.ok).toBe(false);
    expect(!big.ok && big.code).toBe('INVALID');
    const huge = await service.donate(coord, { pointId: 'P2', item: 'blanket', qty: 1e130, bundleSize: 10, idempotencyKey: newKey() });
    expect(!huge.ok && huge.code).toBe('INVALID');
  });
});
