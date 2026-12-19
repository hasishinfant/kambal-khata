import {
  type Actor,
  buildDemoSeed,
  K,
  KhataQueries,
  KhataService,
  type LeaseGateway,
  MemoryStore,
  type Notifier,
  Replanner,
  type Run,
  type Shelter,
  type ServiceConfig,
  seedItems,
  GSI,
} from '../src';

/** Minimal timer lease for tests (the backend has the full local lease manager). */
export class TimerLeases implements LeaseGateway {
  timers = new Map<string, ReturnType<typeof setTimeout>>();
  release: (run: Run) => Promise<unknown> = async () => {};
  async start(run: Run) {
    const ms = Math.min(run.leaseSeconds, run.heartbeatSeconds) * 1000;
    this.timers.set(run.runId, setTimeout(() => void this.release(run), ms));
  }
  async complete(run: Run) {
    clearTimeout(this.timers.get(run.runId));
    this.timers.delete(run.runId);
  }
  async heartbeat() {}
  stopAll() {
    for (const t of this.timers.values()) clearTimeout(t);
  }
}

export class RecordingNotifier implements Notifier {
  messages: { to: string; msg: Record<string, unknown> }[] = [];
  async toUser(userId: string, msg: Record<string, unknown>) {
    this.messages.push({ to: `user:${userId}`, msg });
  }
  async toRole(role: string, msg: Record<string, unknown>) {
    this.messages.push({ to: `role:${role}`, msg });
  }
  async broadcast(msg: Record<string, unknown>) {
    this.messages.push({ to: 'all', msg });
  }
}

const SHELTERS: [string, string, number, number, number, number, number][] = [
  // ns, name, lat, lon, capacity, lastNight, tMin
  ['011', 'Fatehpuri Old Delhi Railway Station', 28.6566, 77.2219, 450, 320, 7.5],
  ['007', 'Lahori Gate', 28.6573, 77.2196, 350, 124, 6.0],
  ['001', 'Delhi Gate', 28.6406, 77.2405, 150, 67, 8.0],
  ['002', 'Katra Maula Bux', 28.67, 77.204, 310, 37, 8.2],
  ['066', 'Hall No. 4, Fatehpuri', 28.6566, 77.2219, 100, 80, 7.5],
  ['626', 'Haj Manzil', 28.642, 77.237, 230, 75, 7.9],
  ['099', 'Jama Masjid-1', 28.6507, 77.2334, 100, 90, 7.4],
  ['161', 'Mori Gate Terminal - 1', 28.6655, 77.225, 100, 60, 7.1],
  ['022', 'Phool Mandi Building', 28.6655, 77.225, 100, 50, 7.1],
  ['051', 'Turkman Gate', 28.6428, 77.2347, 80, 40, 8.0],
  ['010', 'Nizamuddin Basti', 28.59, 77.245, 150, 100, 6.5],
  ['095', 'Shakarpur', 28.6304, 77.2773, 100, 30, 8.8],
];

export function testShelters(now: Date): Map<string, Shelter> {
  const coldest = new Date(now.getTime() + 6 * 3_600_000).toISOString();
  return new Map(
    SHELTERS.map(([ns, name, lat, lon, capacity, last, tMin]) => [
      ns,
      {
        ...K.shelter(ns),
        GSI1PK: GSI.shelters(),
        GSI1SK: ns,
        entity: 'shelter',
        nsCode: ns,
        name,
        type: 'RCC building',
        cluster: null,
        capacity,
        nightOcc: [last],
        nightDates: ['2026-12-18'],
        lastNightOcc: last,
        lastNightDate: '2026-12-18',
        operational: true,
        lat,
        lon,
        geoPrecision: 'locality',
        geoLabel: name,
        zone: 'central',
        source: 'test',
        sourceUrl: '',
        sourceUpdatedAt: null,
        fetchedAt: now.toISOString(),
        tMinTonight: tMin,
        coldestHour: coldest,
        forecastFetchedAt: now.toISOString(),
      } satisfies Shelter,
    ]),
  );
}

export async function makeWorld(config: Partial<ServiceConfig> = {}) {
  const store = new MemoryStore();
  const leases = new TimerLeases();
  const notifier = new RecordingNotifier();
  const service = new KhataService(store, leases, undefined, { leaseSeconds: 2700, heartbeatSeconds: 1800, ...config });
  leases.release = (run) => service.release('system', run.runId, 'lease-expired', { volunteerId: run.volunteerId });
  const replanner = new Replanner(store, service, notifier);
  store.subscribe((records) => replanner.handle(records));
  const now = new Date();
  const shelters = testShelters(now);
  for (const s of shelters.values()) await store.put(s);
  const seed = buildDemoSeed(shelters, now);
  for (const item of seedItems(seed)) await store.put(item);
  const queries = new KhataQueries(store);
  return { store, leases, notifier, service, replanner, queries, shelters, seed };
}

export const ritu: Actor = { userId: 'vol-ritu', name: 'Ritu', roles: ['volunteer'] };
export const aman: Actor = { userId: 'vol-aman', name: 'Aman', roles: ['volunteer'] };
export const sunita: Actor = { userId: 'desk-sunita', name: 'Sunita ji', roles: ['desk'], nsCode: '011' };
export const anyDesk: Actor = { userId: 'desk-demo', name: 'Desk', roles: ['desk'] };
export const coord: Actor = { userId: 'coord', name: 'Coordinator', roles: ['coordinator'] };

export const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
