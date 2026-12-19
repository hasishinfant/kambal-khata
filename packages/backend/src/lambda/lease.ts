import { SFNClient } from '@aws-sdk/client-sfn';
import { K, type Run, TxCancelled } from '@kk/core';
import { sendTaskSuccess } from '../aws/adapters';
import { awsDeps } from '../aws/deps';

const sfn = new SFNClient({});

type LeaseEvent =
  | { action: 'register'; runId: string; token: string }
  | { action: 'expire'; runId: string; volunteerId: string; error?: unknown };

/**
 * Step Functions tasks for the lease (specs/design.md §3).
 * register: store the task token on the run while it is CLAIMED; otherwise finish at once.
 * expire:   the lease or heartbeat timed out; release the claim (a no-op if already picked up).
 */
export async function handler(event: LeaseEvent) {
  const d = awsDeps();
  if (event.action === 'register') {
    try {
      await d.store.update({
        key: K.run(event.runId),
        set: { leaseToken: event.token },
        conds: [{ attr: 'status', op: 'eq', value: 'CLAIMED' }],
      });
      return { registered: true };
    } catch (e) {
      if (!(e instanceof TxCancelled)) throw e;
      // Already picked up or released before the token arrived: end the wait now.
      await sendTaskSuccess(sfn, event.token, { outcome: 'already-finished' });
      return { registered: false };
    }
  }

  if (event.action === 'expire') {
    const run = await d.store.get<Run>(K.run(event.runId), true);
    if (!run) return { released: false, reason: 'not-found' };
    const svc = run.test ? d.testService : d.service;
    const r = await svc.release('system', event.runId, 'lease-expired', { volunteerId: event.volunteerId });
    return r.ok ? { released: !('already' in r && r.already) } : { released: false, reason: r.code };
  }

  throw new Error(`unknown action ${(event as { action?: string }).action}`);
}
