import { randomBytes } from 'node:crypto';
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DEMO_USERS, type DusibSnapshot, GSI } from '@kk/core';
import snapshot from '../../../../data/dusib-snapshot.json' with { type: 'json' };
import { awsDeps } from '../aws/deps';
import { ingestDusib, ingestForecast, resortBoard, seedDemo } from '../shared/ingest';

type IngestEvent = { action: 'dusib' | 'forecast' | 'seed' | 'invariant'; reset?: boolean; users?: boolean };

const fallback = snapshot as DusibSnapshot;

/**
 * EventBridge Scheduler targets (report §7.6): `dusib` daily at 19:30 IST, `forecast` hourly,
 * `invariant` every 5 minutes.
 * `seed` is run once by the deploy script: real shelters, tonight's forecast, the replay seed
 * and the demo Cognito users (passwords are returned to the deploy script, never stored).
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
    case 'seed': {
      const have = (await d.store.queryIndex('GSI1', GSI.shelters(), { limit: 1 })).length > 0;
      const dusib = have ? null : await ingestDusib(d.store, { fallback });
      const forecast = await ingestForecast(d.store);
      const seed = await seedDemo(d.store, { reset: !!event.reset });
      await resortBoard(d.store, d.replanner);
      const invariant = await d.replanner.checkInvariant();
      const users = event.users ? await ensureDemoUsers() : undefined;
      return { dusib, forecast, seed, drift: invariant.drift, users };
    }
    default:
      throw new Error(`unknown action ${(event as { action?: string }).action}`);
  }
}

/** Create (or reset) the demo users and put them in their Cognito group. */
async function ensureDemoUsers() {
  const poolId = process.env.USER_POOL_ID;
  if (!poolId) throw new Error('USER_POOL_ID not set');
  const cognito = new CognitoIdentityProviderClient({});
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
    const password = `${randomBytes(15).toString('base64url')}Aa1!`;
    await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: poolId, Username: u.userId, Password: password, Permanent: true }));
    await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: u.userId, GroupName: u.role }));
    out.push({ userId: u.userId, name: u.name, role: u.role, ...(nsCode ? { nsCode } : {}), password });
  }
  return out;
}
