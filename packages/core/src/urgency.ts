import { clamp, round } from './util';

/**
 * Spec U1: deterministic urgency score with published, heuristic weights (specs/design.md §4).
 * Code decides the ranking; nothing here is learned or model-generated.
 */
export const URGENCY_WEIGHTS = {
  shortfall: 0.35,
  cold: 0.3,
  soon: 0.15,
  occupancy: 0.2,
  distancePerKm: 0.015,
} as const;

/** Temperature (°C) below which cold starts to add urgency. */
export const COLD_REFERENCE_C = 10;
/** Horizon (h) over which "time until the coldest hour" adds urgency. */
export const SOON_HORIZON_H = 12;

export interface UrgencyInput {
  remaining: number;
  requested: number;
  tMinTonight: number | null;
  hoursUntilColdest: number | null;
  lastNightOcc: number | null;
  capacity: number;
  distanceKm?: number;
}

export interface UrgencyParts {
  shortfall: number;
  cold: number;
  soon: number;
  occupancy: number;
  distancePenalty: number;
}

export function urgencyParts(i: UrgencyInput): UrgencyParts {
  const shortfall = i.requested > 0 ? clamp(i.remaining / i.requested, 0, 1) : 0;
  const cold = i.tMinTonight == null ? 0 : clamp((COLD_REFERENCE_C - i.tMinTonight) / COLD_REFERENCE_C, 0, 1);
  const soon = i.hoursUntilColdest == null ? 0.5 : clamp(1 - i.hoursUntilColdest / SOON_HORIZON_H, 0, 1);
  const occupancy = i.capacity > 0 && i.lastNightOcc != null ? clamp(i.lastNightOcc / i.capacity, 0, 1) : 0;
  const distancePenalty = URGENCY_WEIGHTS.distancePerKm * Math.max(0, i.distanceKm ?? 0);
  return { shortfall, cold, soon, occupancy, distancePenalty };
}

export function urgencyScore(i: UrgencyInput): number {
  const p = urgencyParts(i);
  const w = URGENCY_WEIGHTS;
  return round(w.shortfall * p.shortfall + w.cold * p.cold + w.soon * p.soon + w.occupancy * p.occupancy - p.distancePenalty, 4);
}

/** Hours from `now` until the coldest hour (if it is later tonight). */
export function hoursUntil(coldestHourIso: string | null, now: Date): number | null {
  if (!coldestHourIso) return null;
  const t = Date.parse(coldestHourIso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, (t - now.getTime()) / 3_600_000);
}
