'use client';

import { type Actor, type Bilingual, type Item, ITEMS, type NeedView, type ParseResult } from '@kk/core';
import { useEffect, useState } from 'react';
import { ArrowRight, Bed, Snow } from '../../components/Icons';
import { Shell, Source } from '../../components/Shell';
import { api } from '../../lib/api';
import { ago, dayMonth, istClock, temp } from '../../lib/format';
import { useLang } from '../../lib/i18n';
import { useApiData } from '../../lib/live';

interface ShelterDetail {
  nsCode: string;
  name: string;
  type: string;
  capacity: number;
  lastNightOcc: number | null;
  lastNightDate: string | null;
  tMinTonight: number | null;
  coldestHour: string | null;
  forecastFetchedAt: string | null;
  fetchedAt: string;
  sourceUpdatedAt: string | null;
  geoPrecision: string;
  needs: NeedView[];
  incoming: { runId: string; volunteerName: string; items: Record<string, number>; status: string; claimedAt: string; pickedUpAt: string | null; hasOffer: boolean }[];
}

const EXAMPLES = ['aaj raat 20 kambal aur 10 bachchon ki jacket chahiye', 'ab sirf 5 kambal chahiye', 'आज रात 15 रजाई और 10 मोज़े चाहिए'];

export default function DeskPage() {
  return <Shell need="desk">{(actor) => <Desk actor={actor} />}</Shell>;
}

function Desk({ actor }: { actor: Actor }) {
  const { t } = useLang();
  const [ns, setNs] = useState<string | null>(actor.nsCode ?? null);
  const list = useApiData<{ ok: boolean; shelters: { nsCode: string; name: string; capacity: number; lastNightOcc: number | null }[] }>(actor.nsCode ? null : '/shelters');

  useEffect(() => {
    if (!actor.nsCode && !ns) setNs(window.localStorage.getItem('kk.desk.ns') ?? '011');
  }, [actor.nsCode, ns]);

  return (
    <>
      {!actor.nsCode && (
        <section className="card">
          <label className="field" htmlFor="ns">
            {t('Which shelter are you at?', 'आप किस शेल्टर पर हैं?')}
          </label>
          <select
            id="ns"
            value={ns ?? ''}
            onChange={(e) => {
              setNs(e.target.value);
              window.localStorage.setItem('kk.desk.ns', e.target.value);
            }}
          >
            {(list.data?.shelters ?? []).map((s) => (
              <option key={s.nsCode} value={s.nsCode}>
                NS {s.nsCode}: {s.name}
              </option>
            ))}
          </select>
        </section>
      )}
      {ns && <ShelterDesk ns={ns} />}
    </>
  );
}

function ShelterDesk({ ns }: { ns: string }) {
  const { t, b, lang, item } = useLang();
  const { data, reload } = useApiData<{ ok: boolean; shelter: ShelterDetail }>(`/shelters/${ns}`);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<Record<Item, string> | null>(null);
  const [parsed, setParsed] = useState<{ parse: ParseResult; proposal: ParseResult | null } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: Bilingual } | null>(null);
  const [busy, setBusy] = useState(false);
  const s = data?.shelter;
  const stop = lang === 'hi' ? '।' : '.';

  useEffect(() => {
    setDraft(null);
    setParsed(null);
    setResult(null);
  }, [ns]);

  const outstanding = (i: Item) => {
    const n = s?.needs.find((x) => x.item === i);
    return n ? n.requested - n.delivered : 0;
  };

  function openTable(from: ParseResult | null) {
    const d = {} as Record<Item, string>;
    for (const i of ITEMS) {
      const v = from?.items[i];
      d[i] = v !== undefined ? String(v) : from?.missingQty.includes(i) ? '' : String(outstanding(i));
    }
    setDraft(d);
  }

  async function read() {
    if (!text.trim()) return;
    setBusy(true);
    setResult(null);
    const r = await api('POST', '/needs/parse', { text });
    setBusy(false);
    if (!r.body.ok) return setResult({ ok: false, message: r.body.message! });
    setParsed({ parse: r.body.parse, proposal: r.body.proposal });
    openTable(r.body.parse);
  }

  async function save() {
    if (!draft) return;
    // Send only rows the caretaker changed (a new item with 0 is not a change).
    const changed: Record<string, number> = {};
    for (const i of ITEMS) {
      if (draft[i] === '') continue;
      const v = Number(draft[i]);
      if (v !== outstanding(i)) changed[i] = v;
    }
    if (Object.keys(changed).length === 0) return setResult({ ok: true, message: { en: 'Nothing changed.', hi: 'कुछ नहीं बदला।' } });
    setBusy(true);
    const r = await api('PUT', `/shelters/${ns}/needs`, { items: changed, text: text || undefined });
    setBusy(false);
    setResult({ ok: r.body.ok, message: r.body.message! });
    if (r.body.ok) {
      setDraft(null);
      setParsed(null);
      setText('');
      reload();
    }
  }

  const missing = draft ? ITEMS.filter((i) => draft[i] === '') : [];
  const proposalDiffers =
    parsed?.proposal && JSON.stringify(Object.entries(parsed.proposal.items).sort()) !== JSON.stringify(Object.entries(parsed.parse.items).sort());

  return (
    <>
      {s && (
        <section className="card ink">
          <div className="chips-row">
            <span className="chip limey">NS {s.nsCode}</span>
            <span className="chip">{s.type}</span>
          </div>
          <h1 style={{ marginTop: '1rem' }}>{s.name}</h1>
          <div className="tiles">
            <div className="tile glow">
              <span className="label">
                <Snow size={16} /> {t('Tonight', 'आज रात')}
              </span>
              <span className="value">
                {s.tMinTonight == null ? '–' : s.tMinTonight.toFixed(1)}
                <small>°C</small>
              </span>
              <span className="foot">{s.coldestHour ? t(`coldest at ${istClock(s.coldestHour)}`, `${istClock(s.coldestHour)} बजे सबसे ठंडा`) : '\u00a0'}</span>
            </div>
            <div className="tile">
              <span className="label">
                <Bed size={16} /> {t('Slept here', 'यहाँ सोए')}
              </span>
              <span className="value">
                {s.lastNightOcc ?? '–'}
                <small>/{s.capacity}</small>
              </span>
              <div className="meter" aria-hidden>
                <i style={{ width: `${Math.min(100, ((s.lastNightOcc ?? 0) / Math.max(1, s.capacity)) * 100)}%` }} />
              </div>
              <span className="foot">
                {s.lastNightOcc == null ? t('no count in the latest DUSIB report', 'ताज़ा DUSIB रिपोर्ट में गिनती नहीं') : t(`night of ${dayMonth(s.lastNightDate, lang)}`, `${dayMonth(s.lastNightDate, lang)} की रात`)}
              </span>
            </div>
          </div>
          <Source>
            DUSIB {t('occupancy report', 'भीड़ रिपोर्ट')}, {t('fetched', 'ली गई')} {ago(s.fetchedAt, lang)}{stop} Open-Meteo {t('forecast', 'मौसम')}, {ago(s.forecastFetchedAt, lang)}
            {stop}
          </Source>
        </section>
      )}

      <section className="card">
        <h2>{t('What do you still need tonight?', 'आज रात और क्या चाहिए?')}</h2>
        <p className="muted">{t('Count what is already on the way too. Write it as you would say it, in Hindi or English.', 'जो रास्ते में है वह भी गिनें। जैसे बोलते हैं वैसे लिखें, हिंदी या अंग्रेज़ी में।')}</p>
        <label className="field" htmlFor="need-text">
          {t('Your note', 'आपका नोट')}
        </label>
        <textarea id="need-text" value={text} onChange={(e) => setText(e.target.value)} placeholder="aaj raat 20 kambal chahiye" />
        <div className="chips" aria-label={t('Examples', 'उदाहरण')}>
          {EXAMPLES.map((ex) => (
            <button key={ex} type="button" onClick={() => setText(ex)}>
              {ex}
            </button>
          ))}
        </div>
        <div className="actions">
          <button className="btn" type="button" disabled={busy || !text.trim()} onClick={read}>
            {t('Read my note', 'मेरा नोट पढ़ो')}
            <span className="go">
              <ArrowRight />
            </span>
          </button>
          <button className="btn quiet" type="button" onClick={() => openTable(null)}>
            {t('Type numbers instead', 'सीधे संख्या लिखें')}
          </button>
        </div>
      </section>

      {draft && (
        <section className="card">
          <h2>{t('Check before saving', 'सेव करने से पहले देखें')}</h2>
          <p className="muted">{t('Nothing is saved until you press Save. Fix any number that is wrong.', 'सेव दबाने तक कुछ नहीं बदलेगा। जो संख्या गलत हो उसे ठीक करें।')}</p>
          {proposalDiffers && (
            <p className="notice wait">
              {t('The language model read your note differently:', 'भाषा मॉडल ने नोट अलग पढ़ा:')} {Object.entries(parsed!.proposal!.items).map(([k, v]) => item(k, v!)).join(', ')}.{' '}
              <button className="link" type="button" onClick={() => openTable(parsed!.proposal)}>
                {t('Use that reading', 'वही इस्तेमाल करें')}
              </button>
            </p>
          )}
          <ul className="rows">
            {ITEMS.map((i) => (
              <li key={i} className="bundle-head">
                <label htmlFor={`q-${i}`}>
                  <b>{item(i)}</b>
                  {draft[i] === '' && <span className="pill danger"> {t('type a number', 'संख्या लिखें')}</span>}
                  {draft[i] !== '' && Number(draft[i]) !== outstanding(i) && (
                    <span className="muted"> {t(`was ${outstanding(i)}`, `पहले ${outstanding(i)}`)}</span>
                  )}
                </label>
                <span className="stepper">
                  <button type="button" aria-label={t(`Fewer ${item(i)}`, `${item(i)} कम`)} onClick={() => setDraft({ ...draft, [i]: String(Math.max(0, Number(draft[i] || 0) - 1)) })}>
                    −
                  </button>
                  <input
                    id={`q-${i}`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={5000}
                    value={draft[i]}
                    onChange={(e) => setDraft({ ...draft, [i]: e.target.value.replace(/[^0-9]/g, '') })}
                  />
                  <button type="button" aria-label={t(`More ${item(i)}`, `${item(i)} ज़्यादा`)} onClick={() => setDraft({ ...draft, [i]: String(Math.min(5000, Number(draft[i] || 0) + 1)) })}>
                    +
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button className="btn block" type="button" disabled={busy || missing.length > 0} onClick={save}>
              {t('Save for tonight', 'आज रात के लिए सेव करें')}
            </button>
            <button className="link" type="button" onClick={() => setDraft(null)}>
              {t('Cancel', 'रद्द करें')}
            </button>
          </div>
        </section>
      )}

      {result && (
        <p className={`notice ${result.ok ? 'won' : 'lost'}`} role="status">
          {b(result.message)}
        </p>
      )}

      {s && (
        <section className="card">
          <h2>{t('Tonight’s account', 'आज रात का हिसाब')}</h2>
          {s.needs.length === 0 ? (
            <p className="empty">{t('No needs posted yet. Write a note above.', 'अभी कोई ज़रूरत नहीं डाली। ऊपर नोट लिखें।')}</p>
          ) : (
            <div className="scroll">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t('Item', 'चीज़')}</th>
                    <th className="num">{t('Still needed', 'अभी चाहिए')}</th>
                    <th className="num">{t('On the way', 'रास्ते में')}</th>
                    <th className="num">{t('Delivered', 'पहुँचे')}</th>
                    <th className="num">{t('Not yet found', 'अभी बाकी')}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.needs.map((n) => (
                    <tr key={n.item} className={n.overBy > 0 ? 'over' : undefined}>
                      <td>
                        {item(n.item)}
                        {n.overBy > 0 && <span className="muted"> {t(`${n.overBy} extra on the way are being offered elsewhere`, `रास्ते के ${n.overBy} ज़्यादा कहीं और भेजे जा रहे हैं`)}</span>}
                      </td>
                      <td className="num">{n.requested - n.delivered}</td>
                      <td className="num">{n.committed}</td>
                      <td className="num">{n.delivered}</td>
                      <td className="num">
                        <b>{n.remaining}</b>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {s.needs[0] && <Source>{t(`Last changed ${ago(s.needs.map((n) => n.updatedAt).sort().at(-1), lang)}.`, `आखिरी बदलाव ${ago(s.needs.map((n) => n.updatedAt).sort().at(-1), lang)}।`)}</Source>}
          {s.incoming.length > 0 && (
            <>
              <h3 style={{ marginTop: '1rem' }}>{t('Coming to you', 'आपके पास आ रहे हैं')}</h3>
              <ul className="trips">
                {s.incoming.map((r) => (
                  <li key={r.runId}>
                    <span className={`dot${r.status === 'PICKED_UP' ? ' on' : ''}`} aria-hidden />
                    <span className="what">
                      <b>{r.volunteerName}</b>: {Object.entries(r.items).map(([k, n]) => item(k, n)).join(', ')}
                      <small>
                        {r.status === 'PICKED_UP' ? t(`on the road since ${istClock(r.pickedUpAt)}`, `${istClock(r.pickedUpAt)} से रास्ते में`) : t(`claimed ${istClock(r.claimedAt)}`, `${istClock(r.claimedAt)} पर लिया`)}
                        {r.hasOffer ? ` · ${t('offered another shelter', 'दूसरे शेल्टर का सुझाव')}` : ''}
                      </small>
                    </span>
                    <span className={`pill ${r.status === 'PICKED_UP' ? 'lime' : ''}`}>{r.status === 'PICKED_UP' ? t('On the road', 'रास्ते में') : t('Claimed', 'लिया')}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  );
}
