'use client';

import { type BoardView, type Item, ITEMS, type LedgerEvent, type PolicyComparison, type ProofResult, type RunView } from '@kk/core';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Bolt, Package, Route, Snow } from '../../components/Icons';
import { ImpactPanel } from '../../components/Impact';
import { DriftBadge, Shell, Source } from '../../components/Shell';
import { api } from '../../lib/api';
import { type AppConfig, loadConfig } from '../../lib/config';
import { ago, dayMonth, istClock, km, temp } from '../../lib/format';
import { useLang } from '../../lib/i18n';
import { useApiData, useLiveMessage } from '../../lib/live';

const BoardMap = dynamic(() => import('../../components/BoardMap'), { ssr: false, loading: () => <div className="map" /> });

type Board = BoardView & { ok: boolean; ingest?: { dusib?: { ok: boolean; at: string; error?: string; usedSnapshot?: boolean }; forecast?: { ok: boolean; at: string; error?: string; usedSnapshot?: boolean } } | null };
type ProofStatus = { test: string; status: 'idle' | 'queued' | 'running' | 'done' | 'error'; startedAt?: string; finishedAt?: string; result?: ProofResult; error?: string };

export default function BoardPage() {
  return (
    <Shell need="coordinator" wide>
      {() => <BoardScreen />}
    </Shell>
  );
}

function BoardScreen() {
  const { t, lang } = useLang();
  const board = useApiData<Board>('/board');
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [adminMsg, setAdminMsg] = useState<string | null>(null);
  useEffect(() => void loadConfig().then(setCfg), []);
  const d = board.data;

  const coldest = d?.shelters.reduce<number | null>((m, s) => (s.tMinTonight != null && (m == null || s.tMinTonight < m) ? s.tMinTonight : m), null);
  const stillNeeded = d?.shelters.reduce((sum, s) => sum + s.needs.reduce((a, n) => a + n.remaining, 0), 0) ?? 0;

  async function admin(path: 'reset' | 'ingest') {
    setAdminMsg(t('Working…', 'हो रहा है…'));
    const r = await api('POST', `/admin/${path}`, {});
    setAdminMsg(
      r.body.ok
        ? path === 'reset'
          ? r.body.queued
            ? t('Reset started. The board refreshes in a few seconds.', 'रीसेट शुरू हुआ। बोर्ड कुछ सेकंड में ताज़ा होगा।')
            : t('Demo night reset.', 'डेमो रात फिर से शुरू।')
          : t(`DUSIB: ${r.body.dusib?.ok ? 'updated' : `kept last good copy (${r.body.dusib?.error})`}. Forecast: ${r.body.forecast?.ok ? 'updated' : 'kept last values'}.`, `DUSIB: ${r.body.dusib?.ok ? 'अपडेट' : 'पिछली सही कॉपी रखी'}। मौसम: ${r.body.forecast?.ok ? 'अपडेट' : 'पिछले मान रखे'}।`)
        : t('Failed.', 'नहीं हुआ।'),
    );
    board.reload();
  }

  return (
    <>
      <div className="section-title">
        <h1>{t('Tonight in Delhi', 'आज रात दिल्ली')}</h1>
        {cfg && (
          <span className="actions" style={{ marginTop: 0 }}>
            {cfg.mode === 'local' && (
              <button className="btn small quiet" type="button" onClick={() => void admin('ingest')}>
                {t('Fetch live DUSIB and forecast', 'DUSIB और मौसम ताज़ा लें')}
              </button>
            )}
            <button className="btn small quiet" type="button" onClick={() => void admin('reset')}>
              {t('Reset demo night', 'डेमो रात रीसेट')}
            </button>
          </span>
        )}
      </div>
      {adminMsg && <p className="notice">{adminMsg}</p>}
      <div className="board-top">
        <section className="card ink">
          <span className="label">{t('Custody ledger', 'कस्टडी खाता')}</span>
          <p style={{ margin: '0.6rem 0 0', fontSize: 'var(--step--1)', opacity: 0.8 }}>
            {t('donated = at point + held + on the road + delivered', 'दान = पॉइंट पर + रखे + रास्ते में + पहुँचे')}
          </p>
          <div style={{ marginTop: 'auto', paddingTop: '0.75rem' }}>
            <DriftBadge large />
          </div>
        </section>
        <section className="card glow">
          <span className="label">
            <Snow size={16} /> {t('Coldest shelter tonight', 'आज रात सबसे ठंडा')}
          </span>
          <span className="value">
            {coldest == null ? '–' : coldest.toFixed(1)}
            <small>°C</small>
          </span>
        </section>
        <section className="card">
          <span className="label">
            <Package size={16} /> {t('Units not yet found', 'यूनिट अभी बाकी')}
          </span>
          <span className="value">{stillNeeded}</span>
        </section>
        <section className="card">
          <span className="label">
            <Route size={16} /> {t('Bundles on the board', 'बोर्ड पर बंडल')}
          </span>
          <span className="value">{d?.bundles.length ?? '–'}</span>
        </section>
      </div>

      <ImpactPanel />

      <div className="board">
        <div>
          <Shelters board={d} />
          <Runs />
          <Ledger />
        </div>
        <div>
          <section className="card">
            <h2>{t('Map', 'नक्शा')}</h2>
            {d && <BoardMap shelters={d.map} points={d.points} labels={{ slept: t('slept here', 'सोए'), point: t('Collection point (demo)', 'कलेक्शन पॉइंट (डेमो)') }} />}
            <div className="legend">
              <span>
                <i style={{ background: '#8fbf9f', border: '2px solid #1c2b26' }} />
                {t('Needs posted tonight', 'आज रात ज़रूरत')}
              </span>
              <span>
                <i style={{ background: '#c8c8c8' }} />
                {t('No need posted', 'ज़रूरत नहीं')}
              </span>
              <span>
                <i style={{ background: '#1c2b26' }} />
                {t('Collection point', 'कलेक्शन पॉइंट')}
              </span>
            </div>
            <Source>
              {t(
                `${d?.map.length ?? 0} shelters placed by locality name. DUSIB publishes no coordinates, so positions are approximate; shelters with no recognisable locality are left off the map.`,
                `${d?.map.length ?? 0} शेल्टर इलाके के नाम से लगाए गए। DUSIB निर्देशांक नहीं देता, इसलिए जगह अनुमानित है।`,
              )}
            </Source>
          </section>
          <Bundles board={d} />
          <Honesty board={d} />
        </div>
      </div>
      <Proof />
      {d && (
        <Source>
          {t(`Board generated ${ago(d.generatedAt, lang)}, ${dayMonth(d.generatedAt, lang)} ${istClock(d.generatedAt)} IST.`, `बोर्ड ${ago(d.generatedAt, lang)} बना।`)}
        </Source>
      )}
    </>
  );
}

function Shelters({ board }: { board: Board | null }) {
  const { t, item, lang } = useLang();
  return (
    <section className="card">
      <h2>{t('Shelters that need something, most urgent first', 'जिन शेल्टरों को ज़रूरत है, सबसे ज़रूरी पहले')}</h2>
      <div className="scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('Shelter', 'शेल्टर')}</th>
              <th className="num">{t('Slept here', 'सोए')}</th>
              <th className="num">{t('Tonight', 'आज रात')}</th>
              <th>{t('Not yet found / on the way', 'बाकी / रास्ते में')}</th>
              <th className="num">{t('Urgency', 'ज़रूरत')}</th>
            </tr>
          </thead>
          <tbody>
            {(board?.shelters ?? []).map((s) => (
              <tr key={s.nsCode}>
                <td>
                  <b>{s.name}</b>
                  <br />
                  <span className="muted">
                    NS {s.nsCode}, {s.geoLabel}
                    {s.geoPrecision === 'city' ? ` (${t('location unknown', 'जगह अज्ञात')})` : ''}
                  </span>
                </td>
                <td className="num">
                  {s.lastNightOcc ?? '–'}/{s.capacity}
                  <span className="occ" aria-hidden>
                    <i style={{ width: `${Math.min(100, ((s.lastNightOcc ?? 0) / Math.max(1, s.capacity)) * 100)}%` }} />
                  </span>
                  <br />
                  <span className="muted">{dayMonth(s.lastNightDate, lang)}</span>
                </td>
                <td className="num">
                  <span className="temp">{temp(s.tMinTonight)}</span>
                  <br />
                  <span className="muted">{istClock(s.coldestHour)}</span>
                </td>
                <td>
                  {s.needs.map((n) => (
                    <div key={n.item}>
                      {item(n.item)}: <b>{n.remaining}</b>
                      {n.committed > 0 && <span className="muted"> / {n.committed}</span>}
                      {n.overBy > 0 && <span className="pill wool"> +{n.overBy}</span>}
                    </div>
                  ))}
                </td>
                <td className="num">
                  <span className={`urg${s.urgency >= 0.6 ? ' hot' : ''}`}>{s.urgency.toFixed(2)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Source>
        {t(
          'Urgency = 0.35 shortfall + 0.30 cold (below 10 °C) + 0.15 how soon the coldest hour comes + 0.20 last night’s occupancy. A published heuristic, not a measured outcome.',
          'ज़रूरत = 0.35 कमी + 0.30 ठंड (10 °C से नीचे) + 0.15 सबसे ठंडा घंटा कितनी जल्दी + 0.20 पिछली रात की भीड़। एक घोषित अनुमान, मापा हुआ नतीजा नहीं।',
        )}
      </Source>
    </section>
  );
}

function Bundles({ board }: { board: Board | null }) {
  const { t, item, lang } = useLang();
  const list = board?.bundles ?? [];
  return (
    <section className="card">
      <h2>{t(`On the board: ${list.length} bundles`, `बोर्ड पर: ${list.length} बंडल`)}</h2>
      <div className="scroll">
        <table className="tbl">
          <tbody>
            {list.slice(0, 12).map((bd) => (
              <tr key={bd.bundleId}>
                <td>
                  {Object.entries(bd.items).map(([k, n]) => item(k, n!)).join(', ')}
                  <br />
                  <span className="muted">
                    {bd.bundleId}, {lang === 'hi' ? bd.pointNameHi : bd.pointName}
                  </span>
                </td>
                <td>{bd.destinations[0] ? `${bd.destinations[0].name} (${km(bd.destinations[0].distanceKm)})` : <span className="muted">{t('no shelter needs it', 'किसी को नहीं चाहिए')}</span>}</td>
                <td className="num">
                  <span className={`urg${bd.urgency >= 0.6 ? ' hot' : ''}`}>{bd.urgency.toFixed(2)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Runs() {
  const { t, item } = useLang();
  const { data } = useApiData<{ ok: boolean; runs: RunView[] }>('/runs/active');
  const runs = data?.runs ?? [];
  return (
    <section className="card">
      <h2>{t(`On the road: ${runs.length}`, `रास्ते में: ${runs.length}`)}</h2>
      {runs.length === 0 ? (
        <p className="empty">{t('No active claims.', 'कोई चालू दावा नहीं।')}</p>
      ) : (
        <div className="scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('Volunteer', 'वॉलंटियर')}</th>
                <th>{t('Carrying', 'सामान')}</th>
                <th>{t('To', 'तक')}</th>
                <th>{t('Status', 'स्थिति')}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.runId}>
                  <td>{r.volunteerName}</td>
                  <td>{Object.entries(r.items).map(([k, n]) => item(k, n!)).join(', ')}</td>
                  <td>
                    {r.shelter?.name ?? r.destShelter}
                    {r.offer && <div className="pill wool">{t(`offered ${r.offer.toName}`, `${r.offer.toName} का सुझाव`)}</div>}
                  </td>
                  <td>
                    {r.status === 'CLAIMED' ? (
                      <span className="pill">{t(`claimed, lease to ${istClock(r.leaseExpiresAt)}`, `लिया, ${istClock(r.leaseExpiresAt)} तक`)}</span>
                    ) : (
                      <span className="pill wool">{t(`picked up ${istClock(r.pickedUpAt)}`, `${istClock(r.pickedUpAt)} उठाया`)}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Ledger() {
  const { t, item } = useLang();
  const [it, setIt] = useState<Item | ''>('');
  const { data } = useApiData<{ ok: boolean; events: LedgerEvent[] }>(`/ledger?limit=60${it ? `&item=${it}` : ''}`);
  const where = (loc: string) => {
    const [kind, id] = loc.split(':');
    const names: Record<string, [string, string]> = { donor: ['donor', 'दानदाता'], point: ['point', 'पॉइंट'], reserved: ['held', 'रखा'], transit: ['on the road', 'रास्ते में'], shelter: ['shelter', 'शेल्टर'] };
    const n = names[kind ?? ''];
    return `${n ? t(n[0], n[1]) : kind} ${id ?? ''}`.trim();
  };
  return (
    <section className="card">
      <h2>{t('Ledger', 'खाता')}</h2>
      <p className="muted">{t('Append-only. Every unit moves from one place to another in one of these lines; nothing is edited or deleted.', 'सिर्फ़ जुड़ता है। हर यूनिट इन्हीं पंक्तियों में एक जगह से दूसरी जाती है; कुछ बदला या मिटाया नहीं जाता।')}</p>
      <label className="field" htmlFor="li">
        {t('Item', 'चीज़')}
      </label>
      <select id="li" value={it} onChange={(e) => setIt(e.target.value as Item | '')} style={{ maxWidth: '16rem', marginBottom: '0.75rem' }}>
        <option value="">{t('All items', 'सभी चीज़ें')}</option>
        {ITEMS.map((i) => (
          <option key={i} value={i}>
            {item(i)}
          </option>
        ))}
      </select>
      <div className="scroll" style={{ maxHeight: '28rem' }}>
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('Time', 'समय')}</th>
              <th className="num">{t('Units', 'यूनिट')}</th>
              <th>{t('From', 'से')}</th>
              <th>{t('To', 'तक')}</th>
              <th>{t('Why', 'क्यों')}</th>
              <th>{t('By', 'किसने')}</th>
            </tr>
          </thead>
          <tbody>
            {(data?.events ?? []).map((e) => (
              <tr key={e.eventId}>
                <td>{istClock(e.ts)}</td>
                <td className="num">
                  {e.qty} {item(e.item)}
                </td>
                <td>{e.fromShelter && e.cause === 'reroute' ? `${where(e.from)} (NS ${e.fromShelter})` : where(e.from)}</td>
                <td>{e.toShelter && e.cause === 'reroute' ? `${where(e.to)} (NS ${e.toShelter})` : where(e.to)}</td>
                <td>{e.cause}</td>
                <td className="muted">{e.actor}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Honesty({ board }: { board: Board | null }) {
  const { t, lang } = useLang();
  const src = board?.sources;
  const ing = board?.ingest;
  const rows: [string, string, string, string][] = [
    [
      t('Shelters, capacity, night occupancy', 'शेल्टर, क्षमता, रात की भीड़'),
      t('Real', 'असली'),
      t('DUSIB Shelter Homes Occupancy Report (public page)', 'DUSIB शेल्टर होम्स ऑक्यूपेंसी रिपोर्ट'),
      src
        ? `${t('report', 'रिपोर्ट')} ${src.dusib.sourceUpdatedAt ? `${dayMonth(src.dusib.sourceUpdatedAt, lang)} ${istClock(src.dusib.sourceUpdatedAt)}` : '–'}, ${t('fetched', 'लिया')} ${ago(src.dusib.fetchedAt, lang)}${src.dusib.stale ? ` (${t('stale', 'पुराना')})` : ''}${ing?.dusib && !ing.dusib.ok ? `; ${t('last fetch failed, kept the last good copy', 'पिछली कोशिश विफल, पिछली सही कॉपी रखी')}` : ''}`
        : '–',
    ],
    [t('Tonight’s minimum and coldest hour', 'आज रात का न्यूनतम तापमान'), t('Real forecast', 'असली पूर्वानुमान'), 'Open-Meteo', src ? `${t('fetched', 'लिया')} ${ago(src.forecast.fetchedAt, lang)}` : '–'],
    [t('Shelter locations', 'शेल्टर की जगह'), t('Approximate', 'अनुमानित'), t('Locality names in shelter titles, matched to a gazetteer', 'शेल्टर नाम के इलाके से'), t('DUSIB publishes no coordinates', 'DUSIB निर्देशांक नहीं देता')],
    [t('Collection points, stock, needs, volunteers', 'पॉइंट, स्टॉक, ज़रूरतें, वॉलंटियर'), t('Demo', 'डेमो'), t('Seeded for the replay night', 'रीप्ले रात के लिए'), t('until real NGOs and shelters use it', 'जब तक असली संस्थाएँ इस्तेमाल न करें')],
    [t('Claims, leases, re-routes, ledger, drift', 'दावे, लीज़, नए रास्ते, खाता, अंतर'), t('Real behaviour', 'असली व्यवहार'), t('This system, on the demo data', 'यही सिस्टम, डेमो डेटा पर'), t('live', 'लाइव')],
    [t('FCFS vs urgency comparison (E7)', 'पहले-आओ बनाम ज़रूरत (E7)'), t('Simulation', 'सिमुलेशन'), t('Replay of tonight with stated assumptions', 'घोषित मान्यताओं के साथ'), t('on request', 'माँगने पर')],
  ];
  return (
    <section className="card">
      <h2>{t('What is real here', 'यहाँ क्या असली है')}</h2>
      <div className="scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t('Data', 'डेटा')}</th>
              <th>{t('Status', 'स्थिति')}</th>
              <th>{t('Source', 'स्रोत')}</th>
              <th>{t('Age', 'उम्र')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[0]}>
                {r.map((c, i) => (
                  <td key={i}>{i === 1 ? <b>{c}</b> : c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {src?.dusib.url && (
        <Source>
          <a href={src.dusib.url} target="_blank" rel="noreferrer">
            {t('Open the DUSIB report', 'DUSIB रिपोर्ट खोलें')}
          </a>
        </Source>
      )}
    </section>
  );
}

const TESTS: { id: string; en: string; hi: string; passEn: string; passHi: string }[] = [
  { id: 'E1', en: 'Race on one bundle', hi: 'एक बंडल पर होड़', passEn: 'exactly 1 success, N−1 conflicts, no double claim', passHi: 'ठीक 1 सफल, N−1 टकराव, कोई दोहरा दावा नहीं' },
  { id: 'E2', en: 'Need saturation', hi: 'ज़रूरत भर जाना', passEn: '100 claims vs 10 needed: committed = 10, remaining = 0', passHi: '100 दावे बनाम 10 ज़रूरत: 10 तय, 0 बाकी' },
  { id: 'E3', en: 'Mixed storm', hi: 'मिला-जुला तूफ़ान', passEn: '500 random operations, drift 0 after every batch', passHi: '500 बेतरतीब काम, हर बैच के बाद अंतर 0' },
  { id: 'E4', en: 'Idempotency', hi: 'दोहराव सुरक्षा', passEn: 'one key replayed 5 times, one ledger event', passHi: 'एक कुंजी 5 बार, एक ही खाता पंक्ति' },
  { id: 'E5', en: 'Lease expiry', hi: 'लीज़ खत्म', passEn: '60 s lease released within 70 s; late pickup refused', passHi: '60 सेकंड की लीज़ 70 सेकंड में छूटे; देर से उठाना मना' },
  { id: 'E6', en: 'Re-route latency', hi: 'नए रास्ते की गति', passEn: '30 need cuts, an offer for each, p95 under 3 s', passHi: '30 कटौती, हर एक का सुझाव, p95 3 सेकंड से कम' },
];

function Proof() {
  const { t, lang } = useLang();
  const { data, reload } = useApiData<{ ok: boolean; proofs: ProofStatus[] }>('/proof');
  const latency = useApiData<{ ok: boolean; latency: { count: number; p50: number | null; p95: number | null; max: number | null } }>('/latency');
  const [cmp, setCmp] = useState<PolicyComparison | null>(null);
  const [cmpBusy, setCmpBusy] = useState(false);
  useLiveMessage((m) => {
    if (m.type === 'proof') reload();
  });
  // Poll while a test runs, in case the socket is down.
  const running = data?.proofs.some((p) => p.status === 'running' || p.status === 'queued');
  useEffect(() => {
    if (!running) return;
    const id = setInterval(reload, 1500);
    return () => clearInterval(id);
  }, [running, reload]);

  async function run(test: string, n?: number) {
    await api('POST', `/proof/${test}`, n ? { n } : {});
    reload();
  }

  const byId = new Map((data?.proofs ?? []).map((p) => [p.test, p]));
  return (
    <section className="card">
      <h2>{t('Proof: the evaluation tests, run on demand', 'सबूत: जाँच टेस्ट, माँगने पर')}</h2>
      <p className="muted">
        {t(
          'Each test builds its own hidden test shelters and bundles, runs through the same commands the app uses, and reports what it measured.',
          'हर टेस्ट अपने छिपे टेस्ट शेल्टर और बंडल बनाता है, ऐप वाले ही कमांड चलाता है, और जो मापा वह बताता है।',
        )}
      </p>
      <div className="proof-grid">
        {TESTS.map((tc) => {
          const p = byId.get(tc.id);
          const res = p?.result;
          const isRunning = p?.status === 'running' || p?.status === 'queued';
          const cls = isRunning ? 'proof running' : res ? (res.pass ? 'proof pass' : 'proof fail') : 'proof';
          return (
            <div key={tc.id} className={cls}>
              <h3>
                {tc.id}: {t(tc.en, tc.hi)}
              </h3>
              <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
                {t(`Pass: ${tc.passEn}`, `पास: ${tc.passHi}`)}
              </p>
              {res && (
                <>
                  <span className={`pill ${res.pass ? 'leaf' : 'danger'}`}>{res.pass ? t('Passed', 'पास') : t('Failed', 'फ़ेल')}</span>{' '}
                  <span className="muted" style={{ fontSize: 'var(--step--1)' }}>
                    {res.backend === 'dynamodb' ? 'DynamoDB' : t('in-memory store (local)', 'लोकल मेमोरी स्टोर')}, {(res.durationMs / 1000).toFixed(1)} s, {ago(res.finishedAt, lang)}
                  </span>
                  <dl>
                    {Object.entries(res.metrics).map(([k, v]) => (
                      <div key={k} style={{ display: 'contents' }}>
                        <dt>{k}</dt>
                        <dd>{v === null ? '–' : String(v)}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}
              {p?.status === 'error' && <p className="notice lost">{p.error}</p>}
              <div className="actions" style={{ marginTop: '0.5rem' }}>
                {p?.status === 'running' || p?.status === 'queued' ? (
                  <span className="chip limey">
                    <Bolt size={14} />
                    {tc.id === 'E5' ? t('Running (about 70 s)…', 'चल रहा है (लगभग 70 सेकंड)…') : t('Running…', 'चल रहा है…')}
                  </span>
                ) : tc.id === 'E1' ? (
                  <>
                    <button className="btn small" type="button" onClick={() => void run('E1', 50)}>
                      {t('Run with 50', '50 से चलाएँ')}
                    </button>
                    <button className="btn small quiet" type="button" onClick={() => void run('E1', 200)}>
                      {t('Run with 200', '200 से चलाएँ')}
                    </button>
                  </>
                ) : (
                  <button className="btn small" type="button" onClick={() => void run(tc.id)}>
                    {t(`Run ${tc.id}`, `${tc.id} चलाएँ`)}
                  </button>
                )}
              </div>
            </div>
          );
        })}
        <div className="proof wide">
          <h3>{t('E7: Urgency vs first come, first served', 'E7: ज़रूरत बनाम पहले आओ')}</h3>
          <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
            {t('A simulation of tonight on the same seeded stock. Labelled as a simulation; it is not a measured outcome.', 'इसी स्टॉक पर आज रात का सिमुलेशन। यह मापा हुआ नतीजा नहीं है।')}
          </p>
          {cmp && (
            <table className="tbl">
              <thead>
                <tr>
                  <th />
                  <th className="num">FCFS</th>
                  <th className="num">{t('Urgency', 'ज़रूरत')}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{t('Units delivered', 'यूनिट पहुँचे')}</td>
                  <td className="num">{cmp.fcfs.unitsDelivered}</td>
                  <td className="num">{cmp.urgency.unitsDelivered}</td>
                </tr>
                <tr>
                  <td>{t('Before the coldest hour', 'सबसे ठंडे घंटे से पहले')}</td>
                  <td className="num">{cmp.fcfs.unitsBeforeColdest}</td>
                  <td className="num">{cmp.urgency.unitsBeforeColdest}</td>
                </tr>
                <tr>
                  <td>{t('Urgent shelters’ need met in time', 'ज़रूरी शेल्टरों की ज़रूरत समय पर')}</td>
                  <td className="num">{cmp.fcfs.urgentMetPct}%</td>
                  <td className="num">
                    <b>{cmp.urgency.urgentMetPct}%</b>
                  </td>
                </tr>
              </tbody>
            </table>
          )}
          {cmp && cmp.sweep.length > 0 && (
            <>
              <h3 style={{ marginTop: '1rem' }}>{t('Where the choice matters', 'फ़र्क कहाँ पड़ता है')}</h3>
              <p className="muted" style={{ fontSize: 'var(--step--1)' }}>
                {t(
                  'The same night with fewer volunteers or a later start. Share of urgent shelters’ need met before their coldest hour.',
                  'वही रात, कम वॉलंटियर या देर से शुरुआत। ज़रूरी शेल्टरों की ज़रूरत का कितना हिस्सा सबसे ठंडे घंटे से पहले पहुँचा।',
                )}
              </p>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t('Volunteers', 'वॉलंटियर')}</th>
                    <th className="num">FCFS</th>
                    <th className="num">{t('Urgency', 'ज़रूरत')}</th>
                  </tr>
                </thead>
                <tbody>
                  {cmp.sweep.map((r) => (
                    <tr key={`${r.startIst}-${r.volunteers}`}>
                      <td>{t(`${r.volunteers} from ${r.startIst}`, `${r.volunteers}, ${r.startIst} से`)}</td>
                      <td className="num">{r.fcfsUrgentMetPct}%</td>
                      <td className="num">{r.urgencyUrgentMetPct > r.fcfsUrgentMetPct ? <b>{r.urgencyUrgentMetPct}%</b> : `${r.urgencyUrgentMetPct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {cmp && (
            <p className="source">
              {cmp.label}. {t('Urgent', 'ज़रूरी')}: {cmp.urgentDefinition}. {Object.entries(cmp.assumptions).map(([k, v]) => `${k}: ${v}`).join('; ')}.
            </p>
          )}
          <div className="actions" style={{ marginTop: '0.5rem' }}>
            <button
              className="btn small"
              type="button"
              disabled={cmpBusy}
              onClick={async () => {
                setCmpBusy(true);
                const r = await api('POST', '/replay/policy', {});
                setCmpBusy(false);
                if (r.body.ok) setCmp(r.body.comparison);
              }}
            >
              {t('Run the comparison', 'तुलना चलाएँ')}
            </button>
          </div>
        </div>
      </div>
      {latency.data && latency.data.latency.count > 0 && (
        <Source>
          {t('Re-route latency, need change to offer pushed', 'नया रास्ता: ज़रूरत बदलने से सुझाव भेजने तक')}: p50 {latency.data.latency.p50} ms, p95 {latency.data.latency.p95} ms, max {latency.data.latency.max} ms ({latency.data.latency.count}{' '}
          {t('samples', 'नमूने')}).
        </Source>
      )}
    </section>
  );
}
