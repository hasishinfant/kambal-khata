'use client';

import { type Bilingual, type Item, ITEMS, type PointView } from '@kk/core';
import { useEffect, useState } from 'react';
import { Shell, Source } from '../../components/Shell';
import { api, newIdempotencyKey } from '../../lib/api';
import { istClock } from '../../lib/format';
import { useLang } from '../../lib/i18n';
import { useApiData } from '../../lib/live';

export default function PointPage() {
  return <Shell need="coordinator">{() => <Point />}</Shell>;
}

function Point() {
  const { t, b, lang, item } = useLang();
  const { data, reload } = useApiData<{ ok: boolean; points: PointView[] }>('/points');
  const [pid, setPid] = useState<string>('P1');
  const [msg, setMsg] = useState<{ ok: boolean; message: Bilingual } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState<{ item: Item; qty: string; size: string }>({ item: 'blanket', qty: '', size: '10' });

  useEffect(() => {
    const saved = window.localStorage.getItem('kk.point');
    if (saved) setPid(saved);
  }, []);

  const points = (data?.points ?? []).slice().sort((a, b2) => a.pointId.localeCompare(b2.pointId));
  const p = points.find((x) => x.pointId === pid) ?? points[0];

  async function handOver(runId: string) {
    setBusy(runId);
    const r = await api('POST', `/runs/${runId}/pickup`, {});
    setBusy(null);
    setMsg({ ok: r.body.ok, message: r.body.ok ? { en: 'Handed over. The volunteer is on the way.', hi: 'सौंप दिया। वॉलंटियर रास्ते में है।' } : r.body.message! });
    reload();
  }

  async function intake() {
    if (!p) return;
    setBusy('intake');
    const r = await api('POST', `/points/${p.pointId}/donations`, { item: form.item, qty: Number(form.qty), bundleSize: Number(form.size), idempotencyKey: newIdempotencyKey() });
    setBusy(null);
    setMsg({ ok: r.body.ok, message: r.body.message! });
    if (r.body.ok) setForm({ ...form, qty: '' });
    reload();
  }

  return (
    <>
      <section className="card">
        <label className="field" htmlFor="pt">
          {t('Collection point', 'कलेक्शन पॉइंट')}
        </label>
        <select
          id="pt"
          value={p?.pointId ?? pid}
          onChange={(e) => {
            setPid(e.target.value);
            window.localStorage.setItem('kk.point', e.target.value);
          }}
        >
          {points.map((x) => (
            <option key={x.pointId} value={x.pointId}>
              {lang === 'hi' ? x.nameHi : x.name}
            </option>
          ))}
        </select>
        <Source>{t('Demo collection point (seeded for the replay night).', 'डेमो कलेक्शन पॉइंट (रीप्ले रात के लिए)।')}</Source>
      </section>

      {msg && (
        <p className={`notice ${msg.ok ? 'won' : 'lost'}`} role="status">
          {b(msg.message)}
        </p>
      )}

      {p && (
        <section className="card">
          <h1>{lang === 'hi' ? p.nameHi : p.name}</h1>
          <div className="stock">
            {p.stock.map((s) => (
              <div key={s.item}>
                <div className="muted">{item(s.item)}</div>
                <div className="big">{s.available}</div>
                <div className="muted">{t('ready to go', 'जाने को तैयार')}</div>
                <div style={{ marginTop: '0.4rem', fontSize: 'var(--step--1)' }}>
                  {t(`${s.reserved} held for volunteers`, `${s.reserved} वॉलंटियरों के लिए रखे`)}
                  <br />
                  {t(`${s.donated} received in all`, `कुल ${s.donated} मिले`)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {p && (
        <section className="card">
          <h2>{t('Waiting to be collected', 'उठाए जाने का इंतज़ार')}</h2>
          {p.reservedBundles.length === 0 ? (
            <p className="empty">{t('No volunteer is on the way to this point right now.', 'अभी कोई वॉलंटियर इस पॉइंट पर नहीं आ रहा।')}</p>
          ) : (
            <ul className="rows">
              {p.reservedBundles.map((bd) => (
                <li key={bd.bundleId} className="bundle-head">
                  <span>
                    <b>{bd.run?.volunteerName ?? bd.claimedBy}</b> {t('for', 'के लिए')} {Object.entries(bd.items).map(([k, n]) => item(k, n!)).join(', ')}
                    <br />
                    <span className="muted">
                      {bd.bundleId}, {t('to', 'तक')} NS {bd.run?.destShelter ?? bd.destShelter}, {t(`held until ${istClock(bd.run?.leaseExpiresAt)}`, `${istClock(bd.run?.leaseExpiresAt)} तक रखा`)}
                    </span>
                  </span>
                  {bd.run && (
                    <button className="btn" type="button" disabled={busy === bd.run.runId} onClick={() => handOver(bd.run!.runId)}>
                      {t('Handed over', 'सौंप दिया')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Source>{t(`${p.availableBundles} bundles on the board from this point.`, `इस पॉइंट से ${p.availableBundles} बंडल बोर्ड पर हैं।`)}</Source>
        </section>
      )}

      {p && (
        <section className="card">
          <h2>{t('Record a donation', 'दान दर्ज करें')}</h2>
          <div style={{ display: 'grid', gap: '0.75rem', gridTemplateColumns: 'repeat(auto-fit, minmax(9rem, 1fr))' }}>
            <div>
              <label className="field" htmlFor="it">
                {t('Item', 'चीज़')}
              </label>
              <select id="it" value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value as Item })}>
                {ITEMS.map((i) => (
                  <option key={i} value={i}>
                    {item(i)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field" htmlFor="qty">
                {t('How many', 'कितने')}
              </label>
              <input id="qty" type="number" inputMode="numeric" min={1} value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
            </div>
            <div>
              <label className="field" htmlFor="size">
                {t('Per bundle', 'हर बंडल में')}
              </label>
              <input id="size" type="number" inputMode="numeric" min={1} value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })} />
            </div>
          </div>
          <div className="actions">
            <button className="btn block" type="button" disabled={busy === 'intake' || !(Number(form.qty) > 0) || !(Number(form.size) > 0)} onClick={intake}>
              {t('Record donation', 'दान दर्ज करें')}
            </button>
          </div>
        </section>
      )}
    </>
  );
}
