import { istParts } from './util';

/** Spec I2: tonight's minimum temperature and coldest hour from the Open-Meteo hourly forecast. */
export const OPEN_METEO_SOURCE = 'Open-Meteo hourly forecast';
export const OPEN_METEO_BATCH = 50;

export interface Coord {
  lat: number;
  lon: number;
}

export interface NightForecast {
  tMinTonight: number;
  coldestHour: string; // ISO with +05:30
}

export const coordKey = (c: Coord) => `${c.lat.toFixed(2)},${c.lon.toFixed(2)}`;

export function openMeteoUrl(coords: Coord[]): string {
  const lat = coords.map((c) => c.lat.toFixed(4)).join(',');
  const lon = coords.map((c) => c.lon.toFixed(4)).join(',');
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m&timezone=Asia%2FKolkata&forecast_days=2`;
}

interface OpenMeteoLocation {
  latitude: number;
  longitude: number;
  hourly: { time: string[]; temperature_2m: (number | null)[] };
}

/** Tonight = 18:00 to 09:00 IST. Before 09:00 it is the night that is ending. */
export function nightWindow(now: Date): { start: string; end: string } {
  const p = istParts(now);
  const base = new Date(Date.UTC(p.y, p.m - 1, p.d));
  if (p.h < 9) base.setUTCDate(base.getUTCDate() - 1);
  const next = new Date(base);
  next.setUTCDate(next.getUTCDate() + 1);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: `${fmt(base)}T18:00`, end: `${fmt(next)}T09:00` };
}

export function summariseNight(times: string[], temps: (number | null)[], now: Date): NightForecast | null {
  const { start, end } = nightWindow(now);
  let best: { t: number; at: string } | null = null;
  times.forEach((time, i) => {
    const temp = temps[i];
    if (temp == null || time < start || time > end) return;
    if (!best || temp < best.t) best = { t: temp, at: time };
  });
  if (!best) return null;
  const b = best as { t: number; at: string };
  return { tMinTonight: b.t, coldestHour: `${b.at}:00+05:30` };
}

/** Parse an Open-Meteo response (object for one location, array for several). */
export function parseOpenMeteo(json: unknown, now: Date): Map<string, NightForecast> {
  const list = (Array.isArray(json) ? json : [json]) as OpenMeteoLocation[];
  const out = new Map<string, NightForecast>();
  for (const loc of list) {
    if (!loc?.hourly?.time) continue;
    const night = summariseNight(loc.hourly.time, loc.hourly.temperature_2m, now);
    if (night) out.set(coordKey({ lat: loc.latitude, lon: loc.longitude }), night);
  }
  return out;
}

/**
 * Fetch forecasts for many coordinates in batches. Results are keyed by the *requested*
 * coordinate (Open-Meteo snaps to its grid, so response coordinates differ slightly).
 */
export async function fetchNightForecasts(
  coords: Coord[],
  now: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<Map<string, NightForecast>> {
  const unique = new Map<string, Coord>();
  for (const c of coords) unique.set(coordKey(c), c);
  const all = [...unique.values()];
  const out = new Map<string, NightForecast>();
  for (let i = 0; i < all.length; i += OPEN_METEO_BATCH) {
    const batch = all.slice(i, i + OPEN_METEO_BATCH);
    const res = await fetchImpl(openMeteoUrl(batch), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    const json = await res.json();
    const list = Array.isArray(json) ? json : [json];
    list.forEach((loc: OpenMeteoLocation, j: number) => {
      const night = loc?.hourly ? summariseNight(loc.hourly.time, loc.hourly.temperature_2m, now) : null;
      if (night && batch[j]) out.set(coordKey(batch[j]!), night);
    });
  }
  return out;
}
