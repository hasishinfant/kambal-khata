import { bundleUrgency, loadContext, rankDestinations, type PlanContext } from './context';
import { computeInvariant } from './invariant';
import type { Item } from './items';
import { GSI, K } from './keys';
import { type Metrics, noopMetrics, type KhataService } from './service';
import { type Store, TxCancelled } from './store';
import type { Bundle, ChangeRecord, InvariantReport, Need, RerouteOffer, Role, Run, Zone } from './types';
import { MSG } from './messages';
import { newId, sleep, toIstIso } from './util';

export interface Notifier {
  toUser(userId: string, msg: Record<string, unknown>): Promise<void>;
  toRole(role: Role, msg: Record<string, unknown>): Promise<void>;
  broadcast(msg: Record<string, unknown>): Promise<void>;
}

export const noopNotifier: Notifier = { toUser: async () => {}, toRole: async () => {}, broadcast: async () => {} };

/** Spec design §6.1: only these key prefixes can trigger re-planning (mirrors the Stream filter). */
export function isReplanRelevant(keys: { PK: string; SK: string }): boolean {
  return (
    (keys.PK.startsWith('SHELTER#') && keys.SK.startsWith('NEED#')) ||
    keys.PK.startsWith('RUN#') ||
    keys.PK.startsWith('BUNDLE#') ||
    keys.PK.startsWith('POINT#') ||
    keys.PK.startsWith('LEDGER#')
  );
}

const SWEEP_GRACE_MS = 30_000;
/** On a real table the check reads every item, so a busy night runs it at most this often. The 5-minute schedule is the backstop. */
const INVARIANT_MIN_GAP_MS = 30_000;
const LATENCY_SAMPLES = 200;
const BOARD_ZONES: Zone[] = ['central', 'north', 'south', 'east', 'west'];

export interface LatencySample {
  ms: number;
  at: string;
  nsCode: string;
  runId: string;
  test?: boolean;
}

/**
 * Stream consumer (report §7.5): re-plans when needs change, re-sorts the board, notifies
 * volunteers and runs the invariant check on every batch. Batches are processed one at a time,
 * like records from one Stream shard.
 */
export class Replanner {
  private chain: Promise<void> = Promise.resolve();
  lastInvariant: InvariantReport | null = null;
  private lastCheckMs = 0;

  constructor(
    private readonly store: Store,
    private readonly service: KhataService,
    private readonly notifier: Notifier = noopNotifier,
    private readonly metrics: Metrics = noopMetrics,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Queue a batch; resolves when this batch has been processed. */
  handle(records: ChangeRecord[]): Promise<void> {
    const run = this.chain.then(() => this.process(records));
    this.chain = run.catch((e) => console.error('[replanner] batch failed', e));
    return run;
  }

  private async process(records: ChangeRecord[]): Promise<void> {
    const relevant = records.filter((r) => isReplanRelevant(r.keys));
    if (relevant.length === 0) return;
    const now = this.now();
    const ctxCache = new Map<boolean, Promise<PlanContext>>();
    const ctxFor = (test: boolean) => {
      let c = ctxCache.get(test);
      if (!c) {
        c = loadContext(this.store, now, test);
        ctxCache.set(test, c);
      }
      return c;
    };

    const refresh = new Set<string>();
    const rose: Need[] = [];
    for (const r of relevant) {
      if (!r.keys.SK.startsWith('NEED#') || !r.newImage) continue;
      const need = r.newImage as Need;
      const old = r.oldImage as Need | undefined;
      if (need.overBy > 0 && (!old || old.version !== need.version)) {
        await this.planReroutes(need, await ctxFor(!!need.test));
      }
      if (!old || old.remaining !== need.remaining) refresh.add(`${need.test ? 1 : 0}|${need.item}`);
      // Only a desk raising its request counts as "need rose" (releases also raise remaining).
      const raised = old ? need.requested > old.requested : need.remaining > 0 && need.updatedBy !== 'seed';
      if (raised && need.remaining > 0) rose.push(need);
    }

    for (const key of refresh) {
      const [t, item] = key.split('|') as [string, Item];
      await this.refreshBundleUrgency(item, t === '1', await ctxFor(t === '1'));
    }
    for (const need of rose.filter((n) => !n.test)) {
      const ctx = await ctxFor(false);
      const shelter = ctx.shelters.get(need.nsCode);
      await this.notifier.toRole('volunteer', {
        type: 'need-rose',
        nsCode: need.nsCode,
        name: shelter?.name ?? need.nsCode,
        item: need.item,
        remaining: need.remaining,
        urgency: need.urgency,
        tMinTonight: shelter?.tMinTonight ?? null,
      });
    }
    // Spec S3: tell the volunteer their claim lapsed (the board already has the bundle back).
    for (const r of relevant) {
      const run = r.newImage as Run | undefined;
      const old = r.oldImage as Run | undefined;
      if (!run || run.entity !== 'run' || run.test) continue;
      if (run.status === 'RELEASED' && old?.status === 'CLAIMED' && run.releaseCause === 'lease-expired') {
        await this.notifier.toUser(run.volunteerId, {
          type: 'lease-expired',
          runId: run.runId,
          bundleId: run.bundleId,
          message: MSG.leaseExpired(toIstIso(new Date(run.releasedAt ?? now.toISOString()))),
        });
      }
    }
    await this.notifier.broadcast({ type: 'changed', at: now.toISOString(), records: relevant.length });
    const gap = this.store.kind === 'memory' ? 0 : INVARIANT_MIN_GAP_MS;
    if (now.getTime() - this.lastCheckMs >= gap) await this.checkInvariant();
  }

  /** Spec R1: choose affected runs and offer each the best alternative shelter. */
  async planReroutes(need: Need, ctx: PlanContext): Promise<number> {
    const runs = (await this.store.queryIndex<Run>('GSI1', GSI.dest(need.nsCode))).filter(
      (r) => (r.status === 'CLAIMED' || r.status === 'PICKED_UP') && (r.items[need.item] ?? 0) > 0,
    );
    const ordered = [
      ...runs.filter((r) => r.status === 'CLAIMED').sort((a, b) => a.claimedAt.localeCompare(b.claimedAt)),
      // No GPS: the most recent pickup is the proxy for "least distance covered".
      ...runs.filter((r) => r.status === 'PICKED_UP').sort((a, b) => (b.pickedUpAt ?? '').localeCompare(a.pickedUpAt ?? '')),
    ];
    let delta = need.overBy;
    let offers = 0;
    for (const run of ordered) {
      if (delta <= 0) break;
      const n = run.items[need.item] ?? 0;
      if (run.offer) {
        delta -= n;
        continue;
      }
      const origin = run.status === 'CLAIMED' ? ctx.points.get(run.pointId) : ctx.shelters.get(run.destShelter);
      const alt = rankDestinations(ctx, run.items, origin ?? null, run.destShelter)[0];
      if (!alt) {
        await this.notifier.toRole('coordinator', { type: 'no-alternative', runId: run.runId, nsCode: need.nsCode, item: need.item });
        continue;
      }
      const offer: RerouteOffer = {
        offerId: newId('O'),
        fromShelter: run.destShelter,
        toShelter: alt.nsCode,
        toName: alt.name,
        score: alt.score,
        tMinTonight: alt.tMinTonight,
        coldestHour: alt.coldestHour,
        distanceKm: alt.distanceKm,
        offeredAt: this.now().toISOString(),
        needUpdatedAt: need.updatedAt,
      };
      try {
        // Offers do not bump the version, so they never invalidate a pending pickup or delivery.
        await this.store.update({
          key: K.run(run.runId),
          set: { offer, offerId: offer.offerId },
          conds: [
            { attr: 'status', op: 'in', values: ['CLAIMED', 'PICKED_UP'] },
            { attr: 'version', op: 'eq', value: run.version },
          ],
        });
      } catch (e) {
        if (e instanceof TxCancelled) continue;
        throw e;
      }
      await this.notifier.toUser(run.volunteerId, { type: 'reroute-offer', runId: run.runId, offer });
      const ms = Math.max(0, Date.now() - Date.parse(need.updatedAt));
      this.metrics.value('RerouteLatencyMs', ms, 'Milliseconds');
      await this.recordLatency({ ms, at: new Date().toISOString(), nsCode: need.nsCode, runId: run.runId, ...(need.test ? { test: true } : {}) });
      offers++;
      delta -= n;
    }
    return offers;
  }

  /** Spec R3: re-sort the board (GSI1SK) for available bundles carrying this item. */
  async refreshBundleUrgency(item: Item, test: boolean, ctx: PlanContext): Promise<void> {
    const zones: Zone[] = test ? ['test'] : BOARD_ZONES;
    for (const zone of zones) {
      const bundles = await this.store.queryIndex<Bundle>('GSI1', GSI.board(zone));
      for (const b of bundles) {
        if (!(b.items[item] && b.items[item]! > 0)) continue;
        const { urgency, bestShelter } = bundleUrgency(ctx, b);
        if (Math.abs(urgency - b.urgency) < 0.001 && bestShelter === (b.bestShelter ?? null)) continue;
        try {
          await this.store.update({
            key: K.bundle(b.bundleId),
            set: { urgency, bestShelter, GSI1SK: GSI.boardSk(urgency, b.bundleId) },
            conds: [
              { attr: 'status', op: 'eq', value: 'AVAILABLE' },
              { attr: 'GSI1PK', op: 'exists' },
            ],
          });
        } catch (e) {
          if (!(e instanceof TxCancelled)) throw e; // claimed meanwhile: fine
        }
      }
    }
  }

  private async recordLatency(sample: LatencySample) {
    const cur = await this.store.get<{ samples: LatencySample[] }>(K.sys('latency'), true);
    const samples = [...(cur?.samples ?? []), sample].slice(-LATENCY_SAMPLES);
    await this.store.put({ ...K.sys('latency'), entity: 'sys', samples, updatedAt: sample.at });
  }

  /**
   * Spec R4 / L3: recompute drift and double claims, publish them, and release claims whose
   * lease is long past (safety net if a lease execution never started).
   */
  async checkInvariant(): Promise<InvariantReport> {
    this.lastCheckMs = this.now().getTime();
    let items: Record<string, any>[] = [];
    let report: InvariantReport | null = null;
    let skew = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      items = await this.store.scanAll();
      report = computeInvariant(items, this.now());
      // A DynamoDB Scan is not isolated from concurrent transactions; re-read before reporting.
      if (report.drift === 0 || this.store.kind === 'memory') break;
      skew++;
      await sleep(300);
    }
    const r = report!;
    if (r.drift === 0 && skew > 0) r.snapshotSkew = skew;

    const nowMs = this.now().getTime();
    const expired = items.filter(
      (i) => i.entity === 'run' && i.status === 'CLAIMED' && Date.parse(i.leaseExpiresAt) + SWEEP_GRACE_MS < nowMs,
    );
    for (const run of expired) {
      await this.service.release('system', run.runId, 'lease-expired', { volunteerId: run.volunteerId }).catch((e) => console.error('[sweeper]', e));
    }

    await this.store.put({ ...K.sys('invariant'), entity: 'sys', ...r });
    this.metrics.value('StockDriftUnits', r.drift, 'Count');
    this.metrics.value('DoubleClaims', r.doubleClaims, 'Count');
    this.lastInvariant = r;
    await this.notifier.broadcast({ type: 'invariant', drift: r.drift, doubleClaims: r.doubleClaims, ledgerEvents: r.ledgerEvents, checkedAt: r.checkedAt });
    return r;
  }
}
