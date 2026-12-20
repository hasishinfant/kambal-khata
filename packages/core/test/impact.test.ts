import { afterEach, describe, expect, it } from 'vitest';
import { computeImpact, computeInvariant, loadContext, newKey, rankDestinations } from '../src';
import { makeWorld, ritu, sunita, TimerLeases } from './helpers';

const worlds: { leases: TimerLeases }[] = [];
afterEach(() => worlds.splice(0).forEach((w) => w.leases.stopAll()));
async function world() {
  const w = await makeWorld();
  worlds.push(w);
  return w;
}

describe('tonight\'s impact', () => {
  it('starts with nothing covered and every unit still open', async () => {
    const { queries } = await world();
    const i = await queries.impact();
    expect(i.units.asked).toBeGreaterThan(0);
    expect(i.units.open).toBe(i.units.asked);
    expect(i.units.delivered + i.units.onTheWay).toBe(0);
    expect(i.covered).toBe(0);
    expect(i.shelters.met).toBe(0);
    expect(i.shelters.open).toBe(i.shelters.withNeeds);
    expect(i.people.atMetShelters).toBe(0);
    expect(i.people.atOpenShelters).toBeGreaterThan(0);
  });

  it('moves a claim from open to on-the-way, and a delivery to delivered', async () => {
    const { queries, service } = await world();
    const before = await queries.impact();
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    const claimed = await queries.impact();
    expect(claimed.units.onTheWay).toBe(10);
    expect(claimed.units.open).toBe(before.units.open - 10);
    expect(claimed.units.asked).toBe(before.units.asked);
    expect(claimed.covered).toBeGreaterThan(0);

    await service.pickup(ritu, c.run.runId);
    await service.deliver(ritu, c.run.runId, { expectedShelter: '011' });
    const delivered = await queries.impact();
    expect(delivered.units).toMatchObject({ onTheWay: 0, delivered: 10 });
    expect(delivered.units.open).toBe(claimed.units.open);
  });

  it('counts a shelter as covered only once everything it asked for is delivered', async () => {
    const { store, queries, service } = await world();
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    expect((await service.updateNeeds(sunita, '011', { blanket: 10, jacket: 0 })).ok).toBe(true);

    // Everything the shelter asked for is claimed, but nothing is delivered: a claim can still lapse.
    const claimed = await queries.impact();
    const ctx1 = await loadContext(store, new Date());
    expect(ctx1.needs.filter((n) => n.nsCode === '011').reduce((a, n) => a + n.remaining, 0)).toBe(0);
    expect(claimed.shelters.met).toBe(0);
    expect(claimed.people.atMetShelters).toBe(0);
    expect(claimed.biggestGaps.map((g) => g.nsCode)).not.toContain('011'); // in progress, not a gap

    await service.pickup(ritu, c.run.runId);
    await service.deliver(ritu, c.run.runId, { expectedShelter: '011' });
    const done = await queries.impact();
    const ctx2 = await loadContext(store, new Date());
    expect(done.shelters.met).toBe(1);
    expect(done.people.atMetShelters).toBe(ctx2.shelters.get('011')!.lastNightOcc);
    expect(done.shelters.met + done.shelters.open).toBe(done.shelters.withNeeds);
  });

  it('puts the people back as uncovered when a claim lapses', async () => {
    const { queries, service } = await world();
    const c = await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    if (!c.ok) throw new Error(c.code);
    await service.updateNeeds(sunita, '011', { blanket: 10, jacket: 0 });
    await service.release(ritu, c.run.runId);
    const after = await queries.impact();
    expect(after.shelters.met).toBe(0);
    expect(after.people.atMetShelters).toBe(0);
  });

  it('names the coldest shelter that still has an open need and ranks the biggest gaps', async () => {
    const { store, queries } = await world();
    const i = await queries.impact();
    const ctx = await loadContext(store, new Date());
    const withOpen = [...new Set(ctx.needs.filter((n) => n.remaining > 0).map((n) => n.nsCode))].map((ns) => ctx.shelters.get(ns)!);
    expect(i.coldestOpen!.tMinTonight).toBe(Math.min(...withOpen.map((s) => s.tMinTonight ?? 99)));
    expect(i.coldestOpen!.hoursToColdest).toBeGreaterThan(0);
    expect(i.biggestGaps.length).toBeLessThanOrEqual(3);
    const open = i.biggestGaps.map((g) => g.open);
    expect([...open].sort((a, b) => b - a)).toEqual(open);
  });

  it('never exposes a person: only counts and place names', async () => {
    const { queries, service } = await world();
    await service.claim(ritu, { bundleId: 'B1', nsCode: '011', idempotencyKey: newKey() });
    const json = JSON.stringify(await queries.impact());
    expect(json).not.toMatch(/Ritu|vol-ritu|runId|idempotency/i);
  });

  it('is a read: the books still balance afterwards', async () => {
    const { store, queries } = await world();
    await queries.impact();
    expect(computeInvariant(await store.scanAll()).drift).toBe(0);
  });
});

describe('why a shelter ranks where it does', () => {
  it('carries headcount and need figures with each destination, best first', async () => {
    const { store } = await world();
    const ctx = await loadContext(store, new Date());
    const ranked = rankDestinations(ctx, { blanket: 10 }, null);
    expect(ranked.length).toBeGreaterThan(1);
    for (const d of ranked) {
      expect(d.needLeft).toBeGreaterThanOrEqual(10);
      expect(d.needAsked).toBeGreaterThanOrEqual(d.needLeft);
      expect(d.capacity).toBeGreaterThan(0);
    }
    const scores = ranked.map((d) => d.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });
});
