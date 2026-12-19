export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const round = (v: number, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export function newId(prefix = ''): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
  return prefix + uuid.replace(/-/g, '').slice(0, 20);
}

export function newKey(): string {
  return globalThis.crypto.randomUUID();
}

/** Valid idempotency key: also usable as a DynamoDB ClientRequestToken (1-36 chars). */
export function isValidKey(key: unknown): key is string {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{8,36}$/.test(key);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Jittered exponential back-off for TransactionConflict retries (spec C4). */
export function backoffMs(attempt: number): number {
  const base = Math.min(400, 15 * 2 ** attempt);
  return base / 2 + Math.random() * base;
}

/** Deterministic PRNG for seeds and simulations. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

/** IST wall-clock helpers (Delhi does not observe DST). */
export const IST_OFFSET_MIN = 330;

export function toIstIso(date: Date): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MIN * 60_000);
  return ist.toISOString().replace('Z', '+05:30');
}

export function istParts(date: Date): { y: number; m: number; d: number; h: number; min: number } {
  const ist = new Date(date.getTime() + IST_OFFSET_MIN * 60_000);
  return {
    y: ist.getUTCFullYear(),
    m: ist.getUTCMonth() + 1,
    d: ist.getUTCDate(),
    h: ist.getUTCHours(),
    min: ist.getUTCMinutes(),
  };
}

/** Parse "YYYY-MM-DDTHH:mm" given in IST into a Date. */
export function parseIstLocal(local: string): Date {
  return new Date(`${local.length === 16 ? `${local}:00` : local}+05:30`);
}
