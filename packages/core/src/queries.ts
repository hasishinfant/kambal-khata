import { destinationScore, loadContext, rankDestinations, type Destination } from './context';
import { computeImpact, type ImpactView } from './impact';
import { computeInvariant } from './invariant';
import { ITEMS, isItem, type Item } from './items';
import { GSI, K } from './keys';
import type { LatencySample } from './replanner';
import type { Store } from './store';
import type { Bundle, CollectionPoint, InvariantReport, ItemQty, LedgerEvent, Need, PointStock, Run, Shelter, Zone } from './types';
import { percentile } from './util';

const BOARD_ZONES: Zone[] = ['central', 'north', 'south', 'east', 'west'];
export const DUSIB_STALE_HOURS = 36;

export interface NeedView {
  item: Item;
  requested: number;
  remaining: number;
  committed: number;
  delivered: number;
  overBy: number;
  updatedAt: string;
  origin: Need['origin'];
  version: number;
}

export interface ShelterRow {
  nsCode: string;
  name: string;
  type: string;
  capacity: number;
  lastNightOcc: number | null;
  lastNightDate: string | null;
  nightOcc: (number | null)[];
  nightDates: string[];
  tMinTonight: number | null;
  coldestHour: string | null;
  forecastFetchedAt: string | null;
  fetchedAt: string;
  sourceUpdatedAt: string | null;
  lat: number;
  lon: number;
  geoPrecision: Shelter['geoPrecision'];
  geoLabel: string;
  zone: Zone;
  urgency: number;
  needs: NeedView[];
}

export interface BundleRow {
  bundleId: string;
  pointId: string;
  pointName: string;
  pointNameHi: string;
  zone: Zone;
  items: ItemQty;
  urgency: number;
  destinations: Destination[];
}

export interface MapShelter {
  nsCode: string;
  name: string;
  lat: number;
  lon: number;
  lastNightOcc: number | null;
  capacity: number;
  tMinTonight: number | null;
  hasNeed: boolean;
}

export interface SourceInfo {
  dusib: { fetchedAt: string | null; sourceUpdatedAt: string | null; url: string | null; stale: boolean; shelters: number };
  forecast: { fetchedAt: string | null };
}

export interface BoardView {
  generatedAt: string;
  shelters: ShelterRow[];
  bundles: BundleRow[];
  map: MapShelter[];
  points: CollectionPoint[];
  sources: SourceInfo;
}

export interface RunView extends Run {
  point: { name: string; nameHi: string; lat: number; lon: number } | null;
  shelter: { name: string; lat: number; lon: number; tMinTonight: number | null; coldestHour: string | null } | null;
}

export interface PointView extends CollectionPoint {
  stock: Pick<PointStock, 'item' | 'onHand' | 'reserved' | 'available' | 'donated'>[];
  reservedBundles: (Bundle & { run: Pick<Run, 'runId' | 'volunteerName' | 'destShelter' | 'leaseExpiresAt'> | null })[];
  availableBundles: number;
}

const needView = (n: Need): NeedView => ({
  item: n.item,
  requested: n.requested,
  remaining: n.remaining,
  committed: n.committed,
  delivered: n.delivered,
  overBy: n.overBy,
  updatedAt: n.updatedAt,
  origin: n.origin,
  version: n.version,
});

/** Read models for the three screens. All reads go to the single table; nothing is cached. */
export class KhataQueries {
  constructor(
    private readonly store: Store,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async board(): Promise<BoardView> {
    const now = this.now();
    const ctx = await loadContext(this.store, now);
    const byShelter = new Map<string, Need[]>();
    for (const n of ctx.needs) byShelter.set(n.nsCode, [...(byShelter.get(n.nsCode) ?? []), n]);

    const shelters: ShelterRow[] = [];
    for (const [ns, needs] of byShelter) {
      const s = ctx.shelters.get(ns);
      if (!s) continue;
      const items = Object.fromEntries(needs.map((n) => [n.item, 1])) as ItemQty;
      shelters.push({
        ...this.shelterFields(s),
        urgency: destinationScore(ctx, s, items, null).score,
        needs: needs.map(needView).sort((a, b) => ITEMS.indexOf(a.item) - ITEMS.indexOf(b.item)),
      });
    }
    shelters.sort((a, b) => b.urgency - a.urgency || (a.tMinTonight ?? 99) - (b.tMinTonight ?? 99));

    const lists = await Promise.all(BOARD_ZONES.map((z) => this.store.queryIndex<Bundle>('GSI1', GSI.board(z), { descending: true })));
    const bundles: BundleRow[] = lists
      .flat()
      .filter((b) => b.status === 'AVAILABLE')
      .map((b) => {
        const p = ctx.points.get(b.pointId);
        return {
          bundleId: b.bundleId,
          pointId: b.pointId,
          pointName: p?.name ?? b.pointId,
          pointNameHi: p?.nameHi ?? b.pointId,
          zone: b.zone,
          items: b.items,
          urgency: b.urgency,
          destinations: rankDestinations(ctx, b.items, p ?? null).slice(0, 3),
        };
      })
      .sort((a, b) => b.urgency - a.urgency || a.bundleId.localeCompare(b.bundleId));

    const map: MapShelter[] = [...ctx.shelters.values()]
      .filter((s) => s.operational && s.geoPrecision === 'locality')
      .map((s) => ({
        nsCode: s.nsCode,
        name: s.name,
        lat: s.lat,
        lon: s.lon,
        lastNightOcc: s.lastNightOcc,
        capacity: s.capacity,
        tMinTonight: s.tMinTonight,
        hasNeed: byShelter.has(s.nsCode),
      }));

    return {
      generatedAt: now.toISOString(),
      shelters,
      bundles,
      map,
      points: [...ctx.points.values()],
      sources: this.sources([...ctx.shelters.values()], now),
    };
  }

  private shelterFields(s: Shelter) {
    return {
      nsCode: s.nsCode,
      name: s.name,
      type: s.type,
      capacity: s.capacity,
      lastNightOcc: s.lastNightOcc,
      lastNightDate: s.lastNightDate,
      nightOcc: s.nightOcc,
      nightDates: s.nightDates,
      tMinTonight: s.tMinTonight,
      coldestHour: s.coldestHour,
      forecastFetchedAt: s.forecastFetchedAt,
      fetchedAt: s.fetchedAt,
      sourceUpdatedAt: s.sourceUpdatedAt,
      lat: s.lat,
      lon: s.lon,
      geoPrecision: s.geoPrecision,
      geoLabel: s.geoLabel,
      zone: s.zone,
    };
  }

  private sources(shelters: Shelter[], now: Date): SourceInfo {
    const newest = (vals: (string | null)[]) => vals.filter(Boolean).sort().at(-1) ?? null;
    const fetchedAt = newest(shelters.map((s) => s.fetchedAt));
    return {
      dusib: {
        fetchedAt,
        sourceUpdatedAt: newest(shelters.map((s) => s.sourceUpdatedAt)),
        url: shelters[0]?.sourceUrl ?? null,
        stale: fetchedAt ? now.getTime() - Date.parse(fetchedAt) > DUSIB_STALE_HOURS * 3_600_000 : true,
        shelters: shelters.length,
      },
      forecast: { fetchedAt: newest(shelters.map((s) => s.forecastFetchedAt)) },
    };
  }

  /** All operational shelters (for the desk's shelter picker). */
  async shelterList(): Promise<{ nsCode: string; name: string; type: string; capacity: number; lastNightOcc: number | null }[]> {
    const shelters = await this.store.queryIndex<Shelter>('GSI1', GSI.shelters());
    return shelters
      .filter((s) => s.operational)
      .map((s) => ({ nsCode: s.nsCode, name: s.name, type: s.type, capacity: s.capacity, lastNightOcc: s.lastNightOcc }));
  }

  async shelter(nsCode: string) {
    const s = await this.store.get<Shelter>(K.shelter(nsCode));
    if (!s) return null;
    const [needs, runs] = await Promise.all([
      this.store.query<Need>(`SHELTER#${nsCode}`, { skPrefix: 'NEED#' }),
      this.store.queryIndex<Run>('GSI1', GSI.dest(nsCode)),
    ]);
    return {
      ...this.shelterFields(s),
      source: s.source,
      sourceUrl: s.sourceUrl,
      needs: needs.map(needView),
      incoming: runs.map((r) => ({ runId: r.runId, volunteerName: r.volunteerName, items: r.items, status: r.status, claimedAt: r.claimedAt, pickedUpAt: r.pickedUpAt ?? null, hasOffer: !!r.offer })),
    };
  }

  async points(): Promise<PointView[]> {
    const points = await this.store.queryIndex<CollectionPoint>('GSI1', GSI.points());
    return Promise.all(
      points.map(async (p) => {
        const [stock, claimed, available] = await Promise.all([
          this.store.query<PointStock>(`POINT#${p.pointId}`, { skPrefix: 'STOCK#' }),
          this.store.queryIndex<Bundle>('GSI2', `PT#${p.pointId}`, { skPrefix: 'CLAIMED#' }),
          this.store.queryIndex<Bundle>('GSI2', `PT#${p.pointId}`, { skPrefix: 'AVAILABLE#' }),
        ]);
        const reservedBundles = await Promise.all(
          claimed.map(async (b) => {
            const run = b.runId ? await this.store.get<Run>(K.run(b.runId)) : undefined;
            return { ...b, run: run ? { runId: run.runId, volunteerName: run.volunteerName, destShelter: run.destShelter, leaseExpiresAt: run.leaseExpiresAt } : null };
          }),
        );
        return {
          ...p,
          stock: stock
            .map((s) => ({ item: s.item, onHand: s.onHand, reserved: s.reserved, available: s.available, donated: s.donated }))
            .sort((a, b) => ITEMS.indexOf(a.item) - ITEMS.indexOf(b.item)),
          reservedBundles,
          availableBundles: available.length,
        };
      }),
    );
  }

  private async enrichRuns(runs: Run[]): Promise<RunView[]> {
    const shelterIds = [...new Set(runs.flatMap((r) => [r.destShelter, r.offer?.toShelter].filter(Boolean) as string[]))];
    const pointIds = [...new Set(runs.map((r) => r.pointId))];
    const [shelters, points] = await Promise.all([
      Promise.all(shelterIds.map((id) => this.store.get<Shelter>(K.shelter(id)))),
      Promise.all(pointIds.map((id) => this.store.get<CollectionPoint>(K.point(id)))),
    ]);
    const sMap = new Map(shelters.filter(Boolean).map((s) => [s!.nsCode, s!]));
    const pMap = new Map(points.filter(Boolean).map((p) => [p!.pointId, p!]));
    return runs.map((r) => {
      const s = sMap.get(r.destShelter);
      const p = pMap.get(r.pointId);
      return {
        ...r,
        leaseToken: undefined,
        point: p ? { name: p.name, nameHi: p.nameHi, lat: p.lat, lon: p.lon } : null,
        shelter: s ? { name: s.name, lat: s.lat, lon: s.lon, tMinTonight: s.tMinTonight, coldestHour: s.coldestHour } : null,
      };
    });
  }

  async myRuns(userId: string): Promise<{ active: RunView | null; recent: RunView[] }> {
    const runs = await this.store.queryIndex<Run>('GSI2', GSI.vol(userId), { descending: true, limit: 20 });
    const views = await this.enrichRuns(runs);
    const active = views.find((r) => r.status === 'CLAIMED' || r.status === 'PICKED_UP') ?? null;
    return { active, recent: views };
  }

  async activeRuns(): Promise<RunView[]> {
    const needs = await this.store.queryIndex<Need>('GSI1', GSI.needs());
    const ns = [...new Set(needs.map((n) => n.nsCode))];
    const lists = await Promise.all(ns.map((id) => this.store.queryIndex<Run>('GSI1', GSI.dest(id))));
    const runs = lists.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return this.enrichRuns(runs);
  }

  async ledger(item: string | undefined, limit = 100, includeTest = false): Promise<LedgerEvent[]> {
    const items: Item[] = item && isItem(item) ? [item] : [...ITEMS];
    const lists = await Promise.all(items.map((i) => this.store.query<LedgerEvent>(`LEDGER#${i}`, { descending: true, limit: includeTest ? limit : limit * 3 })));
    return lists
      .flat()
      .filter((e) => includeTest || !e.test)
      .sort((a, b) => b.ts.localeCompare(a.ts))
      .slice(0, limit);
  }

  /** Public, aggregate-only: counts and place names, never a person's name. */
  async impact(): Promise<ImpactView> {
    return computeImpact(await loadContext(this.store, this.now()));
  }

  async invariant(): Promise<InvariantReport> {
    const stored = await this.store.get<InvariantReport>(K.sys('invariant'), true);
    if (stored) return stored;
    return computeInvariant(await this.store.scanAll(), this.now());
  }

  async latency(includeTest = true) {
    const rec = await this.store.get<{ samples: LatencySample[] }>(K.sys('latency'), true);
    const samples = (rec?.samples ?? []).filter((s) => includeTest || !s.test);
    const ms = samples.map((s) => s.ms);
    return { count: ms.length, p50: percentile(ms, 50), p95: percentile(ms, 95), max: ms.length ? Math.max(...ms) : null, samples: samples.slice(-30) };
  }

  async sys<T = Record<string, unknown>>(name: string): Promise<T | null> {
    return ((await this.store.get<T>(K.sys(name), true)) as T | undefined) ?? null;
  }
}
