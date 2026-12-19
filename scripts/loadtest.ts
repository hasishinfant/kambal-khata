/**
 * npm run loadtest [-- --n 200] [--target local|aws] [--api http://localhost:4000/api]
 *
 * E1 from the outside: N volunteers' phones claim the same bundle at once over HTTP.
 * Pass: exactly one 200, N-1 BUNDLE_TAKEN, drift 0. The winning claim is released afterwards,
 * so the bundle goes back on the board.
 *
 *  local  the dev server (npm run dev), using its demo tokens
 *  aws    the deployed stack, signing in the demo volunteers from demo-users.local.json
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const n = Number(opt('n') ?? 50);
const target = (opt('target') ?? 'local') as 'local' | 'aws';

async function json(url: string, init: RequestInit & { token?: string } = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.headers ?? {}) },
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

async function tokens(): Promise<{ api: string; volunteers: string[]; coordinator: string }> {
  if (target === 'local') {
    const api = opt('api') ?? 'http://localhost:4000/api';
    const r = await json(`${api}/dev/users`);
    if (r.status !== 200) throw new Error(`Is the local server running? GET /dev/users returned ${r.status}`);
    const users = r.body.users as { role: string; token: string }[];
    return { api, volunteers: users.filter((u) => u.role === 'volunteer').map((u) => u.token), coordinator: users.find((u) => u.role === 'coordinator')!.token };
  }
  const outputs = JSON.parse(readFileSync(join(root, 'cdk-outputs.json'), 'utf8')) as Record<string, Record<string, string>>;
  const o = Object.values(outputs).find((x) => x.HttpApiUrl);
  if (!o) throw new Error('No deployed stack in cdk-outputs.json');
  const file = join(root, 'demo-users.local.json');
  if (!existsSync(file)) throw new Error('demo-users.local.json not found: run npm run deploy first.');
  const users = JSON.parse(readFileSync(file, 'utf8')).users as { userId: string; role: string; password: string }[];
  const signIn = async (u: { userId: string; password: string }) => {
    const res = await fetch(`https://cognito-idp.${o.Region}.amazonaws.com/`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
      body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: o.UserPoolClientId, AuthParameters: { USERNAME: u.userId, PASSWORD: u.password } }),
    });
    const body = (await res.json()) as { AuthenticationResult?: { IdToken: string }; message?: string };
    if (!body.AuthenticationResult) throw new Error(`sign-in failed for ${u.userId}: ${body.message}`);
    return body.AuthenticationResult.IdToken;
  };
  const volunteers = await Promise.all(users.filter((u) => u.role === 'volunteer').map(signIn));
  const coordinator = await signIn(users.find((u) => u.role === 'coordinator')!);
  return { api: o.HttpApiUrl!, volunteers, coordinator };
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]! : 0;
};

async function main() {
  const { api, volunteers, coordinator } = await tokens();
  const board = await json(`${api}/board`, { token: volunteers[0] });
  const bundle = (board.body.bundles as { bundleId: string; destinations: { nsCode: string }[] }[]).find((b) => b.destinations.length > 0);
  if (!bundle) throw new Error('No bundle with a destination on the board. Reset the demo night first.');
  const ns = bundle.destinations[0]!.nsCode;
  console.log(`${n} concurrent claims on ${bundle.bundleId} (to NS ${ns}) against ${api}`);

  const started = Date.now();
  const results = await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      const t0 = performance.now();
      const r = await json(`${api}/bundles/${bundle.bundleId}/claim`, {
        method: 'POST',
        token: volunteers[i % volunteers.length],
        body: JSON.stringify({ nsCode: ns, idempotencyKey: randomUUID() }),
      });
      return { status: r.status, code: r.body.code as string | undefined, runId: r.body.run?.runId as string | undefined, ms: performance.now() - t0, i };
    }),
  );
  const wall = Date.now() - started;
  const winners = results.filter((r) => r.status === 200);
  const taken = results.filter((r) => r.code === 'BUNDLE_TAKEN');
  const other = results.filter((r) => r.status !== 200 && r.code !== 'BUNDLE_TAKEN');
  const inv = await json(`${api}/invariant`, { token: coordinator });
  const drift = inv.body.invariant?.drift;
  const doubles = inv.body.invariant?.doubleClaims;

  console.log(`
  successes        ${winners.length}
  BUNDLE_TAKEN     ${taken.length}
  other            ${other.length}${other.length ? ` (${[...new Set(other.map((o) => `${o.status} ${o.code ?? ''}`))].join(', ')})` : ''}
  latency p50/p95  ${pct(results.map((r) => r.ms), 50).toFixed(0)} / ${pct(results.map((r) => r.ms), 95).toFixed(0)} ms
  wall time        ${wall} ms
  drift            ${drift}
  double claims    ${doubles}`);

  const winner = winners[0];
  if (winner?.runId) {
    const r = await json(`${api}/runs/${winner.runId}/release`, { method: 'POST', token: coordinator, body: '{}' });
    console.log(`  released the winning claim: ${r.status === 200 ? 'yes' : `no (${r.status})`}`);
  }
  const pass = winners.length === 1 && taken.length === n - 1 && drift === 0 && doubles === 0;
  console.log(`\n${pass ? 'PASS' : 'FAIL'}: exactly one success, ${n - 1} conflicts, drift 0`);
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
