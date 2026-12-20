/**
 * npm run smoke [-- --stage prod]
 *
 * Checks the deployed site end to end from the outside, the way a visitor meets it:
 * the page and its security headers, a real 404, config.json, the public impact route, the locked
 * routes, and a Cognito sign-in for every demo account the page offers (each must land in the
 * right group and be accepted by the API). Exits non-zero on the first kind of failure.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const stage = process.argv.includes('--stage') ? process.argv[process.argv.indexOf('--stage') + 1] : 'prod';
const outputsFile = join(root, 'cdk-outputs.json');
if (!existsSync(outputsFile)) throw new Error('cdk-outputs.json not found: deploy first.');
const o = (JSON.parse(readFileSync(outputsFile, 'utf8')) as Record<string, Record<string, string>>)[`KambalKhata-${stage}`]!;

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

async function main() {
  const web = o.WebUrl!.replace(/\/$/, '');

  const home = await fetch(`${web}/`);
  check('home page answers 200', home.status === 200, String(home.status));
  for (const h of ['strict-transport-security', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'content-security-policy']) {
    check(`header ${h}`, !!home.headers.get(h));
  }
  check('CSP forbids framing', /frame-ancestors 'none'/.test(home.headers.get('content-security-policy') ?? ''));

  const missing = await fetch(`${web}/no-such-page/`);
  check('an unknown path is a real 404', missing.status === 404, String(missing.status));

  const cfgRes = await fetch(`${web}/config.json`);
  const cfg = (await cfgRes.json()) as { mode: string; apiUrl: string; demoUsers?: { userId: string; role: string; password: string }[]; cognito: { region: string; clientId: string } };
  check('config.json is aws mode', cfg.mode === 'aws');
  check('config.json is never cached', /no-store/.test(cfgRes.headers.get('cache-control') ?? ''), cfgRes.headers.get('cache-control') ?? 'none');
  check('config.json offers demo accounts', (cfg.demoUsers?.length ?? 0) >= 8, String(cfg.demoUsers?.length ?? 0));

  const impact = await fetch(`${cfg.apiUrl}/public/impact`);
  const ib = (await impact.json()) as { impact?: { units: { asked: number } } };
  check('public impact needs no sign-in', impact.status === 200 && (ib.impact?.units.asked ?? 0) > 0, `asked ${ib.impact?.units.asked}`);
  check('public impact names nobody', !/vol-|Ritu|Aman|Priya|authorization/i.test(JSON.stringify(ib)));

  for (const path of ['/board', '/ledger', '/invariant', '/proof']) {
    const r = await fetch(`${cfg.apiUrl}${path}`);
    check(`${path} is locked without a token`, r.status === 401, String(r.status));
  }

  const want: Record<string, string> = { volunteer: 'volunteer', desk: 'desk', coordinator: 'coordinator' };
  for (const u of cfg.demoUsers ?? []) {
    const auth = await fetch(`https://cognito-idp.${cfg.cognito.region}.amazonaws.com/`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
      body: JSON.stringify({ AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.cognito.clientId, AuthParameters: { USERNAME: u.userId, PASSWORD: u.password } }),
    });
    const body = (await auth.json()) as { AuthenticationResult?: { IdToken: string } };
    const token = body.AuthenticationResult?.IdToken;
    if (!token) {
      check(`sign in ${u.userId}`, false, `HTTP ${auth.status}`);
      continue;
    }
    const me = await fetch(`${cfg.apiUrl}/me`, { headers: { authorization: `Bearer ${token}` } });
    const actor = ((await me.json()) as { actor?: { roles: string[] } }).actor;
    check(`sign in ${u.userId} as ${u.role}`, me.status === 200 && !!actor?.roles.includes(want[u.role]!), actor?.roles.join(',') ?? String(me.status));
  }

  console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(`smoke stopped: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
