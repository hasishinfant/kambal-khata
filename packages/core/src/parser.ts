import type { Item } from './items';
import type { ItemQty } from './types';

/**
 * Spec N2: deterministic lexicon parser for free-text needs in Hindi, Hinglish or English, e.g.
 * "aaj raat 20 kambal aur 10 bachchon ki jacket chahiye" → { blanket: 20, child_jacket: 10 }.
 * It is the default and the fallback for the optional Bedrock parser. Its output is a proposal
 * that the caretaker confirms; it never writes anything.
 */

const NUMBER_WORDS: Record<string, number> = {
  // Romanised Hindi
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, chah: 6, che: 6,
  saat: 7, sat: 7, aath: 8, ath: 8, nau: 9, das: 10, dus: 10, gyarah: 11, barah: 12, baarah: 12, darjan: 12,
  terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17, atharah: 18, unnis: 19, bees: 20, bis: 20,
  pachees: 25, pachchis: 25, tees: 30, chalis: 40, chaalis: 40, pachas: 50, pachaas: 50, sau: 100,
  // English
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, dozen: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
  // Devanagari
  'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'सात': 7, 'आठ': 8, 'नौ': 9,
  'दस': 10, 'ग्यारह': 11, 'बारह': 12, 'पंद्रह': 15, 'बीस': 20, 'पच्चीस': 25, 'तीस': 30, 'चालीस': 40, 'पचास': 50,
  'सौ': 100,
};

const ITEM_WORDS: Record<string, Item> = {};
const addWords = (item: Item, words: string[]) => words.forEach((w) => (ITEM_WORDS[w.normalize('NFC')] = item));
addWords('blanket', ['kambal', 'kambl', 'kambalon', 'kambals', 'kumbal', 'blanket', 'blankets', 'कंबल', 'कम्बल', 'कंबलों', 'कम्बलों']);
addWords('razai', ['razai', 'rajai', 'razaai', 'razaiyan', 'rajaiyan', 'razaiya', 'quilt', 'quilts', 'रजाई', 'रज़ाई', 'रजाइयां', 'रजाइयाँ']);
addWords('jacket', ['jacket', 'jackets', 'jaket', 'jackete', 'जैकेट', 'जैकेटें']);
addWords('sweater', ['sweater', 'sweaters', 'swetar', 'svetar', 'स्वेटर']);
addWords('topi', ['topi', 'topiyan', 'topiya', 'cap', 'caps', 'beanie', 'beanies', 'टोपी', 'टोपियां', 'टोपियाँ']);
addWords('socks', ['moze', 'moje', 'mozey', 'mojey', 'socks', 'sock', 'मोज़े', 'मोजे']);

const CHILD_WORDS = new Set(
  ['bachchon', 'bachon', 'bacchon', 'baccho', 'bachcho', 'bachche', 'bachhe', 'bacche', 'children', 'childrens', 'child', 'kids', 'kid', 'बच्चों', 'बच्चे', 'बच्चो'].map((w) => w.normalize('NFC')),
);
const NEGATION_WORDS = new Set(['nahi', 'nahin', 'nhi', 'no', 'not', 'none', 'नहीं', 'नही'].map((w) => w.normalize('NFC')));

const DEVANAGARI_DIGITS = '०१२३४५६७८९';

export function normalise(text: string): string[] {
  const s = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)))
    .replace(/(\d)([^\d\s])/g, '$1 $2') // "20kambal" → "20 kambal"
    .replace(/[,.;:!?()[\]{}/\\"'“”‘’|+*=–—-]/g, ' ');
  return s.split(/\s+/).filter(Boolean);
}

function toNumber(tok: string): number | null {
  if (/^\d{1,4}$/.test(tok)) return Number.parseInt(tok, 10);
  return NUMBER_WORDS[tok] ?? null;
}

export interface ParseResult {
  items: ItemQty;
  /** Items mentioned without a quantity; the caretaker must type the number. */
  missingQty: Item[];
  method: 'lexicon' | 'bedrock';
}

export function parseNeedsText(text: string): ParseResult {
  const tokens = normalise(text);
  const items: ItemQty = {};
  const missing = new Set<Item>();
  let pendingNum: { value: number; index: number } | null = null;
  let childAt: number | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const num = toNumber(tok);
    if (num != null) {
      pendingNum = { value: num, index: i };
      continue;
    }
    if (CHILD_WORDS.has(tok)) {
      childAt = i;
      continue;
    }
    let item = ITEM_WORDS[tok];
    if (!item) continue;
    if (item === 'jacket' && childAt != null && i - childAt <= 3) item = 'child_jacket';

    let qty: number | null = null;
    if (pendingNum && i - pendingNum.index <= 4) {
      qty = pendingNum.value;
      pendingNum = null;
    } else {
      // Look ahead: "kambal 20", "razai nahi chahiye".
      for (let j = i + 1; j <= Math.min(tokens.length - 1, i + 2); j++) {
        const ahead = toNumber(tokens[j]!);
        if (ahead != null) {
          qty = ahead;
          i = j;
          break;
        }
        if (NEGATION_WORDS.has(tokens[j]!)) {
          qty = 0;
          break;
        }
      }
    }
    childAt = null;
    if (qty == null) {
      if (items[item] == null) missing.add(item);
      continue;
    }
    missing.delete(item);
    items[item] = (items[item] ?? 0) + qty;
  }
  return { items, missingQty: [...missing], method: 'lexicon' };
}
