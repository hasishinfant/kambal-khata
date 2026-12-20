import { describe, expect, it } from 'vitest';
import { type ChangeRecord, K, MemoryStore, Replanner } from '../src';
import { makeWorld } from './helpers';

/** A MemoryStore that says it is DynamoDB, so the replanner treats a full read as expensive. */
class CountingRemoteStore extends MemoryStore {
  override readonly kind = 'dynamodb' as never;
  scans = 0;
  override async scanAll<T = Record<string, any>>(): Promise<T[]> {
    this.scans++;
    return super.scanAll<T>();
  }
}

const needChange = (n: number): ChangeRecord =>
  ({ eventName: 'MODIFY', keys: { PK: 'SHELTER#011', SK: 'NEED#blanket' }, newImage: { entity: 'need', nsCode: '011', item: 'blanket', requested: 40, remaining: 40 - n, committed: n, delivered: 0, overBy: 0, version: n + 2 }, oldImage: { entity: 'need', nsCode: '011', item: 'blanket', requested: 40, remaining: 40, committed: 0, delivered: 0, overBy: 0, version: 1 } }) as unknown as ChangeRecord;

describe('the full-table ledger check on a busy night', () => {
  it('runs at most once every 30 seconds on a real table, however many batches arrive', async () => {
    const { service, shelters } = await makeWorld();
    const store = new CountingRemoteStore();
    for (const s of shelters.values()) await store.put(s);
    let clock = Date.parse('2026-12-20T20:00:00Z');
    const replanner = new Replanner(store, service, undefined, undefined, () => new Date(clock));

    for (let i = 0; i < 6; i++) await replanner.handle([needChange(i)]);
    expect(store.scans).toBe(1); // the first batch only

    clock += 31_000;
    await replanner.handle([needChange(7)]);
    expect(store.scans).toBe(2);
  });

  it('still checks after every batch in memory, where a read is free', async () => {
    const { store, replanner } = await makeWorld();
    const before = (await store.get(K.sys('invariant'))) as { checkedAt?: string } | undefined;
    await replanner.handle([needChange(1)]);
    const after = (await store.get(K.sys('invariant'))) as { checkedAt?: string } | undefined;
    expect(after?.checkedAt).toBeDefined();
    expect(after?.checkedAt).not.toBe(before?.checkedAt);
  });

  it('keeps the periodic check as the backstop: calling it directly always runs', async () => {
    const { service, shelters } = await makeWorld();
    const store = new CountingRemoteStore();
    for (const s of shelters.values()) await store.put(s);
    const replanner = new Replanner(store, service);
    await replanner.checkInvariant();
    await replanner.checkInvariant();
    expect(store.scans).toBe(2);
  });
});
