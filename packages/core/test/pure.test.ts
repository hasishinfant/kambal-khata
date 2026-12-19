import { describe, expect, it } from 'vitest';
import {
  computeInvariant,
  geocodeShelterName,
  nightWindow,
  padUrgency,
  parseNeedsText,
  parseUpdatedStamp,
  recomputeNeed,
  summariseNight,
  URGENCY_WEIGHTS,
  urgencyParts,
  urgencyScore,
  zoneOf,
} from '../src';

describe('N2 lexicon parser', () => {
  it('parses the report example in Hinglish', () => {
    expect(parseNeedsText('aaj raat 20 kambal aur 10 bachchon ki jacket chahiye').items).toEqual({ blanket: 20, child_jacket: 10 });
  });
  it('parses the demo cut', () => {
    expect(parseNeedsText('ab sirf 5 kambal chahiye').items).toEqual({ blanket: 5 });
  });
  it('parses Devanagari words and digits', () => {
    expect(parseNeedsText('आज रात २० कंबल और दस रजाई चाहिए').items).toEqual({ blanket: 20, razai: 10 });
    expect(parseNeedsText('बच्चों की 6 जैकेट, 12 मोज़े').items).toEqual({ child_jacket: 6, socks: 12 });
  });
  it('parses English and trailing numbers', () => {
    expect(parseNeedsText('15 blankets, 5 caps, sweaters 8').items).toEqual({ blanket: 15, topi: 5, sweater: 8 });
    expect(parseNeedsText('need a dozen razai').items).toEqual({ razai: 12 });
  });
  it('treats "nahi chahiye" as zero and flags missing quantities', () => {
    expect(parseNeedsText('razai nahi chahiye').items).toEqual({ razai: 0 });
    const r = parseNeedsText('kambal chahiye jaldi');
    expect(r.items).toEqual({});
    expect(r.missingQty).toEqual(['blanket']);
  });
  it('ignores numbers that are not next to an item', () => {
    expect(parseNeedsText('shelter 011 mein 20 kambal').items).toEqual({ blanket: 20 });
  });
});

describe('U1 urgency score', () => {
  const base = { remaining: 10, requested: 20, tMinTonight: 5, hoursUntilColdest: 6, lastNightOcc: 300, capacity: 450 };
  it('uses the published weights', () => {
    const p = urgencyParts(base);
    expect(p.shortfall).toBeCloseTo(0.5);
    expect(p.cold).toBeCloseTo(0.5);
    expect(p.soon).toBeCloseTo(0.5);
    expect(p.occupancy).toBeCloseTo(300 / 450);
    const w = URGENCY_WEIGHTS;
    expect(urgencyScore(base)).toBeCloseTo(w.shortfall * 0.5 + w.cold * 0.5 + w.soon * 0.5 + w.occupancy * (300 / 450), 3);
  });
  it('is higher when colder, fuller, sooner and nearer', () => {
    const s = urgencyScore(base);
    expect(urgencyScore({ ...base, tMinTonight: 3 })).toBeGreaterThan(s);
    expect(urgencyScore({ ...base, lastNightOcc: 440 })).toBeGreaterThan(s);
    expect(urgencyScore({ ...base, hoursUntilColdest: 1 })).toBeGreaterThan(s);
    expect(urgencyScore({ ...base, distanceKm: 8 })).toBeLessThan(s);
  });
  it('clamps cold above 10 °C and handles missing data', () => {
    expect(urgencyParts({ ...base, tMinTonight: 14 }).cold).toBe(0);
    expect(urgencyParts({ ...base, hoursUntilColdest: null }).soon).toBe(0.5);
    expect(urgencyParts({ ...base, requested: 0 }).shortfall).toBe(0);
  });
  it('pads urgency for the GSI1 sort key', () => {
    expect(padUrgency(0.4567)).toBe('0457');
    expect(padUrgency(-1)).toBe('0000');
    expect(padUrgency(2)).toBe('1000');
  });
});

describe('need arithmetic (design §1)', () => {
  it('computes remaining and over-commitment', () => {
    expect(recomputeNeed(20, 0, 5)).toEqual({ remaining: 15, overBy: 0 });
    expect(recomputeNeed(5, 0, 20)).toEqual({ remaining: 0, overBy: 15 });
    expect(recomputeNeed(30, 10, 20)).toEqual({ remaining: 0, overBy: 0 });
  });
});

describe('L3 invariant', () => {
  const stock = { entity: 'stock', item: 'blanket', available: 20, reserved: 10, donated: 40 };
  const runClaimed = { entity: 'run', status: 'CLAIMED', bundleId: 'B1', items: { blanket: 10 } };
  const runTransit = { entity: 'run', status: 'PICKED_UP', bundleId: 'B2', items: { blanket: 5 } };
  const need = { entity: 'need', item: 'blanket', delivered: 5 };
  const ev = (from: string, to: string, qty: number) => ({ entity: 'ledger', item: 'blanket', from, to, qty });
  const ledger = [
    ev('donor:x', 'point:P1', 40),
    ev('point:P1', 'reserved:R1', 10),
    ev('point:P1', 'reserved:R2', 5),
    ev('reserved:R2', 'transit:R2', 5),
    ev('point:P1', 'reserved:R3', 5),
    ev('reserved:R3', 'transit:R3', 5),
    ev('transit:R3', 'shelter:011', 5),
  ];
  it('is zero when counters and ledger agree', () => {
    const r = computeInvariant([stock, runClaimed, runTransit, need, ...ledger]);
    expect(r.drift).toBe(0);
    expect(r.totals).toMatchObject({ AT_POINT: 20, RESERVED: 10, IN_TRANSIT: 5, DELIVERED: 5, donated: 40 });
  });
  it('detects a lost update', () => {
    const r = computeInvariant([{ ...stock, available: 19 }, runClaimed, runTransit, need, ...ledger]);
    expect(r.drift).toBeGreaterThan(0);
  });
  it('detects a missing ledger event', () => {
    const r = computeInvariant([stock, runClaimed, runTransit, need, ...ledger.slice(0, -1)]);
    expect(r.drift).toBeGreaterThan(0);
  });
  it('counts double claims', () => {
    const r = computeInvariant([runClaimed, { ...runClaimed }]);
    expect(r.doubleClaims).toBe(1);
  });
});

describe('I1/I2 data helpers', () => {
  it('parses the DUSIB update stamp', () => {
    expect(parseUpdatedStamp('Sat, 19 Dec, 2026 at 07:00:29 pm')).toBe('2026-12-19T19:00:29+05:30');
    expect(parseUpdatedStamp('Mon, 1 Dec, 2026 at 12:05:00 am')).toBe('2026-12-01T00:05:00+05:30');
  });
  it('geocodes shelter names approximately', () => {
    expect(geocodeShelterName('Fatehpuri Old Delhi Railway Station').label).toBe('Fatehpuri');
    expect(geocodeShelterName('Sabzi Mandi Tilak Nagar TNS 1').label).toBe('Tilak Nagar');
    expect(geocodeShelterName('Somewhere unknown').precision).toBe('city');
    expect(zoneOf({ lat: 28.6566, lon: 77.2219 })).toBe('central');
    expect(zoneOf({ lat: 28.58, lon: 77.05 })).toBe('west');
  });
  it('finds tonight\'s minimum in the 18:00-09:00 window', () => {
    const now = new Date('2026-12-19T15:00:00Z'); // 20:30 IST
    expect(nightWindow(now)).toEqual({ start: '2026-12-19T18:00', end: '2026-12-20T09:00' });
    const times = ['2026-12-19T12:00', '2026-12-19T20:00', '2026-12-20T05:00', '2026-12-20T13:00'];
    expect(summariseNight(times, [4, 12, 7.5, 3], now)).toEqual({ tMinTonight: 7.5, coldestHour: '2026-12-20T05:00:00+05:30' });
  });
  it('uses the ending night before 09:00 IST', () => {
    expect(nightWindow(new Date('2026-12-20T00:30:00Z')).start).toBe('2026-12-19T18:00'); // 06:00 IST
  });
});
