import { K, MemoryStore } from '@kk/core';
import { describe, expect, it } from 'vitest';
import { keepOnReset, seedDemo } from '../src/shared/ingest';

describe('what a demo reset keeps', () => {
  it('keeps real shelters, ingest status, proof results, demo sign-ins and connections', () => {
    for (const key of [K.shelter('011'), K.sys('ingest'), K.sys('proof-E1'), K.sys('demo-users'), K.conn('abc')]) expect(keepOnReset(key), key.PK).toBe(true);
  });

  it('drops everything tonight created, and a proof test\'s own shelter', () => {
    expect(keepOnReset({ ...K.shelter('T1A2B3C0'), test: true })).toBe(false);
    for (const key of [K.run('R1'), K.bundle('B1'), K.need('011', 'blanket'), K.stock('P1', 'blanket'), K.idem('k1234567')]) expect(keepOnReset(key), key.PK).toBe(false);
  });

  it('wipes a night that went wrong and seeds it again, with the real shelter still there', async () => {
    const store = new MemoryStore();
    await store.put({ ...K.shelter('011'), GSI1PK: 'SHELTERS', GSI1SK: '011', entity: 'shelter', nsCode: '011', name: 'Fatehpuri', capacity: 450, lastNightOcc: 320, operational: true, lat: 28.65, lon: 77.22, zone: 'central', tMinTonight: 7, coldestHour: null });
    await store.put({ ...K.shelter('T9'), entity: 'shelter', test: true });
    await store.put({ ...K.run('Rjunk'), entity: 'run', status: 'CLAIMED' });
    const out = await seedDemo(store, { reset: true });
    expect(out.deleted).toBeGreaterThanOrEqual(2);
    expect(await store.get(K.run('Rjunk'))).toBeUndefined();
    expect(await store.get(K.shelter('T9'))).toBeUndefined();
    expect(await store.get(K.shelter('011'))).toBeDefined();
  });
});
