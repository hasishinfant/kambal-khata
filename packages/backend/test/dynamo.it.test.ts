import { KhataService, noopLeases, PROD_LEASE, proofIdempotency, proofRace, proofSaturation, proofStorm, TEST_LEASE } from '@kk/core';
import { describe, expect, it } from 'vitest';
import { DynamoStore } from '../src/aws/dynamo-store';

/**
 * Integration tests against a real DynamoDB table (the stack's `KambalKhata-it` table).
 *   KK_IT_TABLE=KambalKhata-it npm run test:it
 * Runs the evaluation tests on DynamoDB transactions, without the lease state machine.
 */
const table = process.env.KK_IT_TABLE;

describe.skipIf(!table)('DynamoDB transactions (KK_IT_TABLE)', () => {
  const store = new DynamoStore(table!);
  const kit = {
    store,
    service: new KhataService(store, noopLeases, undefined, { ...TEST_LEASE, test: true }),
    longService: new KhataService(store, noopLeases, undefined, { ...PROD_LEASE, test: true }),
  };

  it('E1: 50 and 200 concurrent claims on one bundle', async () => {
    for (const n of [50, 200]) {
      const r = await proofRace(kit, n);
      console.log(JSON.stringify(r.metrics));
      expect(r.metrics).toMatchObject({ successes: 1, conflicts: n - 1, doubleClaims: 0 });
    }
  });

  it('E2: need saturation', async () => {
    const r = await proofSaturation(kit);
    console.log(JSON.stringify(r.metrics));
    expect(r.metrics).toMatchObject({ successes: 10, committed: 10, remaining: 0 });
  });

  it('E4: idempotency', async () => {
    const r = await proofIdempotency(kit);
    console.log(JSON.stringify(r.metrics));
    expect(r.pass).toBe(true);
  });

  it('E3: storm with drift checked after every batch', async () => {
    // From a laptop far from the region each of the 500 operations is several round trips;
    // the same storm takes ~8 s from a Lambda in-region but ~200 s from India to eu-north-1.
    const r = await proofStorm(kit, 500, 25, 380_000);
    console.log(JSON.stringify(r.metrics));
    expect(r.metrics.operations).toBe(500);
    expect(r.metrics.maxDriftAfterBatch).toBe(0);
  }, 420_000);
});
