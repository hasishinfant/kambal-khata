/** Donated item kinds. The lexicon parser (spec N2) maps Hindi and English words onto these. */
export const ITEMS = ['blanket', 'razai', 'jacket', 'child_jacket', 'sweater', 'topi', 'socks'] as const;
export type Item = (typeof ITEMS)[number];

export const ITEM_LABELS: Record<Item, { en: string; hi: string }> = {
  blanket: { en: 'Blankets', hi: 'कंबल' },
  razai: { en: 'Razais (quilts)', hi: 'रजाई' },
  jacket: { en: 'Jackets', hi: 'जैकेट' },
  child_jacket: { en: "Children's jackets", hi: 'बच्चों की जैकेट' },
  sweater: { en: 'Sweaters', hi: 'स्वेटर' },
  topi: { en: 'Woollen caps', hi: 'टोपी' },
  socks: { en: 'Socks', hi: 'मोज़े' },
};

export function isItem(value: unknown): value is Item {
  return typeof value === 'string' && (ITEMS as readonly string[]).includes(value);
}
