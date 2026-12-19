import type { Item } from './items';
import type { CustodyState, InvariantItemReport, InvariantReport } from './types';

type Rec = Record<string, any>;
const STATES: CustodyState[] = ['AT_POINT', 'RESERVED', 'IN_TRANSIT', 'DELIVERED'];

/** Custody location prefix → state. `donor:` is outside custody (intake source). */
export function stateOfLocation(loc: string): CustodyState | 'DONOR' | null {
  const kind = loc.split(':')[0];
  switch (kind) {
    case 'donor':
      return 'DONOR';
    case 'point':
      return 'AT_POINT';
    case 'reserved':
      return 'RESERVED';
    case 'transit':
      return 'IN_TRANSIT';
    case 'shelter':
      return 'DELIVERED';
    default:
      return null;
  }
}

const zeroStates = (): Record<CustodyState, number> => ({ AT_POINT: 0, RESERVED: 0, IN_TRANSIT: 0, DELIVERED: 0 });

/**
 * Spec L3 / R4: recompute every item's custody totals two ways, from the materialised counters
 * and by replaying the append-only ledger, and report the absolute difference as drift.
 * See specs/design.md §5 for the formula. Also counts double claims (more than one live run
 * per bundle), which must be 0.
 */
export function computeInvariant(items: Rec[], now: Date = new Date()): InvariantReport {
  const per = new Map<Item, InvariantItemReport>();
  const get = (item: Item) => {
    let r = per.get(item);
    if (!r) {
      r = { donated: 0, materialised: zeroStates(), ledger: { ...zeroStates(), donated: 0 }, reservedByRuns: 0, drift: 0 };
      per.set(item, r);
    }
    return r;
  };
  const liveRunsPerBundle = new Map<string, number>();
  let ledgerEvents = 0;

  for (const it of items) {
    switch (it.entity) {
      case 'stock': {
        const r = get(it.item);
        r.materialised.AT_POINT += it.available ?? 0;
        r.materialised.RESERVED += it.reserved ?? 0;
        r.donated += it.donated ?? 0;
        break;
      }
      case 'need': {
        get(it.item).materialised.DELIVERED += it.delivered ?? 0;
        break;
      }
      case 'run': {
        for (const [item, n] of Object.entries(it.items ?? {}) as [Item, number][]) {
          if (it.status === 'PICKED_UP') get(item).materialised.IN_TRANSIT += n;
          if (it.status === 'CLAIMED') get(item).reservedByRuns += n;
        }
        if (it.status !== 'RELEASED') liveRunsPerBundle.set(it.bundleId, (liveRunsPerBundle.get(it.bundleId) ?? 0) + 1);
        break;
      }
      case 'ledger': {
        ledgerEvents++;
        const r = get(it.item);
        const from = stateOfLocation(it.from);
        const to = stateOfLocation(it.to);
        if (from === 'DONOR') r.ledger.donated += it.qty;
        else if (from) r.ledger[from] -= it.qty;
        if (to && to !== 'DONOR') r.ledger[to] += it.qty;
        break;
      }
    }
  }

  const totals = { ...zeroStates(), donated: 0 };
  let drift = 0;
  for (const r of per.values()) {
    const sum = STATES.reduce((s, st) => s + r.materialised[st], 0);
    let d = Math.abs(r.donated - sum) + Math.abs(r.donated - r.ledger.donated);
    for (const st of STATES) d += Math.abs(r.ledger[st] - r.materialised[st]);
    d += Math.abs(r.reservedByRuns - r.materialised.RESERVED);
    r.drift = d;
    drift += d;
    totals.donated += r.donated;
    for (const st of STATES) totals[st] += r.materialised[st];
  }
  const doubleClaims = [...liveRunsPerBundle.values()].filter((n) => n > 1).length;
  return {
    drift,
    doubleClaims,
    perItem: Object.fromEntries(per),
    totals,
    ledgerEvents,
    checkedAt: now.toISOString(),
  };
}
