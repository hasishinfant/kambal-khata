import { geocodeShelterName, zoneOf } from './geo';
import { GSI, K } from './keys';
import type { Shelter, ShelterRecord } from './types';

export const DUSIB_URL = 'https://www.delhishelterboard.in/occupancy-report/';
export const DUSIB_SOURCE = 'DUSIB Shelter Homes Occupancy Report';

export interface DusibSnapshot {
  source: string;
  url: string;
  /** When this snapshot was fetched. */
  fetchedAt: string;
  /** The page's own "Updated on" stamp, as ISO (IST). */
  sourceUpdatedAt: string | null;
  dates: string[];
  shelters: ShelterRecord[];
}

const TYPE_LABELS: Record<string, string> = {
  'RCC BUILDING': 'RCC building',
  'PORTA CABIN': 'Porta cabin',
  'SPECIAL DRIVE': 'Special drive',
  'TEMPORARY BUILDING': 'Temporary building',
  TENT: 'Tent',
  'SUMMER SHELTERS': 'Summer shelter',
};

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

function decode(s: string): string {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCount(cell: string | undefined): number | null {
  if (cell == null) return null;
  const v = decode(cell);
  return /^\d+$/.test(v) ? Number.parseInt(v, 10) : null;
}

/** "Sat, 19 Dec, 2026 at 07:00:29 pm" → "2026-12-19T19:00:29+05:30" */
export function parseUpdatedStamp(text: string): string | null {
  const m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})\s+at\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)/i.exec(text);
  if (!m) return null;
  const [, d, mon, y, hh, mm, ss, ampm] = m;
  const month = MONTHS[mon!.toLowerCase()];
  if (!month) return null;
  let h = Number.parseInt(hh!, 10) % 12;
  if (ampm!.toLowerCase() === 'pm') h += 12;
  return `${y}-${month}-${d!.padStart(2, '0')}T${String(h).padStart(2, '0')}:${mm}:${ss ?? '00'}+05:30`;
}

/**
 * Parse the DUSIB occupancy page (spec I1). Only public, non-personal fields are kept:
 * NS code, name, type, cluster, capacity and day/night counts. The per-shelter contact table
 * (names and phone numbers of HRC, agency and division staff) is cut out before any cell is read.
 * Throws if the page no longer looks like the report, so callers keep the last good snapshot.
 */
export function parseDusibHtml(html: string, fetchedAt: string = new Date().toISOString()): DusibSnapshot {
  const updatedIdx = html.indexOf('Updated on');
  const sourceUpdatedAt = updatedIdx >= 0 ? parseUpdatedStamp(decode(html.slice(updatedIdx, updatedIdx + 400))) : null;

  const dates = [...html.matchAll(/<td colspan="2">(\d{2})\/(\d{2})\/(\d{4})<\/td>/g)]
    .slice(0, 7)
    .map(([, d, m, y]) => `${y}-${m}-${d}`);
  if (dates.length !== 7) throw new Error(`DUSIB format changed: expected 7 date columns, found ${dates.length}`);

  const parts = html.split(/<td colspan="18">([^<]+)<\/td>/);
  const shelters: ShelterRecord[] = [];
  for (let s = 1; s < parts.length; s += 2) {
    const typeRaw = decode(parts[s]!);
    const type = TYPE_LABELS[typeRaw.toUpperCase()] ?? typeRaw;
    const body = parts[s + 1] ?? '';
    const rows = body.split(/<tr style="background:#(?:EEFFFF|FFFFEE)">/i).slice(1);
    for (const rawRow of rows) {
      const row = rawRow.split(/<tr style="/i)[0]!;
      const cluster = /Group\s*:\s*(?:&nbsp;\s*)*([^<]+?)\s*</.exec(row)?.[1]?.replace(/&nbsp;/g, ' ').trim() ?? null;
      const anchorName = /spop\(\d+\)">([\s\S]*?)<\/a>/.exec(row)?.[1];
      // Cut the hidden contact popup (names, phone numbers) before reading cells.
      const clean = row
        .replace(/<div id="sp\d+"[\s\S]*?View more details<\/a>[\s\S]*?<\/div>\s*<\/div>/, '')
        .replace(/<div id="sp\d+"[\s\S]*?<\/table>/, '')
        .replace(/<table[\s\S]*?<\/table>/g, '');
      const cells = [...clean.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]!);
      if (cells.length < 4 + 14) continue;
      const nsCode = decode(cells[1]!);
      if (!/^\d{1,4}$/.test(nsCode)) continue;
      const capacity = parseCount(cells[3]) ?? 0;
      const nights = dates.map((date, i) => ({
        date,
        day: parseCount(cells[4 + i * 2]),
        night: parseCount(cells[5 + i * 2]),
      }));
      shelters.push({
        nsCode,
        name: decode(anchorName ?? cells[2]!).replace(/\s*\.\s*$/, ''),
        type,
        cluster,
        capacity,
        nights,
      });
    }
  }
  if (shelters.length < 50) throw new Error(`DUSIB format changed: only ${shelters.length} shelters parsed`);
  // Guard: no phone-number-like value may survive parsing (spec UI9).
  const leaked = shelters.find((sh) => /\d{10}/.test(sh.name));
  if (leaked) throw new Error(`DUSIB parse leaked a phone-like number for NS ${leaked.nsCode}`);
  return { source: DUSIB_SOURCE, url: DUSIB_URL, fetchedAt, sourceUpdatedAt, dates, shelters };
}

/** Build the table item for a shelter (forecast fields filled by the hourly job). */
export function toShelterItem(rec: ShelterRecord, snap: Pick<DusibSnapshot, 'fetchedAt' | 'sourceUpdatedAt' | 'url' | 'source'>, test = false): Shelter {
  const geo = geocodeShelterName(rec.name);
  const nightOcc = rec.nights.map((n) => n.night);
  let lastIdx = -1;
  for (let i = nightOcc.length - 1; i >= 0; i--) {
    if (nightOcc[i] != null) {
      lastIdx = i;
      break;
    }
  }
  return {
    ...K.shelter(rec.nsCode),
    GSI1PK: GSI.shelters(test),
    GSI1SK: rec.nsCode,
    entity: 'shelter',
    nsCode: rec.nsCode,
    name: rec.name,
    type: rec.type,
    cluster: rec.cluster,
    capacity: rec.capacity,
    nightOcc,
    nightDates: rec.nights.map((n) => n.date),
    lastNightOcc: lastIdx >= 0 ? nightOcc[lastIdx]! : null,
    lastNightDate: lastIdx >= 0 ? rec.nights[lastIdx]!.date : null,
    operational: lastIdx >= 0,
    lat: geo.lat,
    lon: geo.lon,
    geoPrecision: geo.precision,
    geoLabel: geo.label,
    zone: test ? 'test' : zoneOf(geo),
    source: snap.source,
    sourceUrl: snap.url,
    sourceUpdatedAt: snap.sourceUpdatedAt,
    fetchedAt: snap.fetchedAt,
    tMinTonight: null,
    coldestHour: null,
    forecastFetchedAt: null,
    ...(test ? { test: true } : {}),
  };
}
