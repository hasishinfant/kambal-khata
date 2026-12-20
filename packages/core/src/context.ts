import { roadKm } from './geo';
import type { Item } from './items';
import { GSI } from './keys';
import type { Store } from './store';
import type { Bundle, CollectionPoint, ItemQty, Need, Shelter } from './types';
import { hoursUntil, urgencyScore } from './urgency';

/** Everything the urgency score and the re-planner need, loaded with three GSI1 queries. */
export interface PlanContext {
  shelters: Map<string, Shelter>;
  needs: Need[];
  points: Map<string, CollectionPoint>;
  now: Date;
}

export async function loadContext(store: Store, now: Date, test = false): Promise<PlanContext> {
  const [shelters, needs, points] = await Promise.all([
    store.queryIndex<Shelter>('GSI1', GSI.shelters(test)),
    store.queryIndex<Need>('GSI1', GSI.needs(test)),
    store.queryIndex<CollectionPoint>('GSI1', GSI.points(test)),
  ]);
  return {
    shelters: new Map(shelters.map((s) => [s.nsCode, s])),
    needs,
    points: new Map(points.map((p) => [p.pointId, p])),
    now,
  };
}

export function needsOf(ctx: PlanContext, nsCode: string): Need[] {
  return ctx.needs.filter((n) => n.nsCode === nsCode);
}

/** Urgency of sending `items` to a shelter from `origin` (spec U1). */
export function destinationScore(
  ctx: PlanContext,
  shelter: Shelter,
  items: ItemQty,
  origin: { lat: number; lon: number } | null,
): { score: number; distanceKm: number } {
  let remaining = 0;
  let requested = 0;
  for (const item of Object.keys(items) as Item[]) {
    const need = ctx.needs.find((n) => n.nsCode === shelter.nsCode && n.item === item);
    remaining += need?.remaining ?? 0;
    requested += need?.requested ?? 0;
  }
  const distanceKm = origin ? roadKm(origin, shelter) : 0;
  const score = urgencyScore({
    remaining,
    requested,
    tMinTonight: shelter.tMinTonight,
    hoursUntilColdest: hoursUntil(shelter.coldestHour, ctx.now),
    lastNightOcc: shelter.lastNightOcc,
    capacity: shelter.capacity,
    distanceKm,
  });
  return { score, distanceKm };
}

/** Shelter-level urgency of one need, without distance (stored on the need, shown on the board). */
export function needUrgency(ctx: PlanContext, need: Pick<Need, 'nsCode' | 'remaining' | 'requested'>): number {
  const shelter = ctx.shelters.get(need.nsCode);
  if (!shelter) return 0;
  return urgencyScore({
    remaining: need.remaining,
    requested: need.requested,
    tMinTonight: shelter.tMinTonight,
    hoursUntilColdest: hoursUntil(shelter.coldestHour, ctx.now),
    lastNightOcc: shelter.lastNightOcc,
    capacity: shelter.capacity,
  });
}

export interface Destination {
  nsCode: string;
  name: string;
  score: number;
  distanceKm: number;
  tMinTonight: number | null;
  coldestHour: string | null;
  /** Why it ranks here: last night's headcount, and how much of this bundle's items it still needs. */
  lastNightOcc: number | null;
  capacity: number;
  needLeft: number;
  needAsked: number;
}

/** Shelters that can take all of `items` right now (remaining ≥ n for each), best first. */
export function rankDestinations(
  ctx: PlanContext,
  items: ItemQty,
  origin: { lat: number; lon: number } | null,
  exclude?: string | null,
): Destination[] {
  const entries = Object.entries(items) as [Item, number][];
  const out: Destination[] = [];
  for (const shelter of ctx.shelters.values()) {
    if (shelter.nsCode === exclude) continue;
    const fits = entries.every(([item, n]) => {
      const need = ctx.needs.find((x) => x.nsCode === shelter.nsCode && x.item === item);
      return need != null && need.remaining >= n;
    });
    if (!fits) continue;
    const { score, distanceKm } = destinationScore(ctx, shelter, items, origin);
    out.push({
      nsCode: shelter.nsCode,
      name: shelter.name,
      score,
      distanceKm: Math.round(distanceKm * 10) / 10,
      tMinTonight: shelter.tMinTonight,
      coldestHour: shelter.coldestHour,
      lastNightOcc: shelter.lastNightOcc,
      capacity: shelter.capacity,
      needLeft: entries.reduce((a, [item]) => a + (ctx.needs.find((x) => x.nsCode === shelter.nsCode && x.item === item)?.remaining ?? 0), 0),
      needAsked: entries.reduce((a, [item]) => a + (ctx.needs.find((x) => x.nsCode === shelter.nsCode && x.item === item)?.requested ?? 0), 0),
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Board ordering for an available bundle: score of its best destination from its point. */
export function bundleUrgency(ctx: PlanContext, bundle: Pick<Bundle, 'items' | 'pointId'>): { urgency: number; bestShelter: string | null } {
  const point = ctx.points.get(bundle.pointId) ?? null;
  const best = rankDestinations(ctx, bundle.items, point)[0];
  return best ? { urgency: Math.max(0, best.score), bestShelter: best.nsCode } : { urgency: 0, bestShelter: null };
}
