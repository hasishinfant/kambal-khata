/**
 * Storage port. Domain commands build transactions as a small typed DSL (TxOp[]); two
 * executors apply them: DynamoStore compiles them to TransactWriteItems (backend package) and
 * MemoryStore applies them atomically in-process (local mode and unit tests).
 * Both report cancellations as an indexed list of reasons, like CancellationReasons.
 */
import type { ChangeRecord } from './types';

export interface Key {
  PK: string;
  SK: string;
}

/** Typed entities (interfaces) and ad-hoc object literals are both accepted. */
export type StoreItem = Key | (Key & Record<string, unknown>);

export type Cond =
  | { attr: string; op: 'eq' | 'gte' | 'lte' | 'gt' | 'lt'; value: string | number | boolean }
  | { attr: string; op: 'exists' | 'not_exists' }
  | { attr: string; op: 'in'; values: (string | number)[] };

export type TxOp =
  | { type: 'put'; label: string; item: StoreItem; conds?: Cond[] }
  | {
      type: 'update';
      label: string;
      key: Key;
      /** attribute := value */
      set?: Record<string, unknown>;
      /** attribute := if_not_exists(attribute, 0) + delta */
      inc?: Record<string, number>;
      remove?: string[];
      conds?: Cond[];
    }
  | { type: 'check'; label: string; key: Key; conds: Cond[] }
  | { type: 'delete'; label: string; key: Key; conds?: Cond[] };

export type CancelReason = 'None' | 'ConditionalCheckFailed' | 'TransactionConflict' | 'Other';

/** Equivalent of TransactionCanceledException with CancellationReasons in op order. */
export class TxCancelled extends Error {
  constructor(
    public readonly reasons: CancelReason[],
    public readonly labels: string[],
  ) {
    super(`Transaction cancelled: ${reasons.map((r, i) => `${labels[i]}=${r}`).join(', ')}`);
    this.name = 'TxCancelled';
  }

  /** Labels of ops whose condition failed. */
  failed(): string[] {
    return this.labels.filter((_, i) => this.reasons[i] === 'ConditionalCheckFailed');
  }

  failedOp(labelOrPrefix: string): boolean {
    return this.failed().some((l) => l === labelOrPrefix || l.startsWith(labelOrPrefix));
  }

  /** True when no condition failed and at least one op hit a concurrent transaction (spec C4). */
  onlyConflicts(): boolean {
    return (
      this.reasons.includes('TransactionConflict') &&
      !this.reasons.some((r) => r === 'ConditionalCheckFailed' || r === 'Other')
    );
  }
}

/** Same ClientRequestToken with different parameters within the idempotency window (spec C3). */
export class IdempotentParameterMismatch extends Error {
  constructor() {
    super('IdempotentParameterMismatch');
    this.name = 'IdempotentParameterMismatch';
  }
}

export interface QueryOptions {
  skPrefix?: string;
  descending?: boolean;
  limit?: number;
}

export interface Store {
  readonly kind: 'memory' | 'dynamodb';
  get<T = Record<string, any>>(key: Key, consistent?: boolean): Promise<T | undefined>;
  query<T = Record<string, any>>(pk: string, opts?: QueryOptions): Promise<T[]>;
  queryIndex<T = Record<string, any>>(index: 'GSI1' | 'GSI2', pk: string, opts?: QueryOptions): Promise<T[]>;
  /** Full table read, used by the invariant checker and the sweeper. */
  scanAll<T = Record<string, any>>(): Promise<T[]>;
  put(item: StoreItem, conds?: Cond[]): Promise<void>;
  update(op: Omit<Extract<TxOp, { type: 'update' }>, 'type' | 'label'>): Promise<void>;
  delete(key: Key): Promise<void>;
  /** All-or-nothing. Throws TxCancelled or IdempotentParameterMismatch. Max 100 ops. */
  transact(ops: TxOp[], clientToken?: string): Promise<void>;
}

/** Optional change feed (DynamoDB Streams equivalent) offered by in-process stores. */
export interface ChangeFeed {
  subscribe(listener: (records: ChangeRecord[]) => void | Promise<void>): () => void;
}

export const MAX_TX_OPS = 100;
