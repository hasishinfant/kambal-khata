import { unmarshall } from '@aws-sdk/util-dynamodb';
import { IdempotentParameterMismatch, TxCancelled } from '@kk/core';
import { describe, expect, it } from 'vitest';
import { DynamoStore } from '../src/aws/dynamo-store';

/** A fake client that records requests and plays back a canned error. */
function fakeClient(error?: unknown) {
  const sent: any[] = [];
  return {
    sent,
    client: {
      send: async (cmd: any) => {
        sent.push(cmd.input);
        if (error) throw error;
        return {};
      },
    } as any,
  };
}

describe('DynamoStore compiles TxOps to TransactWriteItems (C1, C2)', () => {
  const store = new DynamoStore('KambalKhata', fakeClient().client);

  it('turns inc into if_not_exists + delta and conditions into expressions', () => {
    const [u] = store.compile([
      {
        type: 'update',
        label: 'need:blanket',
        key: { PK: 'SHELTER#011', SK: 'NEED#blanket' },
        set: { updatedAt: 't' },
        inc: { remaining: -10, committed: 10 },
        remove: ['GSI1PK'],
        conds: [{ attr: 'remaining', op: 'gte', value: 10 }],
      },
    ]);
    const up = u!.Update!;
    const names = up.ExpressionAttributeNames!;
    const values = unmarshall(up.ExpressionAttributeValues!);
    const expr = up.UpdateExpression!.replace(/#n\d+/g, (n) => names[n]!).replace(/:v\d+/g, (v) => JSON.stringify(values[v]));
    expect(expr).toBe('SET updatedAt = "t", remaining = if_not_exists(remaining, 0) + -10, committed = if_not_exists(committed, 0) + 10 REMOVE GSI1PK');
    const cond = up.ConditionExpression!.replace(/#n\d+/g, (n) => names[n]!).replace(/:v\d+/g, (v) => JSON.stringify(values[v]));
    expect(cond).toBe('remaining >= 10');
  });

  it('puts with attribute_not_exists and IN lists', () => {
    const [p, c] = store.compile([
      { type: 'put', label: 'run', item: { PK: 'RUN#R1', SK: 'META', x: undefined, y: null }, conds: [{ attr: 'PK', op: 'not_exists' }] },
      { type: 'check', label: 'run', key: { PK: 'RUN#R2', SK: 'META' }, conds: [{ attr: 'status', op: 'in', values: ['CLAIMED', 'PICKED_UP'] }] },
    ]);
    expect(p!.Put!.ConditionExpression).toBe('attribute_not_exists(#n0)');
    expect(unmarshall(p!.Put!.Item!)).toEqual({ PK: 'RUN#R1', SK: 'META', y: null });
    expect(c!.ConditionCheck!.ConditionExpression).toBe('#n0 IN (:v0, :v1)');
  });

  it('maps CancellationReasons by op index', async () => {
    const err = Object.assign(new Error('cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }, { Code: 'TransactionConflict' }],
    });
    const { client, sent } = fakeClient(err);
    const s = new DynamoStore('T', client);
    const ops = ['bundle', 'need:blanket', 'run'].map((label) => ({ type: 'check' as const, label, key: { PK: label, SK: 'META' }, conds: [{ attr: 'PK', op: 'exists' as const }] }));
    const e = await s.transact(ops, 'key-12345678').catch((x) => x);
    expect(e).toBeInstanceOf(TxCancelled);
    expect(e.failed()).toEqual(['need:blanket']);
    expect(e.failedOp('need:')).toBe(true);
    expect(e.onlyConflicts()).toBe(false);
    expect(sent[0].ClientRequestToken).toBe('key-12345678');
  });

  it('maps IdempotentParameterMismatchException (C3)', async () => {
    const { client } = fakeClient(Object.assign(new Error('x'), { name: 'IdempotentParameterMismatchException' }));
    const s = new DynamoStore('T', client);
    await expect(s.transact([{ type: 'check', label: 'a', key: { PK: 'a', SK: 'b' }, conds: [{ attr: 'PK', op: 'exists' }] }], 'k-12345678')).rejects.toBeInstanceOf(IdempotentParameterMismatch);
  });
});

describe('proof-test records expire (they used to pile up in the live table)', () => {
  const store = new DynamoStore('KambalKhata', fakeClient().client);
  const ttlOf = (item: Record<string, any> | undefined) => (item?.ttl as { N?: string } | undefined)?.N;

  it('puts a ttl 24 hours ahead on a record marked test, and none on a real one', () => {
    const [t, r] = store.compile([
      { type: 'put', label: 'a', item: { PK: 'RUN#t', SK: 'META', test: true } },
      { type: 'put', label: 'b', item: { PK: 'RUN#r', SK: 'META' } },
    ]);
    const ttl = Number(ttlOf(t!.Put!.Item));
    const expected = Math.floor(Date.now() / 1000) + 24 * 3600;
    expect(Math.abs(ttl - expected)).toBeLessThan(5);
    expect(ttlOf(r!.Put!.Item)).toBeUndefined();
  });

  it('keeps a ttl the caller already set', () => {
    const [t] = store.compile([{ type: 'put', label: 'a', item: { PK: 'IDEMP#x', SK: 'META', test: true, ttl: 123 } }]);
    expect(ttlOf(t!.Put!.Item)).toBe('123');
  });

  it('gives an update that creates a test record (a stock row) the same expiry', () => {
    const [u] = store.compile([{ type: 'update', label: 'stock', key: { PK: 'POINT#TP1', SK: 'STOCK#blanket' }, set: { test: true }, inc: { onHand: 5 } }]);
    const names = u!.Update!.ExpressionAttributeNames!;
    expect(Object.values(names)).toContain('ttl');
  });

  it('leaves an update to a real record alone', () => {
    const [u] = store.compile([{ type: 'update', label: 'stock', key: { PK: 'POINT#P1', SK: 'STOCK#blanket' }, set: { updatedAt: 't' }, inc: { onHand: 5 } }]);
    expect(Object.values(u!.Update!.ExpressionAttributeNames!)).not.toContain('ttl');
  });
});
