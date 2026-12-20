import { roadKm } from './geo';
import type { Item } from './items';
import type { DemoSeed } from './seed';
import type { Shelter } from './types';
import { hoursUntil, urgencyParts, urgencyScore } from './urgency';
import { IST_OFFSET_MIN, mulberry32, round } from './util';

/**
 * Spec E7: replay one night on real shelters and real forecasts with the same seeded stock
 * under two dispatch policies, and report "urgent need met before the coldest hour".
 * This is a SIMULATION and is reported as one: volunteers, travel times and posting times are
 * modelled, not observed.
 */
export type Policy = 'fcfs' | 'urgency';

export interface SimOptions {
  volunteers?: number;
  speedKmh?: number;
  handoverMin?: number;
  dropMin?: number;
  seed?: number;
  /** Evening start (dispatch begins), ISO. Default: 19:00 IST on the night of `now`. */
  start?: string;
}

export interface SimTrip {
  volunteer: number;
  bundleId: string;
  item: Item;
  qty: number;
  nsCode: string;
  shelterName: string;
  deliveredAt: string;
  coldestHour: string;
  beforeColdest: boolean;
  urgentShelter: boolean;
}

export interface SimResult {
  policy: Policy;
  trips: SimTrip[];
  unitsDelivered: number;
  unitsBeforeColdest: number;
  urgentNeedUnits: number;
  urgentMetBeforeColdest: number;
  urgentMetPct: number;
  meanDeliveryHour: number | null;
}

/** One row of the scarcity sweep: the same night with fewer volunteers or a later start. */
export interface PolicyScenario {
  volunteers: number;
  startIst: string;
  fcfsUrgentMetPct: number;
  urgencyUrgentMetPct: number;
  fcfsUnitsBeforeColdest: number;
  urgencyUnitsBeforeColdest: number;
}

export interface PolicyComparison {
  label: string;
  assumptions: Record<string, string | number>;
  urgentDefinition: string;
  urgentShelters: string[];
  fcfs: SimResult;
  urgency: SimResult;
  /**
   * The headline night has enough volunteers that both policies may deliver everything in time.
   * The sweep shows where the policy matters, so the result is not one tuned scenario.
   */
  sweep: PolicyScenario[];
}

interface SimNeed {
  nsCode: string;
  item: Item;
  requested: number;
  remaining: number;
  postedAt: number;
}

function defaultStart(now: Date): Date {
  // 19:00 IST of the current night (13:30 UTC). Before 09:00 IST, that is yesterday evening.
  const d = new Date(now.getTime() + IST_OFFSET_MIN * 60_000);
  if (d.getUTCHours() < 9) d.setUTCDate(d.getUTCDate() - 1);
  d.setUTCHours(19, 0, 0, 0);
  return new Date(d.getTime() - IST_OFFSET_MIN * 60_000);
}

export function simulateNight(shelters: Map<string, Shelter>, seed: DemoSeed, policy: Policy, now: Date, opts: SimOptions = {}): SimResult {
  const volunteers = opts.volunteers ?? 6;
  const speed = opts.speedKmh ?? 18;
  const handover = (opts.handoverMin ?? 8) * 60_000;
  const drop = (opts.dropMin ?? 5) * 60_000;
  const rng = mulberry32(opts.seed ?? 17);
  const start = opts.start ? new Date(opts.start) : defaultStart(now);
  const end = start.getTime() + 14 * 3_600_000; // until 09:00

  const points = new Map(seed.points.map((p) => [p.pointId, p]));
  const bundles = seed.bundles.map((b) => ({ ...b, used: false }));
  // Needs are posted between 18:00 and 21:00 in a seeded order (FCFS serves them in that order).
  const needs: SimNeed[] = seed.needs.map((n) => ({
    nsCode: n.nsCode,
    item: n.item,
    requested: n.requested,
    remaining: n.requested,
    postedAt: start.getTime() - 3_600_000 + Math.floor(rng() * 3 * 3_600_000),
  }));
  const coldest = (ns: string) => {
    const c = shelters.get(ns)?.coldestHour;
    if (c) return Date.parse(c);
    const d = new Date(start.getTime() + 10 * 3_600_000); // 05:00 fallback
    return d.getTime();
  };
  const urgent = urgentShelterSet(shelters, seed);

  const vols = Array.from({ length: volunteers }, (_, i) => {
    const p = seed.points[Math.floor(rng() * seed.points.length)]!;
    return { id: i + 1, at: start.getTime() + i * 7 * 60_000, pos: { lat: p.lat, lon: p.lon }, done: false };
  });
  const travelMs = (km: number) => (km / speed) * 3_600_000;
  const trips: SimTrip[] = [];

  for (let guard = 0; guard < 10_000; guard++) {
    const v = vols.filter((x) => !x.done).sort((a, b) => a.at - b.at)[0];
    if (!v || v.at > end) break;
    const t = v.at;

    type Choice = { b: (typeof bundles)[number]; need: SimNeed; item: Item; qty: number; arrive: number; score: number };
    let choice: Choice | null = null;
    const open = needs.filter((n) => n.remaining > 0);
    for (const b of bundles) {
      if (b.used) continue;
      const [item, qty] = Object.entries(b.items)[0] as [Item, number];
      const p = points.get(b.pointId)!;
      const toPoint = roadKm(v.pos, p);
      for (const need of open) {
        if (need.item !== item || need.remaining < qty) continue;
        const s = shelters.get(need.nsCode);
        if (!s) continue;
        const km = toPoint + roadKm(p, s);
        const arrive = t + travelMs(toPoint) + handover + travelMs(roadKm(p, s));
        let score: number;
        if (policy === 'fcfs') {
          // Earliest-posted need first; nearest bundle breaks ties.
          score = -need.postedAt / 60_000 - km / 1000;
        } else {
          score = urgencyScore({
            remaining: need.remaining,
            requested: need.requested,
            tMinTonight: s.tMinTonight,
            hoursUntilColdest: hoursUntil(new Date(coldest(s.nsCode)).toISOString(), new Date(t)),
            lastNightOcc: s.lastNightOcc,
            capacity: s.capacity,
            distanceKm: km,
          });
        }
        if (!choice || score > choice.score) choice = { b, need, item, qty, arrive, score };
      }
    }
    if (!choice) {
      v.done = true;
      continue;
    }
    choice.b.used = true;
    choice.need.remaining -= choice.qty;
    const s = shelters.get(choice.need.nsCode)!;
    const c = coldest(s.nsCode);
    trips.push({
      volunteer: v.id,
      bundleId: choice.b.bundleId,
      item: choice.item,
      qty: choice.qty,
      nsCode: s.nsCode,
      shelterName: s.name,
      deliveredAt: new Date(choice.arrive).toISOString(),
      coldestHour: new Date(c).toISOString(),
      beforeColdest: choice.arrive <= c,
      urgentShelter: urgent.has(s.nsCode),
    });
    v.pos = { lat: s.lat, lon: s.lon };
    v.at = choice.arrive + drop;
  }

  const urgentNeedUnits = seed.needs.filter((n) => urgent.has(n.nsCode)).reduce((a, n) => a + n.requested, 0);
  const urgentMet = trips.filter((x) => x.urgentShelter && x.beforeColdest).reduce((a, x) => a + x.qty, 0);
  const hours = trips.map((x) => {
    const d = new Date(Date.parse(x.deliveredAt) + IST_OFFSET_MIN * 60_000);
    const h = d.getUTCHours() + d.getUTCMinutes() / 60;
    return h < 12 ? h + 24 : h;
  });
  return {
    policy,
    trips,
    unitsDelivered: trips.reduce((a, x) => a + x.qty, 0),
    unitsBeforeColdest: trips.filter((x) => x.beforeColdest).reduce((a, x) => a + x.qty, 0),
    urgentNeedUnits,
    urgentMetBeforeColdest: urgentMet,
    urgentMetPct: urgentNeedUnits ? round((100 * urgentMet) / urgentNeedUnits, 1) : 0,
    meanDeliveryHour: hours.length ? round(hours.reduce((a, h) => a + h, 0) / hours.length, 2) : null,
  };
}

/**
 * "Urgent" uses only the two real signals, so it does not favour either policy's own score:
 * shelters in the upper half of the seeded set by (cold factor + occupancy ratio).
 */
export function urgentShelterSet(shelters: Map<string, Shelter>, seed: DemoSeed): Set<string> {
  const ids = [...new Set(seed.needs.map((n) => n.nsCode))].filter((ns) => shelters.has(ns));
  const index = ids.map((ns) => {
    const s = shelters.get(ns)!;
    const p = urgencyParts({ remaining: 0, requested: 0, tMinTonight: s.tMinTonight, hoursUntilColdest: null, lastNightOcc: s.lastNightOcc, capacity: s.capacity });
    return { ns, v: p.cold + p.occupancy };
  });
  index.sort((a, b) => b.v - a.v);
  const half = Math.max(1, Math.ceil(index.length / 2));
  return new Set(index.slice(0, half).map((x) => x.ns));
}

export function comparePolicies(shelters: Map<string, Shelter>, seed: DemoSeed, now: Date, opts: SimOptions = {}): PolicyComparison {
  const urgent = urgentShelterSet(shelters, seed);
  const volunteers = opts.volunteers ?? 6;
  return {
    label: 'SIMULATION: seeded stock, needs and volunteers on real DUSIB shelters and Open-Meteo forecasts',
    assumptions: {
      volunteers,
      speedKmh: opts.speedKmh ?? 18,
      handoverMin: opts.handoverMin ?? 8,
      dropMin: opts.dropMin ?? 5,
      roadFactor: 1.3,
      rngSeed: opts.seed ?? 17,
      volunteerArrival: 'one every 7 min from 19:00 IST',
      needPosting: 'seeded times 18:00-21:00 IST; FCFS serves them in posting order',
    },
    urgentDefinition: 'Shelters in the upper half of the seeded set by cold factor + last-night occupancy ratio (real data only).',
    urgentShelters: [...urgent],
    fcfs: simulateNight(shelters, seed, 'fcfs', now, opts),
    urgency: simulateNight(shelters, seed, 'urgency', now, opts),
    sweep: policySweep(shelters, seed, now, opts),
  };
}

const SWEEP_VOLUNTEERS = [1, 2, 3, 6];
const SWEEP_START_OFFSETS_H = [0, 4]; // 19:00 and 23:00 IST

export function policySweep(shelters: Map<string, Shelter>, seed: DemoSeed, now: Date, opts: SimOptions = {}): PolicyScenario[] {
  const base = opts.start ? new Date(opts.start) : defaultStart(now);
  const out: PolicyScenario[] = [];
  for (const offset of SWEEP_START_OFFSETS_H) {
    const start = new Date(base.getTime() + offset * 3_600_000);
    const ist = new Date(start.getTime() + IST_OFFSET_MIN * 60_000);
    const startIst = `${String(ist.getUTCHours()).padStart(2, '0')}:${String(ist.getUTCMinutes()).padStart(2, '0')}`;
    for (const volunteers of SWEEP_VOLUNTEERS) {
      const o = { ...opts, volunteers, start: start.toISOString() };
      const f = simulateNight(shelters, seed, 'fcfs', now, o);
      const u = simulateNight(shelters, seed, 'urgency', now, o);
      out.push({
        volunteers,
        startIst,
        fcfsUrgentMetPct: f.urgentMetPct,
        urgencyUrgentMetPct: u.urgentMetPct,
        fcfsUnitsBeforeColdest: f.unitsBeforeColdest,
        urgencyUnitsBeforeColdest: u.unitsBeforeColdest,
      });
    }
  }
  return out;
}

