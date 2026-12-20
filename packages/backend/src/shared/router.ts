import {
  type Actor,
  buildDemoSeed,
  comparePolicies,
  GSI,
  ITEM_LABELS,
  ITEMS,
  type KhataQueries,
  type KhataService,
  MSG,
  type ParseResult,
  parseNeedsText,
  PROOF_TESTS,
  type ProofTest,
  type Role,
  type Shelter,
  STATUS_OF,
  type Store,
} from '@kk/core';
import type { IngestStatus } from './ingest';
import { isProofTest, type ProofStatus, readAllProofs, readProof } from './proof-runner';

export type HandlerGroup = 'commands' | 'needs' | 'queries' | 'proof';

export interface ApiRequest {
  method: string;
  path: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
  body: unknown;
  actor: Actor | null;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

export interface ApiDeps {
  store: Store;
  service: KhataService;
  queries: KhataQueries;
  stage: string;
  mode: 'local' | 'aws';
  /** Optional model-backed reading of desk text (Bedrock). Proposes only; never writes. */
  proposeNeeds?: (text: string) => Promise<ParseResult | null>;
  /** Queue an evaluation test (local: in-process; AWS: async Lambda invoke). */
  startProof: (test: ProofTest, actor: Actor, opts: { n?: number }) => Promise<ProofStatus | null>;
  /** Wipe tonight's demo state and seed it again (coordinators; the live demo needs a way back). */
  resetDemo?: () => Promise<Record<string, unknown>>;
  /** Only serve the routes of one Lambda (AWS); all routes when undefined (local). */
  group?: HandlerGroup;
}

type Params = Record<string, string>;
interface Route {
  method: 'GET' | 'POST' | 'PUT';
  pattern: RegExp;
  keys: string[];
  roles: Role[] | 'any' | 'none';
  group: HandlerGroup;
  run: (req: ApiRequest & { actor: Actor }, p: Params, d: ApiDeps) => Promise<ApiResponse>;
}

const routes: Route[] = [];
function on(method: Route['method'], path: string, roles: Route['roles'], group: HandlerGroup, run: Route['run']) {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/\{(\w+)\}/g, (_, k: string) => (keys.push(k), '([^/]+)'))}/?$`);
  routes.push({ method, pattern, keys, roles, group, run });
}

const ok = (body: unknown): ApiResponse => ({ status: 200, body });
const fromResult = (r: { status: number }): ApiResponse => ({ status: r.status, body: r });
const bad = (why: string): ApiResponse => ({ status: 400, body: { ok: false, code: 'INVALID', message: MSG.invalid(why) } });
const body = (req: ApiRequest) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const idemKey = (req: ApiRequest) => str(body(req).idempotencyKey) ?? req.headers['idempotency-key'];

/* ---------------------------------------------------------------- queries */

on('GET', '/health', 'none', 'queries', async (_req, _p, d) =>
  ok({ ok: true, service: 'kambal-khata', stage: d.stage, mode: d.mode, store: d.store.kind, time: new Date().toISOString() }),
);

/** Aggregate impact for the landing page: public on purpose, no names, no ledger lines. */
on('GET', '/public/impact', 'none', 'queries', async (_req, _p, d) => ok({ ok: true, impact: await d.queries.impact() }));

on('GET', '/me', 'any', 'queries', async (req) => ok({ ok: true, actor: req.actor }));

on('GET', '/board', 'any', 'queries', async (_req, _p, d) => {
  const [board, ingest] = await Promise.all([d.queries.board(), d.queries.sys<IngestStatus>('ingest')]);
  return ok({ ok: true, ...board, ingest, items: ITEMS.map((i) => ({ item: i, ...ITEM_LABELS[i] })) });
});

on('GET', '/shelters', 'any', 'queries', async (_req, _p, d) => ok({ ok: true, shelters: await d.queries.shelterList() }));

on('GET', '/shelters/{ns}', 'any', 'queries', async (_req, p, d) => {
  const s = await d.queries.shelter(p.ns!);
  return s ? ok({ ok: true, shelter: s }) : { status: 404, body: { ok: false, code: 'NOT_FOUND', message: MSG.notFound('Shelter') } };
});

on('GET', '/points', 'any', 'queries', async (_req, _p, d) => ok({ ok: true, points: await d.queries.points() }));

on('GET', '/runs/mine', ['volunteer'], 'queries', async (req, _p, d) => ok({ ok: true, ...(await d.queries.myRuns(req.actor.userId)) }));

on('GET', '/runs/active', ['coordinator'], 'queries', async (_req, _p, d) => ok({ ok: true, runs: await d.queries.activeRuns() }));

on('GET', '/ledger', ['coordinator'], 'queries', async (req, _p, d) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100) || 100));
  return ok({ ok: true, events: await d.queries.ledger(req.query.item, limit, req.query.test === '1') });
});

on('GET', '/invariant', 'any', 'queries', async (_req, _p, d) => ok({ ok: true, invariant: await d.queries.invariant() }));

on('GET', '/latency', ['coordinator'], 'queries', async (_req, _p, d) => ok({ ok: true, latency: await d.queries.latency() }));

on('GET', '/proof', ['coordinator'], 'queries', async (_req, _p, d) => ok({ ok: true, tests: PROOF_TESTS, proofs: await readAllProofs(d.store) }));

on('GET', '/proof/{test}', ['coordinator'], 'queries', async (_req, p, d) => {
  if (!isProofTest(p.test)) return bad(`test must be one of ${PROOF_TESTS.join(', ')}`);
  return ok({ ok: true, proof: await readProof(d.store, p.test) });
});

/* --------------------------------------------------------------- commands */

on('POST', '/bundles/{id}/claim', ['volunteer'], 'commands', async (req, p, d) =>
  fromResult(await d.service.claim(req.actor, { bundleId: p.id!, nsCode: str(body(req).nsCode) ?? '', idempotencyKey: idemKey(req) ?? '' })),
);

on('POST', '/runs/{id}/pickup', ['volunteer', 'coordinator'], 'commands', async (req, p, d) => fromResult(await d.service.pickup(req.actor, p.id!)));

on('POST', '/runs/{id}/deliver', ['volunteer', 'coordinator'], 'commands', async (req, p, d) =>
  fromResult(await d.service.deliver(req.actor, p.id!, { expectedShelter: str(body(req).expectedShelter) })),
);

on('POST', '/runs/{id}/release', ['volunteer', 'coordinator'], 'commands', async (req, p, d) => fromResult(await d.service.release(req.actor, p.id!, 'release')));

on('POST', '/runs/{id}/heartbeat', ['volunteer'], 'commands', async (req, p, d) => fromResult(await d.service.heartbeat(req.actor, p.id!)));

on('POST', '/runs/{id}/reroute/accept', ['volunteer'], 'commands', async (req, p, d) => {
  const offerId = str(body(req).offerId);
  if (!offerId) return bad('offerId is required');
  return fromResult(await d.service.acceptReroute(req.actor, p.id!, offerId));
});

on('POST', '/runs/{id}/reroute/decline', ['volunteer'], 'commands', async (req, p, d) => {
  const offerId = str(body(req).offerId);
  if (!offerId) return bad('offerId is required');
  return fromResult(await d.service.declineReroute(req.actor, p.id!, offerId));
});

on('POST', '/points/{id}/donations', ['coordinator'], 'commands', async (req, p, d) => {
  const b = body(req);
  return fromResult(
    await d.service.donate(req.actor, {
      pointId: p.id!,
      item: str(b.item) ?? '',
      qty: Number(b.qty),
      bundleSize: Number(b.bundleSize),
      idempotencyKey: idemKey(req) ?? '',
    }),
  );
});

/* ------------------------------------------------------------------ needs */

on('POST', '/needs/parse', ['desk'], 'needs', async (req, _p, d) => {
  const text = str(body(req).text)?.slice(0, 500);
  if (!text) return bad('text is required');
  const parse = parseNeedsText(text);
  let proposal: ParseResult | null = null;
  if (d.proposeNeeds) {
    try {
      proposal = await d.proposeNeeds(text);
    } catch (e) {
      console.warn('[needs/parse] model unavailable, lexicon only', e); // spec F3
    }
  }
  return ok({ ok: true, parse, proposal });
});

on('PUT', '/shelters/{ns}/needs', ['desk'], 'needs', async (req, p, d) => {
  const b = body(req);
  if (!b.items || typeof b.items !== 'object') return bad('items is required');
  return fromResult(await d.service.updateNeeds(req.actor, p.ns!, b.items as Record<string, unknown>, str(b.text)?.slice(0, 500)));
});

/* ------------------------------------------------------------------ proof */

on('POST', '/proof/{test}', ['coordinator'], 'proof', async (req, p, d) => {
  if (!isProofTest(p.test)) return bad(`test must be one of ${PROOF_TESTS.join(', ')}`);
  const cur = await readProof(d.store, p.test);
  if (cur.status === 'running' || cur.status === 'queued') return ok({ ok: true, proof: cur, already: true });
  const n = Number(body(req).n);
  const opts = p.test === 'E1' && (n === 50 || n === 200) ? { n } : {};
  const started = await d.startProof(p.test, req.actor, opts);
  return started ? ok({ ok: true, proof: started }) : ok({ ok: true, proof: await readProof(d.store, p.test), already: true }); // lost a race with another click
});

on('POST', '/admin/reset', ['coordinator'], 'proof', async (_req, _p, d) => {
  if (!d.resetDemo) return { status: 404, body: { ok: false, code: 'NOT_FOUND', message: MSG.notFound('Route') } };
  return ok({ ok: true, reset: true, ...(await d.resetDemo()) });
});

on('POST', '/replay/policy', ['coordinator'], 'proof', async (_req, _p, d) => {
  const now = new Date();
  const shelters = new Map((await d.store.queryIndex<Shelter>('GSI1', GSI.shelters())).map((s) => [s.nsCode, s]));
  const comparison = comparePolicies(shelters, buildDemoSeed(shelters, now), now);
  return ok({ ok: true, comparison });
});

/* --------------------------------------------------------------- dispatch */

export async function route(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse> {
  const path = req.path.replace(/^\/api(?=\/)/, '');
  const method = req.method.toUpperCase();
  let matchedPath = false;
  for (const r of routes) {
    const m = r.pattern.exec(path);
    if (!m) continue;
    matchedPath = true;
    if (r.method !== method) continue;
    if (deps.group && r.group !== deps.group) continue;
    if (r.roles !== 'none') {
      if (!req.actor) return { status: 401, body: { ok: false, code: 'UNAUTHENTICATED', message: { en: 'Please sign in.', hi: 'कृपया साइन इन करें।' } } };
      if (r.roles !== 'any' && !r.roles.some((role) => req.actor!.roles.includes(role))) {
        return { status: STATUS_OF.FORBIDDEN, body: { ok: false, code: 'FORBIDDEN', message: MSG.forbidden() } };
      }
    }
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
    try {
      return await r.run(req as ApiRequest & { actor: Actor }, params, deps);
    } catch (e) {
      console.error(`[api] ${method} ${path} failed`, e);
      return { status: 500, body: { ok: false, code: 'INTERNAL', message: { en: 'Something went wrong on our side. Please try again.', hi: 'हमारी तरफ़ कुछ गड़बड़ हुई। फिर से कोशिश करें।' } } };
    }
  }
  return matchedPath
    ? { status: 405, body: { ok: false, code: 'INVALID', message: MSG.invalid(`${method} not allowed`) } }
    : { status: 404, body: { ok: false, code: 'NOT_FOUND', message: MSG.notFound('Route') } };
}

export const ROUTES = routes.map((r) => ({ method: r.method, pattern: r.pattern.source, roles: r.roles, group: r.group }));
