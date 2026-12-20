import { type Cond, K, type Notifier, type ProofKit, type ProofResult, type ProofTest, PROOF_TESTS, runProof, type Store, TxCancelled } from '@kk/core';

export interface ProofStatus {
  test: ProofTest;
  status: 'idle' | 'queued' | 'running' | 'done' | 'error';
  requestedBy?: string;
  queuedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  result?: ProofResult;
  error?: string;
}

export const isProofTest = (t: unknown): t is ProofTest => typeof t === 'string' && (PROOF_TESTS as readonly string[]).includes(t);

const sysName = (test: ProofTest) => `proof-${test}`;

export async function readProof(store: Store, test: ProofTest): Promise<ProofStatus> {
  return (await store.get<ProofStatus>(K.sys(sysName(test)), true)) ?? { test, status: 'idle' };
}

export async function readAllProofs(store: Store): Promise<ProofStatus[]> {
  return Promise.all(PROOF_TESTS.map((t) => readProof(store, t)));
}

/** Queues a test, but only if none is queued or running: two clicks cannot start it twice. */
export async function markQueued(store: Store, test: ProofTest, by: string): Promise<ProofStatus | null> {
  const s: ProofStatus = { test, status: 'queued', requestedBy: by, queuedAt: new Date().toISOString() };
  const item = { ...K.sys(sysName(test)), entity: 'sys', ...s };
  // First run ever: no record yet. Otherwise only a finished or idle record may be replaced.
  for (const conds of [[{ attr: 'PK', op: 'not_exists' }], [{ attr: 'status', op: 'in', values: ['idle', 'done', 'error'] }]] as Cond[][]) {
    try {
      await store.put(item, conds);
      return s;
    } catch (e) {
      if (!(e instanceof TxCancelled)) throw e;
    }
  }
  return null;
}

/** Run one evaluation test and record its result in SYS#proof-<test>. Never throws. */
export async function runAndRecord(kit: ProofKit, test: ProofTest, notifier: Notifier, opts: { n?: number } = {}): Promise<ProofStatus> {
  const prev = await readProof(kit.store, test);
  const running: ProofStatus = { ...prev, test, status: 'running', startedAt: new Date().toISOString(), result: prev.result, error: undefined };
  await kit.store.put({ ...K.sys(sysName(test)), entity: 'sys', ...running });
  await notifier.toRole('coordinator', { type: 'proof', test, status: 'running' }).catch(() => {});
  let done: ProofStatus;
  try {
    const result = await runProof(kit, test, opts);
    done = { ...running, status: 'done', finishedAt: new Date().toISOString(), result };
  } catch (e) {
    console.error(`[proof ${test}]`, e);
    done = { ...running, status: 'error', finishedAt: new Date().toISOString(), error: e instanceof Error ? e.message : String(e) };
  }
  await kit.store.put({ ...K.sys(sysName(test)), entity: 'sys', ...done });
  await notifier.toRole('coordinator', { type: 'proof', test, status: done.status, pass: done.result?.pass ?? false }).catch(() => {});
  return done;
}
