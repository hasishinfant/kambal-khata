/**
 * Spec I2: fetch tonight's hourly forecast from Open-Meteo for every shelter location in the
 * DUSIB snapshot and write data/forecast-snapshot.json (keyed by rounded coordinate).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coordKey, type DusibSnapshot, fetchNightForecasts, nightWindow, OPEN_METEO_SOURCE, toShelterItem } from '@kk/core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  const snap = JSON.parse(await readFile(resolve(root, 'data/dusib-snapshot.json'), 'utf8')) as DusibSnapshot;
  const coords = snap.shelters.map((r) => toShelterItem(r, snap)).map((s) => ({ lat: s.lat, lon: s.lon }));
  const now = new Date();
  const forecasts = await fetchNightForecasts(coords, now);
  const out = {
    source: OPEN_METEO_SOURCE,
    url: 'https://open-meteo.com/',
    fetchedAt: now.toISOString(),
    window: nightWindow(now),
    byCoord: Object.fromEntries([...forecasts].sort(([a], [b]) => a.localeCompare(b))),
  };
  await writeFile(resolve(root, 'data/forecast-snapshot.json'), JSON.stringify(out, null, 1) + '\n');
  const temps = [...forecasts.values()].map((f) => f.tMinTonight);
  console.log(`Wrote ${forecasts.size} locations for ${out.window.start} to ${out.window.end}; coldest ${Math.min(...temps)} °C, warmest ${Math.max(...temps)} °C (unique coords ${new Set(coords.map(coordKey)).size})`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
