/**
 * Spec I1: fetch the public DUSIB occupancy report, parse it, and write data/dusib-snapshot.json.
 * Contact names and phone numbers on the page are dropped by the parser (UI9).
 *
 *   npm run fetch:dusib                 # live fetch
 *   npm run fetch:dusib -- --file x.html # parse a saved copy of the page
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DUSIB_URL, parseDusibHtml } from '@kk/core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'data/dusib-snapshot.json');

async function main() {
  const fileArg = process.argv.indexOf('--file');
  let html: string;
  let fetchedAt = new Date().toISOString();
  if (fileArg > 0) {
    const file = process.argv[fileArg + 1]!;
    html = await readFile(file, 'utf8');
    const at = process.argv.indexOf('--fetched-at');
    if (at > 0) fetchedAt = new Date(process.argv[at + 1]!).toISOString();
    console.log(`Parsing saved page ${file}`);
  } else {
    console.log(`Fetching ${DUSIB_URL}`);
    const res = await fetch(DUSIB_URL, { signal: AbortSignal.timeout(30_000), headers: { 'user-agent': 'kambal-khata/1.0 (open-source shelter ledger)' } });
    if (!res.ok) throw new Error(`DUSIB HTTP ${res.status}`);
    html = await res.text();
  }
  const snap = parseDusibHtml(html, fetchedAt);
  const json = JSON.stringify(snap, null, 1);
  if (/\b\d{10}\b/.test(json)) throw new Error('Refusing to write: a 10-digit number (phone?) survived parsing');
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, json + '\n');
  const lastDate = snap.dates.at(-1);
  const reported = snap.shelters.filter((s) => s.nights.some((n) => n.night != null));
  console.log(`Wrote ${snap.shelters.length} shelters (${reported.length} with a night count), nights ${snap.dates[0]} to ${lastDate}, page stamp ${snap.sourceUpdatedAt}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
