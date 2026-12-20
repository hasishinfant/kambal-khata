import {
  buildDemoSeed,
  coordKey,
  DUSIB_URL,
  type DusibSnapshot,
  fetchNightForecasts,
  GSI,
  ITEMS,
  K,
  loadContext,
  type NightForecast,
  OPEN_METEO_SOURCE,
  parseDusibHtml,
  type Replanner,
  seedItems,
  type Shelter,
  type Store,
  toShelterItem,
} from '@kk/core';

/** Bundled forecast snapshot shape (scripts/fetch-forecast.ts). */
export interface ForecastSnapshot {
  source: string;
  url: string;
  fetchedAt: string;
  window: { start: string; end: string };
  byCoord: Record<string, NightForecast>;
}

export interface IngestStatus {
  dusib?: { ok: boolean; at: string; shelters?: number; error?: string; usedSnapshot?: boolean };
  forecast?: { ok: boolean; at: string; locations?: number; error?: string; usedSnapshot?: boolean };
}

/** Shelters from a DUSIB snapshot, with tonight's forecast applied where we have it. */
export function sheltersFromSnapshot(snap: DusibSnapshot, forecast?: ForecastSnapshot | null): Shelter[] {
  return snap.shelters.map((rec) => {
    const s = toShelterItem(rec, snap);
    const f = forecast?.byCoord[coordKey(s)];
    return f ? { ...s, tMinTonight: f.tMinTonight, coldestHour: f.coldestHour, forecastFetchedAt: forecast!.fetchedAt } : s;
  });
}

async function setStatus(store: Store, patch: IngestStatus) {
  const cur = (await store.get<IngestStatus>(K.sys('ingest'))) ?? {};
  await store.put({ ...K.sys('ingest'), entity: 'sys', ...cur, ...patch });
}

/**
 * Write shelters, keeping each shelter's existing forecast fields (the hourly job owns those).
 * Shelter rows are not in the re-planner's Stream filter, so this does not trigger re-planning.
 */
export async function upsertShelters(store: Store, shelters: Shelter[]): Promise<void> {
  const existing = new Map((await store.queryIndex<Shelter>('GSI1', GSI.shelters())).map((s) => [s.nsCode, s]));
  const queue = [...shelters];
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const old = existing.get(s.nsCode);
      const keep = old && s.tMinTonight == null ? { tMinTonight: old.tMinTonight, coldestHour: old.coldestHour, forecastFetchedAt: old.forecastFetchedAt } : {};
      await store.put({ ...s, ...keep });
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
}

/** Spec I1 + F3: fetch and parse DUSIB; on any failure keep the last good shelters. */
export async function ingestDusib(store: Store, opts: { fetchImpl?: typeof fetch; fallback?: DusibSnapshot } = {}): Promise<IngestStatus['dusib']> {
  const at = new Date().toISOString();
  try {
    const res = await (opts.fetchImpl ?? fetch)(DUSIB_URL, {
      signal: AbortSignal.timeout(30_000),
      headers: { 'user-agent': 'kambal-khata/1.0 (open-source shelter ledger)' },
    });
    if (!res.ok) throw new Error(`DUSIB HTTP ${res.status}`);
    const snap = parseDusibHtml(await res.text(), at);
    await upsertShelters(store, sheltersFromSnapshot(snap));
    const status = { ok: true, at, shelters: snap.shelters.length };
    await setStatus(store, { dusib: status });
    return status;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const have = (await store.queryIndex<Shelter>('GSI1', GSI.shelters(), { limit: 1 })).length > 0;
    if (!have && opts.fallback) {
      // First run with DUSIB down: start from the bundled snapshot, clearly dated.
      await upsertShelters(store, sheltersFromSnapshot(opts.fallback));
      const status = { ok: false, at, error, usedSnapshot: true, shelters: opts.fallback.shelters.length };
      await setStatus(store, { dusib: status });
      return status;
    }
    const status = { ok: false, at, error };
    await setStatus(store, { dusib: status });
    return status;
  }
}

/** Spec I2 + F3: tonight's minimum and coldest hour per shelter; on failure keep the old values. */
export async function ingestForecast(store: Store, opts: { fetchImpl?: typeof fetch; now?: Date } = {}): Promise<IngestStatus['forecast']> {
  const now = opts.now ?? new Date();
  const at = now.toISOString();
  try {
    const shelters = await store.queryIndex<Shelter>('GSI1', GSI.shelters());
    const forecasts = await fetchNightForecasts(shelters.map((s) => ({ lat: s.lat, lon: s.lon })), now, opts.fetchImpl);
    const queue = [...shelters];
    const worker = async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        const f = forecasts.get(coordKey(s));
        if (!f) continue;
        await store.update({ key: K.shelter(s.nsCode), set: { tMinTonight: f.tMinTonight, coldestHour: f.coldestHour, forecastFetchedAt: at, forecastSource: OPEN_METEO_SOURCE } });
      }
    };
    await Promise.all(Array.from({ length: 16 }, worker));
    const status = { ok: true, at, locations: forecasts.size };
    await setStatus(store, { forecast: status });
    return status;
  } catch (e) {
    const status = { ok: false, at, error: e instanceof Error ? e.message : String(e) };
    await setStatus(store, { forecast: status });
    return status;
  }
}

/** After shelters or forecasts change, re-sort the board (urgency depends on both). */
export async function resortBoard(store: Store, replanner: Replanner, now = new Date()): Promise<void> {
  const ctx = await loadContext(store, now);
  for (const item of ITEMS) await replanner.refreshBundleUrgency(item, false, ctx);
}

/** Items that survive a demo reset: real shelters, ingest status, proof results, demo sign-ins and live connections. */
export const keepOnReset = (i: { PK: string; SK: string; test?: boolean }) =>
  (i.PK.startsWith('SHELTER#') && i.SK === 'META' && i.test !== true) || // a proof test's own shelter is scratch data
  i.PK === 'SYS#ingest' ||
  i.PK.startsWith('SYS#proof') ||
  i.PK === 'SYS#demo-users' ||
  i.PK.startsWith('CONN#');

/**
 * Replay mode (report §6.5): seeded collection points, stock, bundles and needs on the real
 * shelters. Idempotent; `reset` first deletes all demo state (runs, ledger, needs, stock).
 */
export async function seedDemo(store: Store, opts: { reset?: boolean; now?: Date } = {}): Promise<{ seeded: boolean; items: number; deleted: number }> {
  let deleted = 0;
  if (opts.reset) {
    const doomed = (await store.scanAll<{ PK: string; SK: string; test?: boolean }>()).filter((i) => !keepOnReset(i));
    const q = [...doomed];
    const del = async () => {
      for (let i = q.shift(); i; i = q.shift()) await store.delete({ PK: i.PK, SK: i.SK });
    };
    await Promise.all(Array.from({ length: 16 }, del));
    deleted = doomed.length;
  } else if (await store.get(K.sys('seed'))) {
    return { seeded: false, items: 0, deleted };
  }
  const now = opts.now ?? new Date();
  const shelters = new Map((await store.queryIndex<Shelter>('GSI1', GSI.shelters())).map((s) => [s.nsCode, s]));
  const items = seedItems(buildDemoSeed(shelters, now));
  const queue = [...items];
  const worker = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) await store.put(i);
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  await store.put({ ...K.sys('seed'), entity: 'sys', seededAt: now.toISOString(), items: items.length });
  return { seeded: true, items: items.length, deleted };
}
