import { randomBytes } from 'node:crypto';
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DEMO_USERS, type DusibSnapshot, GSI, K, type Store } from '@kk/core';
import snapshot from '../../../../data/dusib-snapshot.json' with { type: 'json' };
import { awsDeps } from '../aws/deps';
import { ingestDusib, ingestForecast, resortBoard, seedDemo } from '../shared/ingest';

type IngestEvent = { action: 'dusib' | 'forecast' | 'seed' | 'invariant' | 'reset' | 'demo-users'; reset?: boolean; users?: boolean };

const fallback = snapshot as DusibSnapshot;

/**
 * EventBridge Scheduler targets (report §7.6): `dusib` daily at 19:30 IST, `forecast` hourly,
 * `invariant` every 5 minutes.
 * `seed` is run once by the deploy script: real shelters, tonight's forecast, the replay seed
 * and the demo Cognito users. `reset` wipes tonight's demo state (the board's reset button).
 * `demo-users` runs every 5 minutes and puts the demo accounts back as published: a visitor can
 * change, or delete, the account they signed in with through Cognito's own API.
 */
export async function handler(event: IngestEvent) {
  const d = awsDeps();
  switch (event.action) {
    case 'dusib': {
      const dusib = await ingestDusib(d.store, { fallback });
      await resortBoard(d.store, d.replanner);
      return { dusib };
    }
    case 'forecast': {
      const forecast = await ingestForecast(d.store);
      await resortBoard(d.store, d.replanner);
      return { forecast };
    }
    case 'invariant': {
      // Every 5 minutes: keeps StockDriftUnits reporting on quiet nights and runs the lease
      // sweeper even when no stream batch arrives (specs/design.md §3).
      const r = await d.replanner.checkInvariant();
      return { drift: r.drift, doubleClaims: r.doubleClaims };
    }
    case 'reset': {
      const seed = await seedDemo(d.store, { reset: true });
      await resortBoard(d.store, d.replanner);
      const invariant = await d.replanner.checkInvariant();
      return { seed, drift: invariant.drift };
    }
    case 'demo-users': {
      // Only accounts that were published; a stack without public demo sign-ins has no record.
      if (!(await d.store.get(DEMO_KEY))) return { restored: 0 };
      return { restored: (await ensureDemoUsers(d.store)).length };
    }
    case 'seed': {
      const have = (await d.store.queryIndex('GSI1', GSI.shelters(), { limit: 1 })).length > 0;
      const dusib = have ? null : await ingestDusib(d.store, { fallback });
      const forecast = await ingestForecast(d.store);
      const seed = await seedDemo(d.store, { reset: !!event.reset });
      await resortBoard(d.store, d.replanner);
      const invariant = await d.replanner.checkInvariant();
      const users = event.users ? await ensureDemoUsers(d.store) : undefined;
      return { dusib, forecast, seed, drift: invariant.drift, users };
    }
    default:
      throw new Error(`unknown action ${(event as { action?: string }).action}`);
  }
}

const DEMO_KEY = K.sys('demo-users');
type DemoRecord = { users?: { userId: string; password: string }[] };

/**
 * Create the demo users, or put them back: name, shelter code, group and password.
 * Passwords are generated once and kept in SYS#demo-users so every run restores the same ones;
 * they are demo sign-ins that the deploy script publishes on purpose.
 */
async function ensureDemoUsers(store: Store) {
  const poolId = process.env.USER_POOL_ID;
  if (!poolId) throw new Error('USER_POOL_ID not set');
  const cognito = new CognitoIdentityProviderClient({});
  const saved = new Map(((await store.get<DemoRecord>(DEMO_KEY, true))?.users ?? []).map((u) => [u.userId, u.password]));
  const out: { userId: string; name: string; role: string; nsCode?: string; password: string }[] = [];
  for (const u of DEMO_USERS) {
    const nsCode = 'nsCode' in u ? u.nsCode : undefined;
    const attrs = [{ Name: 'name', Value: u.name }, ...(nsCode ? [{ Name: 'custom:nsCode', Value: nsCode }] : [])];
    try {
      await cognito.send(new AdminCreateUserCommand({ UserPoolId: poolId, Username: u.userId, MessageAction: 'SUPPRESS', UserAttributes: attrs }));
    } catch (e: any) {
      if (e?.name !== 'UsernameExistsException') throw e;
      await cognito.send(new AdminUpdateUserAttributesCommand({ UserPoolId: poolId, Username: u.userId, UserAttributes: attrs }));
    }
    // 20 random characters plus one of each class the pool's password policy asks for.
    const password = saved.get(u.userId) ?? `${randomBytes(15).toString('base64url')}Aa1!`;
    await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: poolId, Username: u.userId, Password: password, Permanent: true }));
    await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: u.userId, GroupName: u.role }));
    out.push({ userId: u.userId, name: u.name, role: u.role, ...(nsCode ? { nsCode } : {}), password });
  }
  await store.put({ ...DEMO_KEY, entity: 'sys', users: out.map((u) => ({ userId: u.userId, password: u.password })) });
  return out;
}
