import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type Actor,
  DEMO_USERS,
  type DusibSnapshot,
  KhataQueries,
  KhataService,
  MemoryStore,
  PROD_LEASE,
  Replanner,
  type Role,
  TEST_LEASE,
} from '@kk/core';
import { WebSocketServer } from 'ws';
import { bearer, makeDevToken, parseDevToken } from '../shared/auth';
import { type ForecastSnapshot, ingestDusib, ingestForecast, resortBoard, seedDemo, sheltersFromSnapshot, upsertShelters } from '../shared/ingest';
import { markQueued, runAndRecord } from '../shared/proof-runner';
import { type ApiDeps, route } from '../shared/router';
import { LocalHub, LocalLeases, MemoryMetrics } from './runtime';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');

export interface LocalOptions {
  port?: number;
  /** Interface to listen on; default 127.0.0.1. */
  host?: string;
  dataDir?: string;
  /** Skip the live DUSIB / Open-Meteo refresh (tests, no network). */
  offline?: boolean;
  /** Serve the static web export from this folder, if it exists. */
  webDir?: string;
  /** Lease for volunteer claims; the default is production (45 min / 30 min). */
  lease?: { leaseSeconds: number; heartbeatSeconds: number };
  quiet?: boolean;
}

const DEMO_ACTORS: Record<string, Actor> = Object.fromEntries(
  DEMO_USERS.map((u) => [u.userId, { userId: u.userId, name: u.name, roles: [u.role as Role], ...('nsCode' in u && u.nsCode ? { nsCode: u.nsCode } : {}) }]),
);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

export async function createLocalServer(opts: LocalOptions = {}) {
  const log = opts.quiet ? () => {} : (...a: unknown[]) => console.log('[kk]', ...a);
  const dataDir = opts.dataDir ?? process.env.KK_DATA_DIR ?? join(repoRoot, 'data');
  const webDir = opts.webDir ?? join(repoRoot, 'packages/web/out');
  const lease = opts.lease ?? PROD_LEASE;

  const store = new MemoryStore();
  const metrics = new MemoryMetrics();
  const hub = new LocalHub();
  // The lease manager needs the services and the services need the lease manager.
  let services: { main: KhataService; test: KhataService } | null = null;
  const leases = new LocalLeases(async (run) => {
    const svc = run.test ? services!.test : services!.main;
    await svc.release('system', run.runId, 'lease-expired', { volunteerId: run.volunteerId });
  });
  const service = new KhataService(store, leases, metrics, lease);
  const testService = new KhataService(store, leases, metrics, { ...TEST_LEASE, test: true });
  const longTestService = new KhataService(store, leases, metrics, { ...PROD_LEASE, test: true });
  services = { main: service, test: testService };
  const queries = new KhataQueries(store);
  const replanner = new Replanner(store, service, hub, metrics);
  store.subscribe((records) => replanner.handle(records));

  /* ---------------------------------------------------------- data + seed */

  async function loadSnapshots() {
    const dusib = JSON.parse(await readFile(join(dataDir, 'dusib-snapshot.json'), 'utf8')) as DusibSnapshot;
    const fPath = join(dataDir, 'forecast-snapshot.json');
    const forecast = existsSync(fPath) ? (JSON.parse(await readFile(fPath, 'utf8')) as ForecastSnapshot) : null;
    return { dusib, forecast };
  }

  async function boot() {
    const { dusib, forecast } = await loadSnapshots();
    await upsertShelters(store, sheltersFromSnapshot(dusib, forecast));
    await store.put({
      PK: 'SYS#ingest',
      SK: 'META',
      entity: 'sys',
      dusib: { ok: true, at: dusib.fetchedAt, shelters: dusib.shelters.length, usedSnapshot: true },
      forecast: forecast ? { ok: true, at: forecast.fetchedAt, locations: Object.keys(forecast.byCoord).length, usedSnapshot: true } : undefined,
    });
    const seed = await seedDemo(store, { reset: true });
    await replanner.checkInvariant();
    log(`seeded ${seed.items} demo items on ${dusib.shelters.length} real DUSIB shelters (snapshot ${dusib.sourceUpdatedAt ?? dusib.fetchedAt})`);
  }

  async function refreshLive() {
    const d = await ingestDusib(store, { fallback: undefined });
    const f = await ingestForecast(store);
    await resortBoard(store, replanner);
    log(`live refresh: DUSIB ${d?.ok ? `ok (${d.shelters} shelters)` : `kept last good snapshot (${d?.error})`}, forecast ${f?.ok ? `ok (${f.locations} locations)` : `kept last values (${f?.error})`}`);
    return { dusib: d, forecast: f };
  }

  await boot();
  if (!opts.offline && process.env.KK_OFFLINE !== '1') {
    // Forecasts change hourly; the bundled forecast is usually from an earlier night.
    void ingestForecast(store)
      .then((f) => resortBoard(store, replanner).then(() => log(`forecast refresh: ${f?.ok ? `${f.locations} locations` : `failed (${f?.error}); using snapshot`}`)))
      .catch((e) => log('forecast refresh failed', e));
  }

  /* --------------------------------------------------------------- deps */

  const deps: ApiDeps = {
    store,
    service,
    queries,
    stage: 'local',
    mode: 'local',
    startProof: async (test, actor, o) => {
      const queued = await markQueued(store, test, actor.userId);
      if (!queued) return null; // someone else just started it
      void runAndRecord({ store, service: testService, longService: longTestService }, test, hub, o);
      return queued;
    },
    resetDemo: async () => {
      leases.stopAll();
      store.clear();
      await boot();
      await hub.broadcast({ type: 'changed', reset: true });
      return {};
    },
  };

  /* --------------------------------------------------------------- http */

  async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 64 * 1024) throw new Error('body too large');
      chunks.push(c as Buffer);
    }
    if (!chunks.length) return undefined;
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  function send(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function serveStatic(path: string, res: ServerResponse): Promise<boolean> {
    if (!existsSync(webDir)) return false;
    const clean = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, '');
    if (clean.includes('..')) return false;
    const candidates = [join(webDir, clean), join(webDir, clean, 'index.html'), join(webDir, `${clean}.html`)];
    for (const file of candidates) {
      try {
        const s = await stat(file);
        if (!s.isFile()) continue;
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(await readFile(file));
        return true;
      } catch {
        /* next */
      }
    }
    return false;
  }

  const server: Server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    // Local mode only: any origin, so a phone on the same Wi-Fi can use the dev server.
    if (origin) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'origin');
      res.setHeader('access-control-allow-headers', 'authorization, content-type, idempotency-key');
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, OPTIONS');
    }
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const actor = parseDevToken(bearer(req.headers.authorization));

    try {
      if (!path.startsWith('/api/')) {
        if (req.method === 'GET' && (await serveStatic(path, res))) return;
        if (path === '/' || path === '') return send(res, 200, { ok: true, hint: 'API at /api. Run `npm run dev` for the web app on http://localhost:3000.' });
        return send(res, 404, { ok: false, code: 'NOT_FOUND' });
      }

      /* local-only helpers */
      if (path === '/api/dev/users' && req.method === 'GET') {
        return send(res, 200, { ok: true, users: DEMO_USERS.map((u) => ({ ...u, token: makeDevToken(DEMO_ACTORS[u.userId]!) })) });
      }
      if (path === '/api/dev/metrics' && req.method === 'GET') {
        return send(res, 200, { ok: true, metrics: { counts: metrics.counts, latest: metrics.latest }, leasesActive: leases.active(), sockets: hub.count(), transactions: store.transactions });
      }
      if (path === '/api/admin/ingest' && req.method === 'POST') {
        if (!actor?.roles.includes('coordinator')) return send(res, 403, { ok: false, code: 'FORBIDDEN' });
        return send(res, 200, { ok: true, ...(await refreshLive()) });
      }

      const query = Object.fromEntries(url.searchParams.entries());
      const body = req.method === 'GET' ? undefined : await readBody(req);
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
      const out = await route({ method: req.method ?? 'GET', path, query, headers, body, actor }, deps);
      return send(res, out.status, out.body);
    } catch (e) {
      console.error('[http]', e);
      return send(res, 400, { ok: false, code: 'INVALID', message: { en: 'Bad request', hi: 'गलत अनुरोध' } });
    }
  });

  /* ---------------------------------------------------------- websocket */

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') return socket.destroy();
    const actor = parseDevToken(url.searchParams.get('token'));
    if (!actor) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      hub.add(ws, actor);
      ws.on('message', (raw) => {
        try {
          const m = JSON.parse(String(raw));
          if (m?.type === 'ping') ws.send(JSON.stringify({ type: 'pong', at: new Date().toISOString() }));
        } catch {
          /* ignore */
        }
      });
      ws.send(JSON.stringify({ type: 'hello', userId: actor.userId, roles: actor.roles, invariant: replanner.lastInvariant?.drift ?? null }));
    });
  });

  // KK_API_PORT, not PORT: PORT belongs to the web dev server when both run together.
  const port = opts.port ?? Number(process.env.KK_API_PORT ?? 4000);
  // Localhost only: dev tokens are unsigned. KK_API_HOST=0.0.0.0 opens it to a phone on the same Wi-Fi.
  const host = opts.host ?? process.env.KK_API_HOST ?? '127.0.0.1';
  await new Promise<void>((r) => server.listen(port, host, r));
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    store,
    hub,
    leases,
    replanner,
    refreshLive,
    async close() {
      leases.stopAll();
      for (const c of wss.clients) c.terminate();
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
