import { bundleUrgency, loadContext, needUrgency, rankDestinations, type Destination, type PlanContext } from './context';
import { roadKm } from './geo';
import { isItem, type Item } from './items';
import { GSI, K } from './keys';
import { type ErrorCode, MSG, STATUS_OF } from './messages';
import { IdempotentParameterMismatch, type Store, TxCancelled, type TxOp } from './store';
import type {
  Actor,
  Bilingual,
  Bundle,
  CollectionPoint,
  IdempotencyRecord,
  ItemQty,
  LedgerCause,
  LedgerEvent,
  Need,
  PointStock,
  Role,
  Run,
  Shelter,
} from './types';
import { backoffMs, isValidKey, newId, sleep } from './util';

/* ------------------------------------------------------------------ ports */

/** Step Functions lease (spec S1-S3) or its local timer equivalent. */
export interface LeaseGateway {
  start(run: Run): Promise<void>;
  /** End the lease because the unit was picked up or the claim was released by hand. */
  complete(run: Run, outcome: 'picked-up' | 'released'): Promise<void>;
  heartbeat(run: Run): Promise<void>;
}

/** CloudWatch EMF metrics (spec M1) or an in-memory counter. */
export interface Metrics {
  count(name: string, value?: number): void;
  value(name: string, value: number, unit?: 'Milliseconds' | 'Count' | 'None'): void;
}

export const noopLeases: LeaseGateway = { start: async () => {}, complete: async () => {}, heartbeat: async () => {} };
export const noopMetrics: Metrics = { count: () => {}, value: () => {} };

export interface ServiceConfig {
  leaseSeconds: number;
  heartbeatSeconds: number;
  /** Proof runs operate on test-zone entities only. */
  test?: boolean;
}

export const PROD_LEASE = { leaseSeconds: 2700, heartbeatSeconds: 1800 };
export const TEST_LEASE = { leaseSeconds: 60, heartbeatSeconds: 50 };

/* ---------------------------------------------------------------- results */

export type Fail = {
  ok: false;
  status: number;
  code: ErrorCode;
  message: Bilingual;
  alternatives?: AlternativeBundle[];
  suggestion?: Destination | null;
  run?: Run;
};
export type Ok<T = {}> = { ok: true; status: 200; message?: Bilingual } & T;
export type Result<T = {}> = Ok<T> | Fail;

export interface AlternativeBundle {
  bundleId: string;
  pointId: string;
  pointName: string;
  items: ItemQty;
  distanceKm: number;
  bestShelter: string | null;
}

const fail = (code: ErrorCode, message: Bilingual, extra: Partial<Fail> = {}): Fail => ({
  ok: false,
  status: STATUS_OF[code],
  code,
  message,
  ...extra,
});

export const hasRole = (actor: Actor, role: Role) => actor.roles.includes(role);

const MAX_ATTEMPTS = 8;
const IDEM_TTL_S = 24 * 3600;

function entries(items: ItemQty): [Item, number][] {
  return (Object.entries(items) as [Item, number][]).filter(([, n]) => n > 0);
}

/** outstanding = requested − delivered; see specs/design.md §1. */
export function recomputeNeed(requested: number, delivered: number, committed: number) {
  const outstanding = requested - delivered;
  return { remaining: Math.max(0, outstanding - committed), overBy: Math.max(0, committed - outstanding) };
}

function ledgerOp(
  ts: string,
  e: Omit<LedgerEvent, 'PK' | 'SK' | 'entity' | 'ts'>,
): TxOp {
  return {
    type: 'put',
    label: `ledger:${e.item}`,
    item: { ...K.ledger(e.item, ts, e.eventId), entity: 'ledger', ts, ...e },
    conds: [{ attr: 'PK', op: 'not_exists' }],
  };
}

/* ---------------------------------------------------------------- service */

/**
 * Custody ledger commands (report §7.4-7.5). Every state change is one transaction that
 * includes its ledger event(s); every race is decided by a condition in that transaction.
 */
export class KhataService {
  constructor(
    private readonly store: Store,
    private leases: LeaseGateway = noopLeases,
    private readonly metrics: Metrics = noopMetrics,
    readonly config: ServiceConfig = { ...PROD_LEASE },
    private readonly now: () => Date = () => new Date(),
  ) {}

  setLeaseGateway(leases: LeaseGateway) {
    this.leases = leases;
  }

  private iso() {
    return this.now().toISOString();
  }

  private ctx(): Promise<PlanContext> {
    return loadContext(this.store, this.now(), this.config.test);
  }

  /* ------------------------------------------------------------- claim */

  /** Spec C1-C4. */
  async claim(actor: Actor, input: { bundleId: string; nsCode: string; idempotencyKey: string }): Promise<Result<{ run: Run; replay?: boolean }>> {
    if (!hasRole(actor, 'volunteer')) return fail('FORBIDDEN', MSG.forbidden());
    const { bundleId, nsCode, idempotencyKey: key } = input;
    if (!isValidKey(key)) return fail('INVALID', MSG.invalid('idempotencyKey must be 8-36 characters [A-Za-z0-9_-]'));
    if (!bundleId || !nsCode) return fail('INVALID', MSG.invalid('bundleId and nsCode are required'));
    const params = JSON.stringify({ op: 'claim', bundleId, nsCode, user: actor.userId });

    const prior = await this.replayIdempotent(key, params);
    if (prior) return prior;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const bundle = await this.store.get<Bundle>(K.bundle(bundleId), true);
      if (!bundle) return fail('NOT_FOUND', MSG.notFound('Bundle'));
      if (bundle.status !== 'AVAILABLE') {
        this.metrics.count('ClaimConflicts');
        return this.bundleTaken(bundle);
      }
      const shelter = await this.store.get<Shelter>(K.shelter(nsCode));
      if (!shelter) return fail('NOT_FOUND', MSG.notFound('Shelter'));

      const now = this.iso();
      const runId = `R${key.replace(/-/g, '')}`.slice(0, 33);
      const leaseExpiresAt = new Date(this.now().getTime() + this.config.leaseSeconds * 1000).toISOString();
      const run: Run = {
        ...K.run(runId),
        GSI1PK: GSI.dest(nsCode),
        GSI1SK: `CLAIMED#${runId}`,
        GSI2PK: GSI.vol(actor.userId),
        GSI2SK: now,
        entity: 'run',
        runId,
        volunteerId: actor.userId,
        volunteerName: actor.name,
        bundleId,
        pointId: bundle.pointId,
        destShelter: nsCode,
        items: bundle.items,
        status: 'CLAIMED',
        version: 1,
        claimedAt: now,
        leaseSeconds: this.config.leaseSeconds,
        heartbeatSeconds: this.config.heartbeatSeconds,
        leaseExpiresAt,
        idempotencyKey: key,
        updatedAt: now,
        ...(this.config.test ? { test: true } : {}),
      };
      const items = entries(bundle.items);
      const ops: TxOp[] = [
        // [0] the bundle: decides the race between volunteers.
        {
          type: 'update',
          label: 'bundle',
          key: K.bundle(bundleId),
          set: { status: 'CLAIMED', claimedBy: actor.userId, destShelter: nsCode, runId, updatedAt: now, GSI2SK: `CLAIMED#${bundleId}` },
          inc: { version: 1 },
          remove: ['GSI1PK', 'GSI1SK'],
          conds: [
            { attr: 'status', op: 'eq', value: 'AVAILABLE' },
            { attr: 'version', op: 'eq', value: bundle.version },
          ],
        },
        // [1] the need: remaining is stored explicitly because conditions cannot do arithmetic.
        ...items.map(
          ([item, n]): TxOp => ({
            type: 'update',
            label: `need:${item}`,
            key: K.need(nsCode, item),
            set: { updatedAt: now },
            inc: { remaining: -n, committed: n, version: 1 },
            conds: [{ attr: 'remaining', op: 'gte', value: n }],
          }),
        ),
        // [2] the run.
        { type: 'put', label: 'run', item: run, conds: [{ attr: 'PK', op: 'not_exists' }] },
        // point stock: available → reserved.
        ...items.map(
          ([item, n]): TxOp => ({
            type: 'update',
            label: `stock:${item}`,
            key: K.stock(bundle.pointId, item),
            inc: { available: -n, reserved: n, version: 1 },
            conds: [{ attr: 'available', op: 'gte', value: n }],
          }),
        ),
        // [3] ledger: point → reserved.
        ...items.map(([item, n]) =>
          ledgerOp(now, {
            eventId: `${runId}.claim.${item}`,
            item,
            from: `point:${bundle.pointId}`,
            to: `reserved:${runId}`,
            qty: n,
            actor: actor.userId,
            cause: 'claim',
            idempotencyKey: key,
            runId,
            bundleId,
            pointId: bundle.pointId,
            toShelter: nsCode,
            ...(this.config.test ? { test: true } : {}),
          }),
        ),
        {
          type: 'put',
          label: 'idem',
          item: {
            ...K.idem(key),
            entity: 'idem',
            params,
            resultRef: runId,
            createdAt: now,
            ttl: Math.floor(this.now().getTime() / 1000) + IDEM_TTL_S,
          },
          conds: [{ attr: 'PK', op: 'not_exists' }],
        },
      ];

      try {
        // The idempotency key is the ClientRequestToken on the first attempt. A retry after a
        // TransactionConflict carries new timestamps, so it relies on the IDEMP# condition alone.
        await this.store.transact(ops, attempt === 0 ? key : undefined);
      } catch (e) {
        if (e instanceof IdempotentParameterMismatch) {
          const prior = await this.replayIdempotent(key, params);
          if (prior) return prior;
          // No committed claim under this key: an earlier attempt was cancelled. Retry tokenless.
          await sleep(backoffMs(attempt));
          continue;
        }
        if (!(e instanceof TxCancelled)) throw e;
        if (e.failedOp('idem') || e.failedOp('run')) {
          return (await this.replayIdempotent(key, params)) ?? fail('IDEMPOTENCY_MISMATCH', MSG.idempotencyMismatch());
        }
        if (e.failedOp('bundle')) {
          this.metrics.count('ClaimConflicts');
          return this.bundleTaken(bundle);
        }
        if (e.failedOp('need:')) {
          this.metrics.count('ClaimNeedFilled');
          return this.needFilled(bundle, nsCode);
        }
        // A failed stock check means the point's stock moved under us, usually because a rival
        // claim of this same bundle won (DynamoDB may report the bundle op itself only as a
        // conflict). Re-read: the next pass answers BUNDLE_TAKEN, or claims if it is still free.
        if (e.onlyConflicts() || e.failedOp('stock:')) {
          await sleep(backoffMs(attempt));
          continue;
        }
        return fail('STATE_CONFLICT', MSG.stateConflict());
      }

      // The claim is committed even if starting the lease fails; the sweeper is the safety net.
      try {
        await this.leases.start(run);
      } catch (err) {
        console.error('[claim] lease start failed; sweeper will release on expiry', runId, err);
      }
      this.metrics.count('ClaimSuccess');
      return { ok: true, status: 200, run, message: MSG.claimed(Math.round(this.config.leaseSeconds / 60)) };
    }
    return fail('BUSY', MSG.busy());
  }

  /** Same key + same parameters → the original result. Same key + other parameters → mismatch. */
  private async replayIdempotent(key: string, params: string): Promise<Result<{ run: Run; replay?: boolean }> | null> {
    const rec = await this.store.get<IdempotencyRecord>(K.idem(key), true);
    if (!rec) return null;
    if (rec.params !== params) return fail('IDEMPOTENCY_MISMATCH', MSG.idempotencyMismatch());
    const run = await this.store.get<Run>(K.run(rec.resultRef), true);
    if (!run) return null;
    return { ok: true, status: 200, run, replay: true, message: MSG.claimed(Math.round(run.leaseSeconds / 60)) };
  }

  private async bundleTaken(bundle: Bundle): Promise<Fail> {
    const alternatives = await this.nearbyBundles(bundle, 3);
    return fail('BUNDLE_TAKEN', MSG.bundleTaken(alternatives.length), { alternatives });
  }

  private async needFilled(bundle: Bundle, nsCode: string): Promise<Fail> {
    const ctx = await this.ctx();
    const suggestion = rankDestinations(ctx, bundle.items, ctx.points.get(bundle.pointId) ?? null, nsCode)[0] ?? null;
    return fail('NEED_FILLED', MSG.needFilled(suggestion?.name ?? null), { suggestion });
  }

  /** Up to `limit` available bundles with the same items, nearest to the taken bundle's point. */
  async nearbyBundles(bundle: Bundle, limit: number): Promise<AlternativeBundle[]> {
    const ctx = await this.ctx();
    const origin = ctx.points.get(bundle.pointId);
    const zones = this.config.test ? (['test'] as const) : (['central', 'north', 'south', 'east', 'west'] as const);
    const lists = await Promise.all(zones.map((z) => this.store.queryIndex<Bundle>('GSI1', GSI.board(z))));
    const wanted = Object.keys(bundle.items);
    return lists
      .flat()
      .filter((b) => b.bundleId !== bundle.bundleId && b.status === 'AVAILABLE' && wanted.some((i) => (b.items as any)[i] > 0))
      .map((b) => {
        const p = ctx.points.get(b.pointId);
        return {
          bundleId: b.bundleId,
          pointId: b.pointId,
          pointName: p?.name ?? b.pointId,
          items: b.items,
          distanceKm: origin && p ? Math.round(roadKm(origin, p) * 10) / 10 : 0,
          bestShelter: b.bestShelter ?? null,
        };
      })
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, limit);
  }

  /* ------------------------------------------------------------ pickup */

  /** Spec S2: conditional transaction, then SendTaskSuccess. */
  async pickup(actor: Actor, runId: string): Promise<Result<{ run: Run; already?: boolean }>> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const run = await this.store.get<Run>(K.run(runId), true);
      if (!run) return fail('NOT_FOUND', MSG.notFound('Run'));
      if (run.volunteerId !== actor.userId && !hasRole(actor, 'coordinator')) return fail('FORBIDDEN', MSG.forbidden());
      if (run.status === 'PICKED_UP' || run.status === 'DELIVERED') return { ok: true, status: 200, run, already: true, message: MSG.alreadyDone() };
      if (run.status === 'RELEASED') return this.releasedFail(run);

      const now = this.iso();
      const items = entries(run.items);
      const ops: TxOp[] = [
        {
          type: 'update',
          label: 'run',
          key: K.run(runId),
          set: { status: 'PICKED_UP', pickedUpAt: now, updatedAt: now, GSI1SK: `PICKED_UP#${runId}`, GSI2SK: now },
          inc: { version: 1 },
          conds: [
            { attr: 'status', op: 'eq', value: 'CLAIMED' },
            { attr: 'version', op: 'eq', value: run.version },
          ],
        },
        {
          type: 'update',
          label: 'bundle',
          key: K.bundle(run.bundleId),
          set: { status: 'PICKED_UP', updatedAt: now, GSI2SK: `PICKED_UP#${run.bundleId}` },
          inc: { version: 1 },
          conds: [
            { attr: 'status', op: 'eq', value: 'CLAIMED' },
            { attr: 'runId', op: 'eq', value: runId },
          ],
        },
        ...items.map(
          ([item, n]): TxOp => ({
            type: 'update',
            label: `stock:${item}`,
            key: K.stock(run.pointId, item),
            inc: { onHand: -n, reserved: -n, version: 1 },
            conds: [{ attr: 'reserved', op: 'gte', value: n }],
          }),
        ),
        ...items.map(([item, n]) =>
          ledgerOp(now, {
            eventId: `${runId}.pickup.${item}`,
            item,
            from: `reserved:${runId}`,
            to: `transit:${runId}`,
            qty: n,
            actor: actor.userId,
            cause: 'pickup',
            runId,
            bundleId: run.bundleId,
            pointId: run.pointId,
            toShelter: run.destShelter,
            ...(run.test ? { test: true } : {}),
          }),
        ),
      ];
      try {
        await this.store.transact(ops);
      } catch (e) {
        if (!(e instanceof TxCancelled)) throw e;
        if (e.onlyConflicts() || e.failedOp('run')) {
          await sleep(backoffMs(attempt));
          continue; // re-read: released (late pickup) or already picked up
        }
        return fail('STATE_CONFLICT', MSG.stateConflict());
      }
      const fresh = (await this.store.get<Run>(K.run(runId), true)) ?? run;
      try {
        await this.leases.complete(fresh, 'picked-up');
      } catch (err) {
        console.error('[pickup] SendTaskSuccess failed (harmless: release is conditioned on CLAIMED)', runId, err);
      }
      return { ok: true, status: 200, run: fresh, message: MSG.pickedUp() };
    }
    return fail('BUSY', MSG.busy());
  }

  private releasedFail(run: Run): Fail {
    return run.releaseCause === 'lease-expired'
      ? fail('LEASE_EXPIRED', MSG.leaseExpired(run.releasedAt ? new Date(Date.parse(run.releasedAt) + 330 * 60_000).toISOString() : null), { run })
      : fail('RELEASED', MSG.released(), { run });
  }

  /* ----------------------------------------------------------- deliver */

  /** Spec D1: conditioned on the run's version, so a re-route and a delivery cannot both win. */
  async deliver(actor: Actor, runId: string, opts: { expectedShelter?: string } = {}): Promise<Result<{ run: Run; already?: boolean }>> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const run = await this.store.get<Run>(K.run(runId), true);
      if (!run) return fail('NOT_FOUND', MSG.notFound('Run'));
      if (run.volunteerId !== actor.userId && !hasRole(actor, 'coordinator')) return fail('FORBIDDEN', MSG.forbidden());
      if (run.status === 'DELIVERED') return { ok: true, status: 200, run, already: true, message: MSG.alreadyDone() };
      if (run.status === 'RELEASED') return this.releasedFail(run);
      // A re-route committed in between: never record the delivery at a shelter the volunteer did not see.
      if (opts.expectedShelter && run.destShelter !== opts.expectedShelter) {
        return fail('STATE_CONFLICT', { en: 'Your destination changed just now. Check the new shelter.', hi: 'आपकी मंज़िल अभी बदली है। नया शेल्टर देखें।' }, { run });
      }
      if (run.status !== 'PICKED_UP') return fail('STATE_CONFLICT', { en: 'Tap "Picked up" first.', hi: 'पहले "उठा लिया" दबाइए।' });

      const now = this.iso();
      const items = entries(run.items);
      const ops: TxOp[] = [
        {
          type: 'update',
          label: 'run',
          key: K.run(runId),
          set: { status: 'DELIVERED', deliveredAt: now, updatedAt: now, GSI2SK: now },
          inc: { version: 1 },
          remove: ['GSI1PK', 'GSI1SK', 'offer', 'offerId'],
          conds: [
            { attr: 'status', op: 'eq', value: 'PICKED_UP' },
            { attr: 'version', op: 'eq', value: run.version },
          ],
        },
        {
          type: 'update',
          label: 'bundle',
          key: K.bundle(run.bundleId),
          set: { status: 'DELIVERED', destShelter: run.destShelter, updatedAt: now, GSI2SK: `DELIVERED#${run.bundleId}` },
          inc: { version: 1 },
          conds: [{ attr: 'runId', op: 'eq', value: runId }],
        },
        ...items.map(
          ([item, n]): TxOp => ({
            type: 'update',
            label: `need:${item}`,
            key: K.need(run.destShelter, item),
            set: { updatedAt: now },
            inc: { committed: -n, delivered: n, version: 1 },
            conds: [{ attr: 'committed', op: 'gte', value: n }],
          }),
        ),
        ...items.map(([item, n]) =>
          ledgerOp(now, {
            eventId: `${runId}.deliver.${item}`,
            item,
            from: `transit:${runId}`,
            to: `shelter:${run.destShelter}`,
            qty: n,
            actor: actor.userId,
            cause: 'deliver',
            runId,
            bundleId: run.bundleId,
            toShelter: run.destShelter,
            ...(run.test ? { test: true } : {}),
          }),
        ),
      ];
      try {
        await this.store.transact(ops);
      } catch (e) {
        if (!(e instanceof TxCancelled)) throw e;
        if (e.onlyConflicts() || e.failedOp('run')) {
          await sleep(backoffMs(attempt));
          continue;
        }
        return fail('STATE_CONFLICT', MSG.stateConflict());
      }
      const shelter = await this.store.get<Shelter>(K.shelter(run.destShelter));
      const fresh = (await this.store.get<Run>(K.run(runId), true)) ?? run;
      return { ok: true, status: 200, run: fresh, message: MSG.delivered(shelter?.name ?? run.destShelter) };
    }
    return fail('BUSY', MSG.busy());
  }

  /* ----------------------------------------------------------- release */

  /**
   * Spec S3: conditioned on status = CLAIMED, claimedBy = V and the current version, so a late
   * pickup and a release cannot both apply. Restores remaining; writes a ledger event.
   */
  async release(
    actor: Actor | 'system',
    runId: string,
    cause: Extract<LedgerCause, 'release' | 'lease-expired'> = 'release',
    opts: { volunteerId?: string } = {},
  ): Promise<Result<{ run: Run; already?: boolean }>> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const run = await this.store.get<Run>(K.run(runId), true);
      if (!run) return fail('NOT_FOUND', MSG.notFound('Run'));
      if (actor !== 'system' && run.volunteerId !== actor.userId && !hasRole(actor, 'coordinator')) return fail('FORBIDDEN', MSG.forbidden());
      if (opts.volunteerId && run.volunteerId !== opts.volunteerId) return fail('STATE_CONFLICT', MSG.stateConflict());
      if (run.status === 'RELEASED') return { ok: true, status: 200, run, already: true, message: MSG.released() };
      if (run.status !== 'CLAIMED') return fail('STATE_CONFLICT', MSG.alreadyDone(), { run });

      const bundle = await this.store.get<Bundle>(K.bundle(run.bundleId), true);
      if (!bundle) return fail('NOT_FOUND', MSG.notFound('Bundle'));
      const items = entries(run.items);
      const needs = await Promise.all(items.map(([item]) => this.store.get<Need>(K.need(run.destShelter, item), true)));
      const ctx = await this.ctx();
      const { urgency, bestShelter } = bundleUrgency(ctx, bundle);
      const now = this.iso();
      const actorId = actor === 'system' ? 'system:lease' : actor.userId;

      const ops: TxOp[] = [
        {
          type: 'update',
          label: 'run',
          key: K.run(runId),
          set: { status: 'RELEASED', releasedAt: now, releaseCause: cause, updatedAt: now, GSI2SK: now },
          inc: { version: 1 },
          remove: ['GSI1PK', 'GSI1SK', 'offer', 'offerId', 'leaseToken'],
          conds: [
            { attr: 'status', op: 'eq', value: 'CLAIMED' },
            { attr: 'volunteerId', op: 'eq', value: run.volunteerId },
            { attr: 'version', op: 'eq', value: run.version },
          ],
        },
        {
          type: 'update',
          label: 'bundle',
          key: K.bundle(run.bundleId),
          set: {
            status: 'AVAILABLE',
            updatedAt: now,
            urgency,
            bestShelter,
            GSI1PK: GSI.board(bundle.zone),
            GSI1SK: GSI.boardSk(urgency, bundle.bundleId),
            GSI2SK: `AVAILABLE#${bundle.bundleId}`,
          },
          inc: { version: 1 },
          remove: ['claimedBy', 'destShelter', 'runId'],
          conds: [
            { attr: 'status', op: 'eq', value: 'CLAIMED' },
            { attr: 'runId', op: 'eq', value: runId },
          ],
        },
        ...items.map(
          ([item, n]): TxOp => ({
            type: 'update',
            label: `stock:${item}`,
            key: K.stock(run.pointId, item),
            inc: { available: n, reserved: -n, version: 1 },
            conds: [{ attr: 'reserved', op: 'gte', value: n }],
          }),
        ),
        ...items.flatMap(([item, n], i): TxOp[] => {
          const need = needs[i];
          if (!need) return [];
          const committed = need.committed - n;
          const { remaining, overBy } = recomputeNeed(need.requested, need.delivered, committed);
          return [
            {
              type: 'update',
              label: `need:${item}`,
              key: K.need(run.destShelter, item),
              set: { committed, remaining, overBy, updatedAt: now, urgency: needUrgency(ctx, { nsCode: need.nsCode, remaining, requested: need.requested }) },
              inc: { version: 1 },
              conds: [{ attr: 'version', op: 'eq', value: need.version }],
            },
          ];
        }),
        ...items.map(([item, n]) =>
          ledgerOp(now, {
            eventId: `${runId}.${cause}.${item}`,
            item,
            from: `reserved:${runId}`,
            to: `point:${run.pointId}`,
            qty: n,
            actor: actorId,
            cause,
            runId,
            bundleId: run.bundleId,
            pointId: run.pointId,
            fromShelter: run.destShelter,
            ...(run.test ? { test: true } : {}),
          }),
        ),
      ];
      try {
        await this.store.transact(ops);
      } catch (e) {
        if (!(e instanceof TxCancelled)) throw e;
        if (e.onlyConflicts() || e.failedOp('need:') || e.failedOp('run') || e.failedOp('bundle')) {
          await sleep(backoffMs(attempt));
          continue;
        }
        return fail('STATE_CONFLICT', MSG.stateConflict());
      }
      if (cause === 'lease-expired') this.metrics.count('LeaseReleased');
      else {
        try {
          await this.leases.complete(run, 'released');
        } catch (err) {
          console.error('[release] could not end lease execution', runId, err);
        }
      }
      const fresh = (await this.store.get<Run>(K.run(runId), true)) ?? run;
      return { ok: true, status: 200, run: fresh, message: MSG.released() };
    }
    return fail('BUSY', MSG.busy());
  }

  /** "I'm still coming": extends the heartbeat window without changing the run's version. */
  async heartbeat(actor: Actor, runId: string): Promise<Result<{ run: Run }>> {
    const run = await this.store.get<Run>(K.run(runId), true);
    if (!run) return fail('NOT_FOUND', MSG.notFound('Run'));
    if (run.volunteerId !== actor.userId) return fail('FORBIDDEN', MSG.forbidden());
    if (run.status !== 'CLAIMED') return run.status === 'RELEASED' ? this.releasedFail(run) : { ok: true, status: 200, run };
    const now = this.iso();
    try {
      await this.store.update({ key: K.run(runId), set: { lastHeartbeatAt: now }, conds: [{ attr: 'status', op: 'eq', value: 'CLAIMED' }] });
    } catch (e) {
      if (e instanceof TxCancelled) return this.heartbeat(actor, runId);
      throw e;
    }
    await this.leases.heartbeat({ ...run, lastHeartbeatAt: now });
    return { ok: true, status: 200, run: { ...run, lastHeartbeatAt: now } };
  }

  /* ------------------------------------------------------------- needs */

  /**
   * Spec N1/N3: a desk posts what it still needs tonight (including units on the way).
   * Lowering it below what is committed makes the shelter over-committed by Δ; the Stream then
   * drives the re-planner.
   */
  async updateNeeds(actor: Actor, nsCode: string, items: Record<string, unknown>, text?: string): Promise<Result<{ needs: Need[]; overBy: number }>> {
    if (!hasRole(actor, 'desk')) return fail('FORBIDDEN', MSG.forbidden());
    if (actor.nsCode && actor.nsCode !== nsCode) return fail('FORBIDDEN', { en: 'You can only edit your own shelter.', hi: 'आप सिर्फ़ अपने शेल्टर की ज़रूरत बदल सकते हैं।' });
    const wanted: [Item, number][] = [];
    for (const [item, v] of Object.entries(items ?? {})) {
      if (!isItem(item)) return fail('INVALID', MSG.invalid(`unknown item ${item}`));
      if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 5000) return fail('INVALID', MSG.invalid(`${item} must be a whole number 0-5000`));
      wanted.push([item, v as number]);
    }
    if (wanted.length === 0) return fail('INVALID', MSG.invalid('no items'));
    const shelter = await this.store.get<Shelter>(K.shelter(nsCode));
    if (!shelter) return fail('NOT_FOUND', MSG.notFound('Shelter'));

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const ctx = await this.ctx();
      const now = this.iso();
      const ops: TxOp[] = [];
      const out: Need[] = [];
      for (const [item, stillNeeded] of wanted) {
        const need = await this.store.get<Need>(K.need(nsCode, item), true);
        if (!need) {
          if (stillNeeded === 0) continue;
          const fresh: Need = {
            ...K.need(nsCode, item),
            GSI1PK: GSI.needs(!!shelter.test),
            GSI1SK: `${nsCode}#${item}`,
            entity: 'need',
            nsCode,
            item,
            requested: stillNeeded,
            remaining: stillNeeded,
            committed: 0,
            delivered: 0,
            overBy: 0,
            version: 1,
            updatedAt: now,
            updatedBy: actor.userId,
            urgency: needUrgency(ctx, { nsCode, remaining: stillNeeded, requested: stillNeeded }),
            origin: 'desk',
            ...(text ? { text: text.slice(0, 500) } : {}),
            ...(shelter.test ? { test: true } : {}),
          };
          ops.push({ type: 'put', label: `need:${item}`, item: fresh, conds: [{ attr: 'PK', op: 'not_exists' }] });
          out.push(fresh);
          continue;
        }
        const requested = need.delivered + stillNeeded;
        const { remaining, overBy } = recomputeNeed(requested, need.delivered, need.committed);
        const urgency = needUrgency(ctx, { nsCode, remaining, requested });
        ops.push({
          type: 'update',
          label: `need:${item}`,
          key: K.need(nsCode, item),
          set: { requested, remaining, overBy, urgency, updatedAt: now, updatedBy: actor.userId, origin: 'desk', ...(text ? { text: text.slice(0, 500) } : {}) },
          inc: { version: 1 },
          conds: [{ attr: 'version', op: 'eq', value: need.version }],
        });
        out.push({ ...need, requested, remaining, overBy, urgency, updatedAt: now, version: need.version + 1 });
      }
      try {
        await this.store.transact(ops);
      } catch (e) {
        if (!(e instanceof TxCancelled)) throw e;
        await sleep(backoffMs(attempt));
        continue;
      }
      const overBy = out.reduce((s, n) => s + n.overBy, 0);
      return { ok: true, status: 200, needs: out, overBy, message: MSG.needsSaved(overBy) };
    }
    return fail('BUSY', MSG.busy());
  }

  /* ----------------------------------------------------------- re-route */

  /** Spec R2: one transaction moves the commitment from the old shelter to the new one. */
  async acceptReroute(actor: Actor, runId: string, offerId: string): Promise<Result<{ run: Run }>> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const run = await this.store.get<Run>(K.run(runId), true);
      if (!run) return fail('NOT_FOUND', MSG.notFound('Run'));
      if (run.volunteerId !== actor.userId) return fail('FORBIDDEN', MSG.forbidden());
      if (!run.offer || run.offerId !== offerId || (run.status !== 'CLAIMED' && run.status !== 'PICKED_UP')) {
        return fail('OFFER_STALE', MSG.offerStale(), { run });
      }
      const offer = run.offer;
      const oldNs = run.destShelter;
      const newNs = offer.toShelter;
      const items = entries(run.items);
      const oldNeeds = await Promise.all(items.map(([item]) => this.store.get<Need>(K.need(oldNs, item), true)));
      const ctx = await this.ctx();
      const now = this.iso();
      const state = run.status === 'CLAIMED' ? 'reserved' : 'transit';

      const ops: TxOp[] = [
        {
          type: 'update',
          label: 'run',
          key: K.run(runId),
          set: { destShelter: newNs, updatedAt: now, GSI1PK: GSI.dest(newNs), GSI1SK: `${run.status}#${runId}`, GSI2SK: now },
          inc: { version: 1 },
          remove: ['offer', 'offerId'],
          conds: [
            { attr: 'version', op: 'eq', value: run.version },
            { attr: 'offerId', op: 'eq', value: offerId },
          ],
        },
        {
          type: 'update',
          label: 'bundle',
          key: K.bundle(run.bundleId),
          set: { destShelter: newNs, updatedAt: now },
          conds: [{ attr: 'runId', op: 'eq', value: runId }],
        },
        ...items.flatMap(([item, n], i): TxOp[] => {
          const need = oldNeeds[i];
          if (!need) return [];
          const committed = need.committed - n;
          const { remaining, overBy } = recomputeNeed(need.requested, need.delivered, committed);
          return [
            {
              type: 'update',
              label: `oldNeed:${item}`,
              key: K.need(oldNs, item),
              set: { committed, remaining, overBy, updatedAt: now, urgency: needUrgency(ctx, { nsCode: oldNs, remaining, requested: need.requested }) },
              inc: { version: 1 },
              conds: [{ attr: 'version', op: 'eq', value: need.version }],
            },
          ];
        }),
        ...items.map(
          ([item, n]): TxOp => ({
            type: 'update',
            label: `newNeed:${item}`,
            key: K.need(newNs, item),
            set: { updatedAt: now },
            inc: { remaining: -n, committed: n, version: 1 },
            conds: [{ attr: 'remaining', op: 'gte', value: n }],
          }),
        ),
        ...items.map(([item, n]) =>
          ledgerOp(now, {
            eventId: `${runId}.reroute.${offerId}.${item}`,
            item,
            from: `${state}:${runId}`,
            to: `${state}:${runId}`,
            qty: n,
            actor: actor.userId,
            cause: 'reroute',
            runId,
            bundleId: run.bundleId,
            fromShelter: oldNs,
            toShelter: newNs,
            ...(run.test ? { test: true } : {}),
          }),
        ),
      ];
      try {
        await this.store.transact(ops);
      } catch (e) {
        if (!(e instanceof TxCancelled)) throw e;
        if (e.failedOp('newNeed:')) {
          // The alternative filled up meanwhile: clear the offer and suggest the next best.
          const origin = run.status === 'CLAIMED' ? ctx.points.get(run.pointId) ?? null : ctx.shelters.get(oldNs) ?? null;
          const suggestion = rankDestinations(ctx, run.items, origin, oldNs).find((d) => d.nsCode !== newNs) ?? null;
          await this.store
            .update({ key: K.run(runId), remove: ['offer', 'offerId'], conds: [{ attr: 'offerId', op: 'eq', value: offerId }] })
            .catch(() => {});
          return fail('NEED_FILLED', MSG.needFilled(suggestion?.name ?? null), { suggestion });
        }
        if (e.failedOp('run') && attempt > 0) {
          const latest = await this.store.get<Run>(K.run(runId), true);
          if (!latest?.offer || latest.offerId !== offerId) return fail('OFFER_STALE', MSG.offerStale(), { run: latest });
        }
        await sleep(backoffMs(attempt));
        continue;
      }
      const fresh = (await this.store.get<Run>(K.run(runId), true)) ?? run;
      return { ok: true, status: 200, run: fresh, message: MSG.rerouted(offer.toName) };
    }
    return fail('BUSY', MSG.busy());
  }

  async declineReroute(actor: Actor, runId: string, offerId: string): Promise<Result<{ run: Run }>> {
    const run = await this.store.get<Run>(K.run(runId), true);
    if (!run) return fail('NOT_FOUND', MSG.notFound('Run'));
    if (run.volunteerId !== actor.userId) return fail('FORBIDDEN', MSG.forbidden());
    if (run.offerId !== offerId) return fail('OFFER_STALE', MSG.offerStale(), { run });
    try {
      await this.store.update({ key: K.run(runId), set: { declinedOfferAt: this.iso() }, remove: ['offer', 'offerId'], conds: [{ attr: 'offerId', op: 'eq', value: offerId }] });
    } catch (e) {
      if (e instanceof TxCancelled) return fail('OFFER_STALE', MSG.offerStale());
      throw e;
    }
    const fresh = (await this.store.get<Run>(K.run(runId), true)) ?? run;
    return { ok: true, status: 200, run: fresh };
  }

  /* ---------------------------------------------------------- donation */

  /** Intake at a collection point: stock, bundles and a donor→point ledger event in one transaction. */
  async donate(
    actor: Actor,
    input: { pointId: string; item: string; qty: number; bundleSize: number; idempotencyKey: string; bundlePrefix?: string },
  ): Promise<Result<{ bundles: Bundle[] }>> {
    if (!hasRole(actor, 'coordinator')) return fail('FORBIDDEN', MSG.forbidden());
    const { pointId, item, qty, bundleSize, idempotencyKey: key } = input;
    if (!isItem(item)) return fail('INVALID', MSG.invalid('unknown item'));
    if (!Number.isInteger(qty) || qty < 1 || !Number.isInteger(bundleSize) || bundleSize < 1) return fail('INVALID', MSG.invalid('qty and bundleSize must be positive whole numbers'));
    const count = Math.ceil(qty / bundleSize);
    if (count > 90) return fail('INVALID', MSG.invalid('at most 90 bundles per intake'));
    if (!isValidKey(key)) return fail('INVALID', MSG.invalid('idempotencyKey'));
    const point = await this.store.get<CollectionPoint>(K.point(pointId));
    if (!point) return fail('NOT_FOUND', MSG.notFound('Collection point'));
    const params = JSON.stringify({ op: 'donate', pointId, item, qty, bundleSize, user: actor.userId });
    const prior = await this.store.get<IdempotencyRecord>(K.idem(key), true);
    if (prior) {
      if (prior.params !== params) return fail('IDEMPOTENCY_MISMATCH', MSG.idempotencyMismatch());
      return { ok: true, status: 200, bundles: [], message: MSG.alreadyDone() };
    }

    const ctx = await this.ctx();
    const now = this.iso();
    const test = !!point.test;
    const bundles: Bundle[] = [];
    for (let i = 0; i < count; i++) {
      const n = i === count - 1 ? qty - bundleSize * (count - 1) : bundleSize;
      const bundleId = `${input.bundlePrefix ?? 'B'}${newId().slice(0, 6).toUpperCase()}${i}`;
      const items: ItemQty = { [item]: n };
      const { urgency, bestShelter } = bundleUrgency(ctx, { items, pointId });
      bundles.push({
        ...K.bundle(bundleId),
        GSI1PK: GSI.board(point.zone),
        GSI1SK: GSI.boardSk(urgency, bundleId),
        GSI2PK: `PT#${pointId}`,
        GSI2SK: `AVAILABLE#${bundleId}`,
        entity: 'bundle',
        bundleId,
        pointId,
        zone: point.zone,
        items,
        status: 'AVAILABLE',
        version: 1,
        urgency,
        bestShelter,
        updatedAt: now,
        ...(test ? { test: true } : {}),
      });
    }
    const ops: TxOp[] = [
      {
        type: 'update',
        label: `stock:${item}`,
        key: K.stock(pointId, item),
        set: { entity: 'stock', pointId, item, ...(test ? { test: true } : {}) },
        inc: { onHand: qty, available: qty, donated: qty, reserved: 0, version: 1 },
      },
      ...bundles.map((b): TxOp => ({ type: 'put', label: `bundle:${b.bundleId}`, item: b, conds: [{ attr: 'PK', op: 'not_exists' }] })),
      ledgerOp(now, {
        eventId: `${key}.donation.${item}`,
        item,
        from: 'donor:intake',
        to: `point:${pointId}`,
        qty,
        actor: actor.userId,
        cause: 'donation',
        idempotencyKey: key,
        pointId,
        ...(test ? { test: true } : {}),
      }),
      {
        type: 'put',
        label: 'idem',
        item: { ...K.idem(key), entity: 'idem', params, resultRef: pointId, createdAt: now, ttl: Math.floor(this.now().getTime() / 1000) + IDEM_TTL_S },
        conds: [{ attr: 'PK', op: 'not_exists' }],
      },
    ];
    try {
      await this.store.transact(ops, key);
    } catch (e) {
      if (e instanceof IdempotentParameterMismatch) return fail('IDEMPOTENCY_MISMATCH', MSG.idempotencyMismatch());
      if (e instanceof TxCancelled && e.failedOp('idem')) return { ok: true, status: 200, bundles: [], message: MSG.alreadyDone() };
      throw e;
    }
    return { ok: true, status: 200, bundles, message: MSG.donationRecorded(qty, count) };
  }
}

export type { PointStock };
