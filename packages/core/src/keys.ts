import type { Item } from './items';
import type { Zone } from './types';

/** Single-table keys (report §7.3, specs/design.md §1). */
export const K = {
  shelter: (ns: string) => ({ PK: `SHELTER#${ns}`, SK: 'META' }),
  need: (ns: string, item: Item) => ({ PK: `SHELTER#${ns}`, SK: `NEED#${item}` }),
  point: (pointId: string) => ({ PK: `POINT#${pointId}`, SK: 'META' }),
  stock: (pointId: string, item: Item) => ({ PK: `POINT#${pointId}`, SK: `STOCK#${item}` }),
  bundle: (bundleId: string) => ({ PK: `BUNDLE#${bundleId}`, SK: 'META' }),
  run: (runId: string) => ({ PK: `RUN#${runId}`, SK: 'META' }),
  ledger: (item: Item, ts: string, eventId: string) => ({ PK: `LEDGER#${item}`, SK: `EVT#${ts}#${eventId}` }),
  idem: (key: string) => ({ PK: `IDEMP#${key}`, SK: 'META' }),
  conn: (connectionId: string) => ({ PK: `CONN#${connectionId}`, SK: 'META' }),
  sys: (name: string) => ({ PK: `SYS#${name}`, SK: 'META' }),
};

export const GSI = {
  shelters: (test = false) => (test ? 'SHELTERS_TEST' : 'SHELTERS'),
  needs: (test = false) => (test ? 'NEEDS_TEST' : 'NEEDS'),
  points: (test = false) => (test ? 'POINTS_TEST' : 'POINTS'),
  board: (zone: Zone) => `BOARD#${zone}#AVAILABLE`,
  boardSk: (urgency: number, bundleId: string) => `${padUrgency(urgency)}#${bundleId}`,
  dest: (ns: string) => `DEST#${ns}`,
  vol: (userId: string) => `VOL#${userId}`,
  conns: (role: string) => `CONNS#${role}`,
  user: (userId: string) => `USER#${userId}`,
};

/** Urgency 0..1 → zero-padded 0000..1000 so GSI1 sorts lexically by urgency. */
export function padUrgency(urgency: number): string {
  const v = Math.max(0, Math.min(1000, Math.round(urgency * 1000)));
  return String(v).padStart(4, '0');
}
