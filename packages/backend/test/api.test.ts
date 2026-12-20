import { newKey } from '@kk/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { actorFromClaims, makeDevToken } from '../src/shared/auth';
import { createLocalServer } from '../src/local/server';

let srv: Awaited<ReturnType<typeof createLocalServer>>;
const tok = {
  ritu: makeDevToken({ userId: 'vol-ritu', name: 'Ritu', roles: ['volunteer'] }),
  aman: makeDevToken({ userId: 'vol-aman', name: 'Aman', roles: ['volunteer'] }),
  sunita: makeDevToken({ userId: 'desk-sunita', name: 'Sunita ji', roles: ['desk'], nsCode: '011' }),
  neha: makeDevToken({ userId: 'coord-neha', name: 'Neha', roles: ['coordinator'] }),
};

async function api(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${srv.url}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

function socket(token: string) {
  const ws = new WebSocket(`${srv.url.replace('http', 'ws')}/ws?token=${encodeURIComponent(token)}`);
  const messages: any[] = [];
  ws.on('message', (m) => messages.push(JSON.parse(String(m))));
  const opened = new Promise<void>((r) => ws.on('open', () => r()));
  const waitFor = async (pred: (m: any) => boolean, ms = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const hit = messages.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no matching WS message in ${ms} ms; got ${messages.map((m) => m.type).join(',')}`);
  };
  return { ws, messages, opened, waitFor };
}

beforeAll(async () => {
  srv = await createLocalServer({ port: 0, offline: true, quiet: true });
});
afterAll(async () => {
  await srv?.close();
});

describe('local API (same router as the Lambdas)', () => {
  it('serves health and the board with source and age on every number (UI6)', async () => {
    expect((await api('GET', '/health')).body).toMatchObject({ ok: true, store: 'memory' });
    expect((await api('GET', '/board')).status).toBe(401);
    const { body } = await api('GET', '/board', tok.ritu);
    expect(body.shelters.length).toBeGreaterThan(5);
    expect(body.bundles.length).toBeGreaterThan(5);
    expect(body.sources.dusib.fetchedAt).toBeTruthy();
    expect(body.sources.dusib.shelters).toBe(383);
    const f = body.shelters.find((s: any) => s.nsCode === '011');
    expect(f).toMatchObject({ capacity: 450, lastNightOcc: 320 });
  });

  it('enforces roles (A1)', async () => {
    expect((await api('PUT', '/shelters/011/needs', tok.ritu, { items: { blanket: 1 } })).status).toBe(403);
    expect((await api('GET', '/ledger', tok.ritu)).status).toBe(403);
    expect((await api('PUT', '/shelters/007/needs', tok.sunita, { items: { blanket: 1 } })).body.code).toBe('FORBIDDEN');
  });

  it('E1 over HTTP: 50 concurrent taps on one bundle → one winner, 49 "Kisi aur ne le liya"', async () => {
    const board = (await api('GET', '/board', tok.ritu)).body;
    const b = board.bundles.find((x: any) => x.items.blanket && x.destinations.length);
    const ns = b.destinations[0].nsCode;
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        api('POST', `/bundles/${b.bundleId}/claim`, makeDevToken({ userId: `vol-${i}`, name: `V${i}`, roles: ['volunteer'] }), { nsCode: ns, idempotencyKey: newKey() }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const lost = results.filter((r) => r.status === 409);
    expect(lost).toHaveLength(49);
    expect(lost.every((r) => r.body.code === 'BUNDLE_TAKEN' && /Kisi aur ne le liya/.test(r.body.message.en))).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect((await api('GET', '/invariant', tok.neha)).body.invariant).toMatchObject({ drift: 0, doubleClaims: 0 });
  });

  it('pushes a re-route offer over the WebSocket when the desk cuts a need, and accepting it moves the run', async () => {
    const ws = socket(tok.ritu);
    await ws.opened;
    await ws.waitFor((m) => m.type === 'hello');
    const board = (await api('GET', '/board', tok.ritu)).body;
    const b = board.bundles.find((x: any) => x.items.blanket && x.destinations.some((d: any) => d.nsCode === '011'));
    const claim = await api('POST', `/bundles/${b.bundleId}/claim`, tok.ritu, { nsCode: '011', idempotencyKey: newKey() });
    expect(claim.status).toBe(200);
    expect(claim.body.message.en).toMatch(/Aapko mil gaya/);

    const parse = await api('POST', '/needs/parse', tok.sunita, { text: 'ab sirf 0 kambal chahiye' });
    expect(parse.body.parse.items).toEqual({ blanket: 0 });
    const t0 = Date.now();
    const upd = await api('PUT', '/shelters/011/needs', tok.sunita, { items: parse.body.parse.items, text: 'ab sirf 0 kambal chahiye' });
    expect(upd.status).toBe(200);
    const offer = await ws.waitFor((m) => m.type === 'reroute-offer' && m.runId === claim.body.run.runId);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(offer.offer.toShelter).not.toBe('011');

    const acc = await api('POST', `/runs/${claim.body.run.runId}/reroute/accept`, tok.ritu, { offerId: offer.offer.offerId });
    expect(acc.status).toBe(200);
    expect(acc.body.run.destShelter).toBe(offer.offer.toShelter);
    // Delivering against the old destination is refused (D1); against the new one it works.
    await api('POST', `/runs/${claim.body.run.runId}/pickup`, tok.ritu);
    expect((await api('POST', `/runs/${claim.body.run.runId}/deliver`, tok.ritu, { expectedShelter: '011' })).status).toBe(409);
    expect((await api('POST', `/runs/${claim.body.run.runId}/deliver`, tok.ritu, { expectedShelter: offer.offer.toShelter })).status).toBe(200);
    ws.ws.close();
    await new Promise((r) => setTimeout(r, 100));
    expect((await api('GET', '/invariant', tok.neha)).body.invariant.drift).toBe(0);
  });

  it('records a donation at a point and shows it in the ledger (L4)', async () => {
    const r = await api('POST', '/points/P2/donations', tok.neha, { item: 'sweater', qty: 15, bundleSize: 5, idempotencyKey: newKey() });
    expect(r.status).toBe(200);
    expect(r.body.bundles).toHaveLength(3);
    const ledger = (await api('GET', '/ledger?item=sweater', tok.neha)).body.events;
    expect(ledger[0]).toMatchObject({ from: 'donor:intake', to: 'point:P2', qty: 15, cause: 'donation' });
  });

  it('runs a proof test in the background and reports the measured result', async () => {
    const start = await api('POST', '/proof/E4', tok.neha);
    expect(start.body.proof.status).toBe('queued');
    let proof: any;
    for (let i = 0; i < 100; i++) {
      proof = (await api('GET', '/proof/E4', tok.neha)).body.proof;
      if (proof.status === 'done') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(proof.result).toMatchObject({ pass: true, backend: 'memory' });
  });

  it('compares FCFS and urgency on the same seeded night (E7)', async () => {
    const r = await api('POST', '/replay/policy', tok.neha);
    expect(r.body.comparison.label).toMatch(/SIMULATION/);
  });
});

describe('Cognito claims → actor', () => {
  it('reads groups as an array or as API Gateway\'s bracketed string', () => {
    expect(actorFromClaims({ sub: 'x', 'cognito:username': 'desk-sunita', 'cognito:groups': '[desk]', 'custom:nsCode': '011', name: 'Sunita ji' })).toEqual({
      userId: 'desk-sunita',
      name: 'Sunita ji',
      roles: ['desk'],
      nsCode: '011',
    });
    expect(actorFromClaims({ sub: 'x', 'cognito:groups': ['volunteer', 'admins'] })!.roles).toEqual(['volunteer']);
    expect(actorFromClaims(undefined)).toBeNull();
  });
});

describe('public impact (no sign-in)', () => {
  it('answers without a token with aggregate numbers only', async () => {
    const r = await api('GET', '/public/impact');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.impact.units.asked).toBeGreaterThan(0);
    const u = r.body.impact.units; // a desk can cut a need below what is already on the way, so these need not add up to asked
    expect(u.open).toBeLessThanOrEqual(u.asked);
    expect(u.asked - u.open).toBeLessThanOrEqual(u.delivered + u.onTheWay);
    expect(JSON.stringify(r.body)).not.toMatch(/Ritu|Aman|vol-|runId|authorization/i);
  });

  it('reflects a claim straight away', async () => {
    const before = (await api('GET', '/public/impact')).body.impact.units.onTheWay as number;
    const board = (await api('GET', '/board', tok.ritu)).body;
    const b = board.bundles[0];
    const c = await api('POST', `/bundles/${b.bundleId}/claim`, tok.ritu, { nsCode: b.destinations[0].nsCode, idempotencyKey: newKey() });
    expect(c.status).toBe(200);
    const after = (await api('GET', '/public/impact')).body.impact.units.onTheWay as number;
    expect(after).toBeGreaterThan(before);
  });

  it('keeps every other read behind sign-in', async () => {
    for (const path of ['/board', '/ledger', '/invariant', '/proof', '/runs/active', '/points']) {
      expect((await api('GET', path)).status, path).toBe(401);
    }
  });

  it('tells a volunteer why each destination ranks where it does', async () => {
    const board = (await api('GET', '/board', tok.ritu)).body;
    const d = board.bundles[0].destinations[0];
    expect(d).toMatchObject({ needLeft: expect.any(Number), needAsked: expect.any(Number), capacity: expect.any(Number) });
    expect(d.needAsked).toBeGreaterThanOrEqual(d.needLeft);
  });
});

describe('demo reset and local-only exposure', () => {
  it('lets a coordinator reset the demo night through the shared router, and nobody else', async () => {
    expect((await api('POST', '/admin/reset', tok.ritu, {})).status).toBe(403);
    expect((await api('POST', '/admin/reset', tok.sunita, {})).status).toBe(403);
    expect((await api('POST', '/admin/reset')).status).toBe(401);
    const b = (await api('GET', '/board', tok.ritu)).body.bundles[0];
    await api('POST', `/bundles/${b.bundleId}/claim`, tok.ritu, { nsCode: b.destinations[0].nsCode, idempotencyKey: newKey() });
    expect((await api('GET', '/public/impact')).body.impact.units.onTheWay).toBeGreaterThan(0);
    const r = await api('POST', '/admin/reset', tok.neha, {});
    expect(r.status).toBe(200);
    expect(r.body.reset).toBe(true);
    expect((await api('GET', '/public/impact')).body.impact.units.onTheWay).toBe(0);
    expect((await api('GET', '/invariant', tok.neha)).body.invariant.drift).toBe(0);
  });

  it('listens on 127.0.0.1 only unless asked, so tokens that anyone can forge stay off the Wi-Fi', async () => {
    expect(srv.url).toContain('127.0.0.1');
    const local = await createLocalServer({ port: 0, offline: true, quiet: true });
    try {
      const addr = (local as any).url as string;
      expect(addr).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    } finally {
      await local.close();
    }
  });
});
