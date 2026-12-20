import type { PlanContext } from './context';
import { hoursUntil } from './urgency';

/**
 * Tonight's impact, read straight from the same needs and shelters the allocator uses.
 * "Covered" means a unit is delivered or already claimed by a volunteer; nothing here is estimated
 * except the headcount, which is last night's real DUSIB occupancy of each shelter.
 */
export interface ImpactView {
  generatedAt: string;
  units: { asked: number; delivered: number; onTheWay: number; open: number };
  /** Share of asked units that are delivered or claimed, 0..1. */
  covered: number;
  shelters: { withNeeds: number; met: number; open: number };
  /** People who slept in shelters with a posted need last night, split by whether it is met. */
  people: { atMetShelters: number; atOpenShelters: number };
  /** The coldest shelter that still has an open need, and how long until its coldest hour. */
  coldestOpen: { nsCode: string; name: string; tMinTonight: number | null; hoursToColdest: number | null } | null;
  /** Shelters with the most units still open, largest first (top 3). */
  biggestGaps: { nsCode: string; name: string; open: number; tMinTonight: number | null }[];
}

export function computeImpact(ctx: PlanContext): ImpactView {
  const units = { asked: 0, delivered: 0, onTheWay: 0, open: 0 };
  const byShelter = new Map<string, { asked: number; open: number }>();
  for (const n of ctx.needs) {
    units.asked += n.requested;
    units.delivered += n.delivered;
    units.onTheWay += n.committed;
    units.open += n.remaining;
    const s = byShelter.get(n.nsCode) ?? { asked: 0, open: 0 };
    s.asked += n.requested;
    s.open += n.remaining;
    byShelter.set(n.nsCode, s);
  }

  const shelters = { withNeeds: 0, met: 0, open: 0 };
  const people = { atMetShelters: 0, atOpenShelters: 0 };
  const gaps: ImpactView['biggestGaps'] = [];
  let coldest: ImpactView['coldestOpen'] = null;
  for (const [ns, agg] of byShelter) {
    const shelter = ctx.shelters.get(ns);
    if (!shelter) continue;
    shelters.withNeeds++;
    const occ = shelter.lastNightOcc ?? 0;
    if (agg.open === 0) {
      shelters.met++;
      people.atMetShelters += occ;
      continue;
    }
    shelters.open++;
    people.atOpenShelters += occ;
    gaps.push({ nsCode: ns, name: shelter.name, open: agg.open, tMinTonight: shelter.tMinTonight });
    const colder = coldest == null || (shelter.tMinTonight != null && (coldest.tMinTonight == null || shelter.tMinTonight < coldest.tMinTonight));
    if (colder) coldest = { nsCode: ns, name: shelter.name, tMinTonight: shelter.tMinTonight, hoursToColdest: hoursUntil(shelter.coldestHour, ctx.now) };
  }
  gaps.sort((a, b) => b.open - a.open || a.nsCode.localeCompare(b.nsCode));

  const covered = units.asked > 0 ? Math.min(1, Math.max(0, (units.asked - units.open) / units.asked)) : 0;
  return { generatedAt: ctx.now.toISOString(), units, covered, shelters, people, coldestOpen: coldest, biggestGaps: gaps.slice(0, 3) };
}
