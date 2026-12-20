import { K, MemoryStore } from '@kk/core';
import { describe, expect, it } from 'vitest';
import { markQueued, readProof } from '../src/shared/proof-runner';

describe('queuing a proof test', () => {
  it('lets exactly one of two simultaneous clicks start it', async () => {
    const store = new MemoryStore();
    const results = await Promise.all([markQueued(store, 'E3', 'neha'), markQueued(store, 'E3', 'priya')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await readProof(store, 'E3')).status).toBe('queued');
  });

  it('refuses while one is queued or running, and allows a new one once it has finished', async () => {
    const store = new MemoryStore();
    expect(await markQueued(store, 'E1', 'a')).not.toBeNull();
    expect(await markQueued(store, 'E1', 'b')).toBeNull();
    await store.put({ ...K.sys('proof-E1'), entity: 'sys', test: 'E1', status: 'running' });
    expect(await markQueued(store, 'E1', 'b')).toBeNull();
    for (const status of ['done', 'error']) {
      await store.put({ ...K.sys('proof-E1'), entity: 'sys', test: 'E1', status });
      expect(await markQueued(store, 'E1', 'c')).not.toBeNull();
    }
  });

  it('does not block a different test', async () => {
    const store = new MemoryStore();
    await markQueued(store, 'E1', 'a');
    expect(await markQueued(store, 'E2', 'a')).not.toBeNull();
  });
});
