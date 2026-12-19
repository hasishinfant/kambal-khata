import { bundleUrgency, needUrgency, type PlanContext } from './context';
import { zoneOf } from './geo';
import type { Item } from './items';
import { GSI, K } from './keys';
import type { Bundle, CollectionPoint, ItemQty, Keyed, LedgerEvent, Need, PointStock, Shelter } from './types';

/**
 * Demo state for replay mode (report §6.5): collection points, donated stock and shelter needs
 * are SEEDED, not real. Shelters, occupancy and forecasts are real. Everything here is labelled
 * "demo" in the UI and the replay banner is permanent.
 */
export const REPLAY_LABEL = 'Replay: tonight on real DUSIB shelters';

interface DemoPoint {
  pointId: string;
  name: string;
  nameHi: string;
  lat: number;
  lon: number;
  stock: [Item, number, number][]; // item, units, bundle size
}

export const DEMO_POINTS: DemoPoint[] = [
  { pointId: 'P1', name: 'Chandni Chowk collection point', nameHi: 'चांदनी चौक कलेक्शन पॉइंट', lat: 28.656, lon: 77.23, stock: [['blanket', 40, 10], ['child_jacket', 10, 5]] },
  { pointId: 'P2', name: 'Daryaganj RWA hall', nameHi: 'दरियागंज आरडब्ल्यूए हॉल', lat: 28.644, lon: 77.241, stock: [['blanket', 30, 10], ['jacket', 10, 5]] },
  { pointId: 'P3', name: 'Karol Bagh community hall', nameHi: 'करोल बाग सामुदायिक भवन', lat: 28.6519, lon: 77.1909, stock: [['blanket', 30, 10], ['razai', 10, 5]] },
  { pointId: 'P4', name: 'Kashmere Gate collection point', nameHi: 'कश्मीरी गेट कलेक्शन पॉइंट', lat: 28.667, lon: 77.229, stock: [['blanket', 40, 10], ['jacket', 10, 5], ['topi', 20, 10]] },
  { pointId: 'P5', name: 'Laxmi Nagar RWA hall', nameHi: 'लक्ष्मी नगर आरडब्ल्यूए हॉल', lat: 28.6304, lon: 77.2773, stock: [['blanket', 20, 10], ['child_jacket', 10, 5]] },
  { pointId: 'P6', name: 'Lajpat Nagar community hall', nameHi: 'लाजपत नगर सामुदायिक भवन', lat: 28.5677, lon: 77.2433, stock: [['blanket', 20, 10], ['razai', 10, 5], ['socks', 20, 10]] },
];

/** Seeded needs on real shelters (NS code → items). Blankets are short on purpose (190 needed, 180 donated); other items are not. */
export const DEMO_NEEDS: [string, ItemQty][] = [
  ['011', { blanket: 40, jacket: 10 }],
  ['007', { blanket: 20, child_jacket: 5 }],
  ['001', { blanket: 10, razai: 5 }],
  ['002', { blanket: 10 }],
  ['066', { blanket: 10 }],
  ['626', { blanket: 20, jacket: 5 }],
  ['099', { blanket: 20, topi: 10 }],
  ['161', { blanket: 10, socks: 10 }],
  ['022', { blanket: 10, child_jacket: 5 }],
  ['051', { blanket: 10 }],
  ['010', { blanket: 20, razai: 5 }],
  ['095', { blanket: 10, child_jacket: 5 }],
];

export interface DemoSeed {
  points: CollectionPoint[];
  stocks: PointStock[];
  bundles: Bundle[];
  needs: Need[];
  ledger: LedgerEvent[];
}

export function buildDemoSeed(shelters: Map<string, Shelter>, now: Date): DemoSeed {
  const iso = now.toISOString();
  const points: CollectionPoint[] = DEMO_POINTS.map((p) => ({
    ...K.point(p.pointId),
    GSI1PK: GSI.points(),
    GSI1SK: p.pointId,
    entity: 'point',
    pointId: p.pointId,
    name: p.name,
    nameHi: p.nameHi,
    lat: p.lat,
    lon: p.lon,
    zone: zoneOf(p),
    demo: true,
  }));

  const needs: Need[] = [];
  for (const [ns, items] of DEMO_NEEDS) {
    if (!shelters.get(ns)?.operational) continue;
    for (const [item, qty] of Object.entries(items) as [Item, number][]) {
      needs.push({
        ...K.need(ns, item),
        GSI1PK: GSI.needs(),
        GSI1SK: `${ns}#${item}`,
        entity: 'need',
        nsCode: ns,
        item,
        requested: qty,
        remaining: qty,
        committed: 0,
        delivered: 0,
        overBy: 0,
        version: 1,
        updatedAt: iso,
        updatedBy: 'seed',
        urgency: 0,
        origin: 'seeded',
      });
    }
  }

  const ctx: PlanContext = { shelters, needs, points: new Map(points.map((p) => [p.pointId, p])), now };
  for (const n of needs) n.urgency = needUrgency(ctx, n);

  const stocks: PointStock[] = [];
  const bundles: Bundle[] = [];
  const ledger: LedgerEvent[] = [];
  let b = 1;
  for (const p of DEMO_POINTS) {
    const zone = zoneOf(p);
    for (const [item, units, size] of p.stock) {
      stocks.push({
        ...K.stock(p.pointId, item),
        entity: 'stock',
        pointId: p.pointId,
        item,
        onHand: units,
        reserved: 0,
        available: units,
        donated: units,
        version: 1,
      });
      const eventId = `seed.${p.pointId}.${item}`;
      ledger.push({
        ...K.ledger(item, iso, eventId),
        entity: 'ledger',
        eventId,
        item,
        ts: iso,
        from: 'donor:seed',
        to: `point:${p.pointId}`,
        qty: units,
        actor: 'seed',
        cause: 'donation',
        pointId: p.pointId,
      });
      for (let left = units; left > 0; left -= size) {
        const bundleId = `B${b++}`;
        const bundleItems: ItemQty = { [item]: Math.min(size, left) };
        const { urgency, bestShelter } = bundleUrgency(ctx, { items: bundleItems, pointId: p.pointId });
        bundles.push({
          ...K.bundle(bundleId),
          GSI1PK: GSI.board(zone),
          GSI1SK: GSI.boardSk(urgency, bundleId),
          GSI2PK: `PT#${p.pointId}`,
          GSI2SK: `AVAILABLE#${bundleId}`,
          entity: 'bundle',
          bundleId,
          pointId: p.pointId,
          zone,
          items: bundleItems,
          status: 'AVAILABLE',
          version: 1,
          urgency,
          bestShelter,
          updatedAt: iso,
        });
      }
    }
  }
  return { points, stocks, bundles, needs, ledger };
}

export function seedItems(seed: DemoSeed): Keyed[] {
  return [...seed.points, ...seed.stocks, ...seed.bundles, ...seed.needs, ...seed.ledger];
}

/** Demo identities. In AWS these become Cognito users (passwords generated at deploy time). */
export const DEMO_USERS = [
  { userId: 'vol-ritu', name: 'Ritu', role: 'volunteer' as const, blurb: 'DU student on a scooter' },
  { userId: 'vol-aman', name: 'Aman', role: 'volunteer' as const, blurb: 'Volunteer, second phone for the race demo' },
  { userId: 'vol-priya', name: 'Priya', role: 'volunteer' as const, blurb: 'Volunteer' },
  { userId: 'desk-sunita', name: 'Sunita ji', role: 'desk' as const, nsCode: '011', blurb: 'Caretaker, Fatehpuri (NS 011)' },
  { userId: 'desk-lahori', name: 'Lahori Gate desk', role: 'desk' as const, nsCode: '007', blurb: 'Caretaker, Lahori Gate (NS 007)' },
  { userId: 'desk-demo', name: 'Any shelter desk', role: 'desk' as const, blurb: 'Demo desk that can pick any shelter' },
  { userId: 'point-imran', name: 'Imran bhai', role: 'coordinator' as const, blurb: 'Collection-point keeper' },
  { userId: 'coord-neha', name: 'Neha (coordinator)', role: 'coordinator' as const, blurb: 'NGO lead: board, ledger, proof' },
];
