import type { ChangeRecord } from './types';
import {
  type CancelReason,
  type ChangeFeed,
  type Cond,
  IdempotentParameterMismatch,
  type Key,
  MAX_TX_OPS,
  type QueryOptions,
  type Store,
  type StoreItem,
  TxCancelled,
  type TxOp,
} from './store';

type Rec = Record<string, any>;

const TOKEN_WINDOW_MS = 10 * 60_000;
const keyOf = (k: Key) => `${k.PK}\u0000${k.SK}`;

function getPath(item: Rec | undefined, path: string): unknown {
  if (!item) return undefined;
  let cur: any = item;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

export function evalCond(item: Rec | undefined, c: Cond): boolean {
  const v = getPath(item, c.attr);
  switch (c.op) {
    case 'exists':
      return v !== undefined;
    case 'not_exists':
      return v === undefined;
    case 'in':
      return v !== undefined && c.values.includes(v as any);
    case 'eq':
      return v !== undefined && v === c.value;
    case 'gte':
      return typeof v === typeof c.value && (v as any) >= c.value;
    case 'lte':
      return typeof v === typeof c.value && (v as any) <= c.value;
    case 'gt':
      return typeof v === typeof c.value && (v as any) > c.value;
    case 'lt':
      return typeof v === typeof c.value && (v as any) < c.value;
  }
}

/**
 * In-process store with DynamoDB transaction semantics: conditions are checked for every op
 * before anything is applied, cancellations report reasons by op index, ClientRequestToken
 * replays within 10 minutes are no-ops and changed parameters raise IdempotentParameterMismatch.
 * JavaScript runs each transact() to completion without interleaving, which gives the same
 * serialisability DynamoDB gives transactions.
 */
export class MemoryStore implements Store, ChangeFeed {
  readonly kind = 'memory' as const;
  private items = new Map<string, Rec>();
  private tokens = new Map<string, { params: string; at: number }>();
  private listeners = new Set<(records: ChangeRecord[]) => void | Promise<void>>();
  private pending: ChangeRecord[] = [];
  private flushScheduled = false;
  transactions = 0;

  subscribe(listener: (records: ChangeRecord[]) => void | Promise<void>) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async get<T = Rec>(key: Key): Promise<T | undefined> {
    const v = this.items.get(keyOf(key));
    return v ? (structuredClone(v) as T) : undefined;
  }

  async query<T = Rec>(pk: string, opts: QueryOptions = {}): Promise<T[]> {
    const out = [...this.items.values()].filter(
      (i) => i.PK === pk && (!opts.skPrefix || String(i.SK).startsWith(opts.skPrefix)),
    );
    return this.order(out, 'SK', opts) as T[];
  }

  async queryIndex<T = Rec>(index: 'GSI1' | 'GSI2', pk: string, opts: QueryOptions = {}): Promise<T[]> {
    const pkAttr = `${index}PK`;
    const skAttr = `${index}SK`;
    const out = [...this.items.values()].filter(
      (i) => i[pkAttr] === pk && (!opts.skPrefix || String(i[skAttr] ?? '').startsWith(opts.skPrefix)),
    );
    return this.order(out, skAttr, opts) as T[];
  }

  async scanAll<T = Rec>(): Promise<T[]> {
    return [...this.items.values()].map((i) => structuredClone(i)) as T[];
  }

  async put(item: StoreItem, conds?: Cond[]): Promise<void> {
    await this.transact([{ type: 'put', label: 'put', item, conds }]);
  }

  async update(op: Omit<Extract<TxOp, { type: 'update' }>, 'type' | 'label'>): Promise<void> {
    await this.transact([{ type: 'update', label: 'update', ...op }]);
  }

  async delete(key: Key): Promise<void> {
    await this.transact([{ type: 'delete', label: 'delete', key }]);
  }

  async transact(ops: TxOp[], clientToken?: string): Promise<void> {
    if (ops.length === 0) return;
    if (ops.length > MAX_TX_OPS) throw new Error(`ValidationException: more than ${MAX_TX_OPS} ops`);
    const keys = ops.map((op) => keyOf(op.type === 'put' ? op.item : op.key));
    if (new Set(keys).size !== keys.length) {
      throw new Error('ValidationException: Transaction request cannot include multiple operations on one item');
    }

    const now = Date.now();
    if (clientToken) {
      const params = JSON.stringify(ops);
      const seen = this.tokens.get(clientToken);
      if (seen && now - seen.at < TOKEN_WINDOW_MS) {
        if (seen.params === params) return; // harmless retry: success, no effect
        throw new IdempotentParameterMismatch();
      }
    }

    // 1. Evaluate every condition against the current state.
    const reasons: CancelReason[] = ops.map((op, i) => {
      const cur = this.items.get(keys[i]!);
      const conds = op.conds ?? [];
      return conds.every((c) => evalCond(cur, c)) ? 'None' : 'ConditionalCheckFailed';
    });
    if (reasons.some((r) => r !== 'None')) {
      throw new TxCancelled(reasons, ops.map((o) => o.label));
    }

    // 2. Apply all ops (no awaits between check and apply: atomic).
    const records: ChangeRecord[] = [];
    ops.forEach((op, i) => {
      const k = keys[i]!;
      const old = this.items.get(k);
      let next: Rec | undefined;
      if (op.type === 'check') return;
      if (op.type === 'delete') {
        next = undefined;
      } else if (op.type === 'put') {
        next = structuredClone(op.item) as Rec;
      } else {
        next = old ? structuredClone(old) : { PK: op.key.PK, SK: op.key.SK };
        for (const [a, v] of Object.entries(op.set ?? {})) next[a] = structuredClone(v);
        for (const [a, d] of Object.entries(op.inc ?? {})) next[a] = (typeof next[a] === 'number' ? next[a] : 0) + d;
        for (const a of op.remove ?? []) delete next[a];
      }
      if (next) this.items.set(k, next);
      else this.items.delete(k);
      if (!old && !next) return;
      const [PK, SK] = k.split('\u0000') as [string, string];
      records.push({
        eventName: !old ? 'INSERT' : !next ? 'REMOVE' : 'MODIFY',
        keys: { PK, SK },
        newImage: next ? structuredClone(next) : undefined,
        oldImage: old ? structuredClone(old) : undefined,
      });
    });

    if (clientToken) this.tokens.set(clientToken, { params: JSON.stringify(ops), at: now });
    this.transactions++;
    this.emit(records);
  }

  /** Remove everything (local demo reset). */
  clear() {
    this.items.clear();
    this.tokens.clear();
  }

  size() {
    return this.items.size;
  }

  private emit(records: ChangeRecord[]) {
    if (records.length === 0 || this.listeners.size === 0) return;
    this.pending.push(...records);
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    setTimeout(() => {
      this.flushScheduled = false;
      const batch = this.pending.splice(0, this.pending.length);
      for (const l of this.listeners) {
        Promise.resolve()
          .then(() => l(batch))
          .catch((e) => console.error('[change-feed] listener failed', e));
      }
    }, 5);
  }

  private order(items: Rec[], skAttr: string, opts: QueryOptions): Rec[] {
    // Byte-order comparison, like DynamoDB sort keys.
    const sorted = items.sort((a, b) => {
      const x = String(a[skAttr] ?? '');
      const y = String(b[skAttr] ?? '');
      return x < y ? -1 : x > y ? 1 : 0;
    });
    if (opts.descending) sorted.reverse();
    const limited = opts.limit ? sorted.slice(0, opts.limit) : sorted;
    return limited.map((i) => structuredClone(i));
  }
}
