import type { Item } from './items';

export type ItemQty = Partial<Record<Item, number>>;
export type Role = 'volunteer' | 'desk' | 'coordinator';
export type Zone = 'central' | 'north' | 'south' | 'east' | 'west' | 'test';
export const ZONES: Zone[] = ['central', 'north', 'south', 'east', 'west'];

export interface Actor {
  userId: string;
  name: string;
  roles: Role[];
  /** Desk users may be bound to one shelter (Cognito custom:nsCode). */
  nsCode?: string;
}

/** Spec L1: a unit is always in exactly one of these states. */
export type CustodyState = 'AT_POINT' | 'RESERVED' | 'IN_TRANSIT' | 'DELIVERED';
export type BundleStatus = 'AVAILABLE' | 'CLAIMED' | 'PICKED_UP' | 'DELIVERED';
export type RunStatus = 'CLAIMED' | 'PICKED_UP' | 'DELIVERED' | 'RELEASED';
export type LedgerCause = 'donation' | 'claim' | 'pickup' | 'deliver' | 'release' | 'lease-expired' | 'reroute';

export interface Keyed {
  PK: string;
  SK: string;
  GSI1PK?: string;
  GSI1SK?: string;
  GSI2PK?: string;
  GSI2SK?: string;
  ttl?: number;
}

/** One night of DUSIB occupancy. */
export interface NightRecord {
  date: string; // YYYY-MM-DD
  day: number | null;
  night: number | null;
}

/** Parsed DUSIB row. Contact names and phone numbers are never part of it (spec I1, UI9). */
export interface ShelterRecord {
  nsCode: string;
  name: string;
  type: string;
  cluster: string | null;
  capacity: number;
  nights: NightRecord[];
}

export interface Shelter extends Keyed {
  entity: 'shelter';
  nsCode: string;
  name: string;
  type: string;
  cluster: string | null;
  capacity: number;
  nightOcc: (number | null)[];
  nightDates: string[];
  lastNightOcc: number | null;
  lastNightDate: string | null;
  operational: boolean;
  lat: number;
  lon: number;
  geoPrecision: 'locality' | 'city';
  geoLabel: string;
  zone: Zone;
  source: string;
  sourceUrl: string;
  sourceUpdatedAt: string | null;
  fetchedAt: string;
  tMinTonight: number | null;
  coldestHour: string | null;
  forecastFetchedAt: string | null;
  test?: boolean;
}

export interface Need extends Keyed {
  entity: 'need';
  nsCode: string;
  item: Item;
  requested: number;
  remaining: number;
  committed: number;
  delivered: number;
  overBy: number;
  version: number;
  updatedAt: string;
  updatedBy: string;
  urgency: number;
  origin: 'seeded' | 'desk';
  text?: string;
  test?: boolean;
}

export interface CollectionPoint extends Keyed {
  entity: 'point';
  pointId: string;
  name: string;
  nameHi: string;
  lat: number;
  lon: number;
  zone: Zone;
  demo: boolean;
  test?: boolean;
}

export interface PointStock extends Keyed {
  entity: 'stock';
  pointId: string;
  item: Item;
  onHand: number;
  reserved: number;
  available: number;
  donated: number;
  version: number;
  test?: boolean;
}

export interface Bundle extends Keyed {
  entity: 'bundle';
  bundleId: string;
  pointId: string;
  zone: Zone;
  items: ItemQty;
  status: BundleStatus;
  version: number;
  urgency: number;
  bestShelter?: string | null;
  claimedBy?: string | null;
  destShelter?: string | null;
  runId?: string | null;
  updatedAt: string;
  test?: boolean;
}

export interface RerouteOffer {
  offerId: string;
  fromShelter: string;
  toShelter: string;
  toName: string;
  score: number;
  tMinTonight: number | null;
  coldestHour: string | null;
  distanceKm: number;
  offeredAt: string;
  needUpdatedAt: string;
}

export interface Run extends Keyed {
  entity: 'run';
  runId: string;
  volunteerId: string;
  volunteerName: string;
  bundleId: string;
  pointId: string;
  destShelter: string;
  items: ItemQty;
  status: RunStatus;
  version: number;
  claimedAt: string;
  pickedUpAt?: string | null;
  deliveredAt?: string | null;
  releasedAt?: string | null;
  releaseCause?: LedgerCause | null;
  leaseSeconds: number;
  heartbeatSeconds: number;
  leaseExpiresAt: string;
  leaseToken?: string | null;
  lastHeartbeatAt?: string | null;
  offer?: RerouteOffer | null;
  offerId?: string | null;
  idempotencyKey: string;
  updatedAt: string;
  test?: boolean;
}

/** Spec L4: append-only ledger event. `from`/`to` are custody locations such as `point:P1`. */
export interface LedgerEvent extends Keyed {
  entity: 'ledger';
  eventId: string;
  item: Item;
  ts: string;
  from: string;
  to: string;
  qty: number;
  actor: string;
  cause: LedgerCause;
  idempotencyKey?: string | null;
  runId?: string | null;
  bundleId?: string | null;
  pointId?: string | null;
  fromShelter?: string | null;
  toShelter?: string | null;
  test?: boolean;
}

export interface IdempotencyRecord extends Keyed {
  entity: 'idem';
  params: string;
  resultRef: string;
  createdAt: string;
}

export interface Connection extends Keyed {
  entity: 'conn';
  connectionId: string;
  userId: string;
  role: Role;
  connectedAt: string;
}

export interface InvariantItemReport {
  donated: number;
  materialised: Record<CustodyState, number>;
  ledger: Record<CustodyState, number> & { donated: number };
  reservedByRuns: number;
  drift: number;
}

export interface InvariantReport {
  drift: number;
  doubleClaims: number;
  perItem: Partial<Record<Item, InvariantItemReport>>;
  totals: Record<CustodyState, number> & { donated: number };
  ledgerEvents: number;
  checkedAt: string;
  snapshotSkew?: number;
}

/** Change record shape shared by DynamoDB Streams (unmarshalled) and the in-memory change feed. */
export interface ChangeRecord {
  eventName: 'INSERT' | 'MODIFY' | 'REMOVE';
  keys: { PK: string; SK: string };
  newImage?: Record<string, any>;
  oldImage?: Record<string, any>;
}

export interface Bilingual {
  en: string;
  hi: string;
}
