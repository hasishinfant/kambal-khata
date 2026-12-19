/**
 * npm run replay [-- --volunteers 6] [--start 2026-12-19T13:30:00Z]
 *
 * E7 offline: tonight's night replayed on the committed DUSIB snapshot and forecast, under
 * first-come-first-served and under the urgency policy, with the same seeded stock.
 * This is a SIMULATION; the assumptions are printed with the result.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDemoSeed, comparePolicies, type DusibSnapshot } from '@kk/core';
import { type ForecastSnapshot, sheltersFromSnapshot } from '../packages/backend/src/shared/ingest';

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const dusib = JSON.parse(readFileSync(join(root, 'data', 'dusib-snapshot.json'), 'utf8')) as DusibSnapshot;
const forecast = JSON.parse(readFileSync(join(root, 'data', 'forecast-snapshot.json'), 'utf8')) as ForecastSnapshot;
const now = new Date(forecast.fetchedAt);
const shelters = new Map(sheltersFromSnapshot(dusib, forecast).map((s) => [s.nsCode, s]));
const seed = buildDemoSeed(shelters, now);
const c = comparePolicies(shelters, seed, now, { volunteers: opt('volunteers') ? Number(opt('volunteers')) : undefined, start: opt('start') });

const row = (label: string, a: string | number, b: string | number) => console.log(`  ${label.padEnd(38)}${String(a).padStart(8)}${String(b).padStart(10)}`);
console.log(`\n${c.label}`);
console.log(`DUSIB report ${dusib.sourceUpdatedAt ?? '?'}, forecast fetched ${forecast.fetchedAt}\n`);
row('', 'FCFS', 'Urgency');
row('Units delivered', c.fcfs.unitsDelivered, c.urgency.unitsDelivered);
row('Units before the coldest hour', c.fcfs.unitsBeforeColdest, c.urgency.unitsBeforeColdest);
row('Urgent need met before coldest hour', `${c.fcfs.urgentMetPct}%`, `${c.urgency.urgentMetPct}%`);
row('Mean delivery hour (IST; 25 = 01:00)', c.fcfs.meanDeliveryHour ?? '-', c.urgency.meanDeliveryHour ?? '-');
console.log('\nWhere the choice matters (urgent need met before the coldest hour):');
row('Volunteers, start', 'FCFS', 'Urgency');
for (const s of c.sweep) row(`${s.volunteers} from ${s.startIst}`, `${s.fcfsUrgentMetPct}%`, `${s.urgencyUrgentMetPct}%`);
console.log(`\nUrgent shelters: ${c.urgentShelters.join(', ')} (${c.urgentDefinition})`);
console.log(`Assumptions: ${Object.entries(c.assumptions).map(([k, v]) => `${k}=${v}`).join('; ')}\n`);
