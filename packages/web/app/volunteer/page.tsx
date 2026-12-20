'use client';

import type { AlternativeBundle, Bilingual, BoardView, BundleRow, Destination, Item, ItemQty, RunView, ShelterRow } from '@kk/core';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bed, Check, Clock, Cross, Package, Snow } from '../../components/Icons';
import { Sheet, Shell, Source } from '../../components/Shell';
import { SlideToConfirm } from '../../components/Slide';
import { api, newIdempotencyKey } from '../../lib/api';
import { ago, countdown, dayMonth, istClock, km, temp } from '../../lib/format';
import { useLang } from '../../lib/i18n';
import { useApiData, useLiveMessage } from '../../lib/live';

type Board = BoardView & { ok: boolean };
type Mine = { ok: boolean; active: RunView | null; recent: RunView[] };
type Notice = { kind: 'won' | 'lost' | 'wait'; message: Bilingual; alternatives?: AlternativeBundle[]; suggestion?: { bundleId: string; dest: Destination } | null };

export default function VolunteerPage() {
  return <Shell need="volunteer">{() => <Volunteer />}</Shell>;
}

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function Items({ items }: { items: ItemQty }) {
  const { item } = useLang();
  return <>{Object.entries(items).map(([k, n], i) => <span key={k}>{i > 0 ? ', ' : ''}{item(k as Item, n!)}</span>)}</>;
}

const pct = (n: number | null | undefined, of: number) => Math.max(0, Math.min(100, ((n ?? 0) / Math.max(1, of)) * 100));

/** The ranking, spelled out: what makes this shelter the right place for this bundle. */
function WhyHere({ d }: { d: Destination }) {
  const { t } = useLang();
  const hours = d.coldestHour ? Math.max(0, (Date.parse(d.coldestHour) - Date.now()) / 3_600_000) : null;
  return (
    <ul className="why" aria-label={t('Why this shelter', 'यही शेल्टर क्यों')}>
      <li>{t(`Needs ${d.needLeft} of ${d.needAsked} asked`, `${d.needAsked} में से ${d.needLeft} चाहिए`)}</li>
      {d.lastNightOcc != null && d.capacity > 0 && <li>{t(`${Math.round((d.lastNightOcc / d.capacity) * 100)}% full last night`, `पिछली रात ${Math.round((d.lastNightOcc / d.capacity) * 100)}% भरा`)}</li>}
      {hours != null && <li>{hours < 1 ? t('Coldest hour is now', 'सबसे ठंडा समय अभी') : t(`Coldest hour in ${Math.round(hours)} h`, `सबसे ठंडा समय ${Math.round(hours)} घंटे में`)}</li>}
    </ul>
  );
}

/** The two tiles every destination gets: how cold tonight, how full last night. */
function ShelterTiles({ tMin, coldestHour, shelter, hero }: { tMin: number | null | undefined; coldestHour: string | null | undefined; shelter: ShelterRow | undefined; hero: boolean }) {
  const { t, lang } = useLang();
  return (
    <div className="tiles">
      <div className={hero ? 'tile glow' : 'tile'}>
        <span className="label">
          <Snow size={16} /> {t('Tonight', 'आज रात')}
        </span>
        <span className="value">
          {tMin == null ? '–' : tMin.toFixed(1)}
          <small>°C</small>
        </span>
        <span className="foot">{coldestHour ? t(`coldest at ${istClock(coldestHour)}`, `${istClock(coldestHour)} सबसे ठंडा`) : '\u00a0'}</span>
      </div>
      <div className="tile">
        <span className="label">
          <Bed size={16} /> {t('Slept here', 'यहाँ सोए')}
        </span>
        <span className="value">
          {shelter?.lastNightOcc ?? '–'}
          <small>/{shelter?.capacity ?? '–'}</small>
        </span>
        <div className="meter" aria-hidden>
          <i style={{ width: `${pct(shelter?.lastNightOcc, shelter?.capacity ?? 1)}%` }} />
        </div>
        <span className="foot">{shelter?.lastNightDate ? t(`night of ${dayMonth(shelter.lastNightDate, lang)}`, `${dayMonth(shelter.lastNightDate, lang)} की रात`) : '\u00a0'}</span>
      </div>
    </div>
  );
}

function Volunteer() {
  const { t } = useLang();
  const board = useApiData<Board>('/board');
  const mine = useApiData<Mine>('/runs/mine');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [delivered, setDelivered] = useState<RunView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useLiveMessage((m) => {
    if (m.type === 'lease-expired') {
      setNotice({ kind: 'lost', message: m.message });
      mine.reload();
    }
    if (m.type === 'reroute-offer') mine.reload();
  });

  const shelters = useMemo(() => new Map((board.data?.shelters ?? []).map((s) => [s.nsCode, s])), [board.data]);

  async function claim(bundleId: string, nsCode: string) {
    setBusy(bundleId);
    setNotice(null);
    // One key per tap: retries of this tap (network drops) reuse it, so it can only apply once.
    const r = await api('POST', `/bundles/${encodeURIComponent(bundleId)}/claim`, { nsCode, idempotencyKey: newIdempotencyKey() });
    setBusy(null);
    if (r.body.ok) {
      setNotice({ kind: 'won', message: r.body.message! });
      setDelivered(null);
    } else if (r.body.code === 'NEED_FILLED' && r.body.suggestion) {
      setNotice({ kind: 'wait', message: r.body.message!, suggestion: { bundleId, dest: r.body.suggestion } });
    } else {
      setNotice({ kind: 'lost', message: r.body.message ?? { en: 'Could not claim.', hi: 'दावा नहीं हो सका।' }, alternatives: r.body.alternatives });
    }
    mine.reload();
    board.reload();
  }

  const active = mine.data?.active ?? null;

  return (
    <>
      {notice && <NoticeBox notice={notice} onClaim={claim} busy={busy} shelters={shelters} onClose={() => setNotice(null)} />}
      {active ? (
        <ActiveRun
          run={active}
          shelters={shelters}
          onDelivered={(run) => {
            setDelivered(run);
            setNotice(null);
          }}
          onChanged={() => {
            mine.reload();
            board.reload();
          }}
          setNotice={setNotice}
        />
      ) : delivered ? (
        <section className="card glow delivered-hero" aria-live="polite">
          <div className="seal">
            <Check size={44} />
          </div>
          <h1>{t('Delivered', 'पहुँचा दिया')}</h1>
          <p>
            <Items items={delivered.items} /> {t('handed in at', 'दिए गए')} <b>{delivered.shelter?.name ?? delivered.destShelter}</b> {t('at', 'समय')} {istClock(delivered.deliveredAt)}.
          </p>
          <p className="muted">{t('The ledger now shows these units as delivered. Shukriya!', 'खाते में ये यूनिट अब पहुँचाए गए दिख रहे हैं। शुक्रिया!')}</p>
          <button className="btn block" type="button" onClick={() => setDelivered(null)}>
            {t('Find another bundle', 'अगला बंडल देखें')}
            <span className="go">
              <ArrowRight />
            </span>
          </button>
        </section>
      ) : (
        <BundleList board={board.data} loading={!board.data} onClaim={claim} busy={busy} shelters={shelters} />
      )}
      <Recent runs={mine.data?.recent ?? []} />
    </>
  );
}

function NoticeBox({ notice, onClaim, busy, shelters, onClose }: { notice: Notice; onClaim: (b: string, ns: string) => void; busy: string | null; shelters: Map<string, ShelterRow>; onClose: () => void }) {
  const { t, b } = useLang();
  const seal: Record<Notice['kind'], ReactNode> = { won: <Check size={24} />, lost: <Cross size={22} />, wait: <Clock size={22} /> };
  return (
    <div className={`notice ${notice.kind}`} role="status" aria-live="polite">
      <div className="stamp">
        <span className="seal">{seal[notice.kind]}</span>
        <span>{b(notice.message)}</span>
      </div>
      {notice.alternatives?.length ? (
        <>
          <p className="muted" style={{ margin: '0.5rem 0 0' }}>
            {t('Close by, still waiting:', 'पास में, अभी बाकी:')}
          </p>
          <ul className="rows">
            {notice.alternatives.map((a) => (
              <li key={a.bundleId} className="bundle-head">
                <span>
                  <b>
                    <Items items={a.items} />
                  </b>
                  <br />
                  <span className="muted">
                    {a.pointName}, {km(a.distanceKm)}
                  </span>
                </span>
                {a.bestShelter && (
                  <button className="btn small" type="button" disabled={busy === a.bundleId} onClick={() => onClaim(a.bundleId, a.bestShelter!)}>
                    {t('Claim', 'ले लो')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {notice.suggestion && (
        <div className="actions">
          <button className="btn" type="button" disabled={busy === notice.suggestion.bundleId} onClick={() => onClaim(notice.suggestion!.bundleId, notice.suggestion!.dest.nsCode)}>
            {t(`Take it to ${notice.suggestion.dest.name}`, `${notice.suggestion.dest.name} ले जाएँ`)}
          </button>
          {shelters.get(notice.suggestion.dest.nsCode) && <span className="chip flat temp">{temp(notice.suggestion.dest.tMinTonight)}</span>}
        </div>
      )}
      <button className="link" type="button" onClick={onClose}>
        {t('Dismiss', 'हटाएँ')}
      </button>
    </div>
  );
}

function BundleList({ board, loading, onClaim, busy, shelters }: { board: Board | null; loading: boolean; onClaim: (b: string, ns: string) => void; busy: string | null; shelters: Map<string, ShelterRow> }) {
  const { t, lang } = useLang();
  const bundles = (board?.bundles ?? []).filter((x) => x.destinations.length > 0).slice(0, 15);
  return (
    <>
      <div className="section-title">
        <div>
          <h1>{t('Bundles waiting tonight', 'आज रात के बंडल')}</h1>
          <p className="muted">{t('Most urgent first: colder, fuller shelters that still need these items.', 'सबसे ज़रूरी पहले: ठंडे, भरे हुए शेल्टर जिन्हें अभी ये चीज़ें चाहिए।')}</p>
        </div>
        {!loading && (
          <span className="chip dark">
            <Package size={16} /> {bundles.length}
          </span>
        )}
      </div>
      {loading && <p className="empty">{t('Loading…', 'लोड हो रहा है…')}</p>}
      {!loading && bundles.length === 0 && (
        <section className="card">
          <p className="empty">{t('No bundle is needed anywhere right now. New needs appear here as desks post them.', 'अभी किसी शेल्टर को बंडल नहीं चाहिए। डेस्क नई ज़रूरत डालेंगे तो यहाँ दिखेगी।')}</p>
        </section>
      )}
      {bundles.map((bdl, i) => (
        <BundleItem key={bdl.bundleId} rank={i + 1} bundle={bdl} onClaim={onClaim} busy={busy === bdl.bundleId} shelters={shelters} />
      ))}
      {board && (
        <Source>
          {t('Occupancy', 'भीड़')}: DUSIB {t('report', 'रिपोर्ट')} {board.sources.dusib.sourceUpdatedAt ? `${dayMonth(board.sources.dusib.sourceUpdatedAt, lang)} ${istClock(board.sources.dusib.sourceUpdatedAt)}` : ''}, {t('fetched', 'लिया')} {ago(board.sources.dusib.fetchedAt, lang)}
          {board.sources.dusib.stale ? ` (${t('stale', 'पुराना')})` : ''}. {t('Temperatures', 'तापमान')}: Open-Meteo, {ago(board.sources.forecast.fetchedAt, lang)}. {t('Shelter locations are approximate.', 'शेल्टर की जगह अनुमानित है।')}
        </Source>
      )}
    </>
  );
}

function BundleItem({ rank, bundle, onClaim, busy, shelters }: { rank: number; bundle: BundleRow; onClaim: (b: string, ns: string) => void; busy: boolean; shelters: Map<string, ShelterRow> }) {
  const { t, lang } = useLang();
  const [dest, setDest] = useState(bundle.destinations[0]!.nsCode);
  const chosen = bundle.destinations.find((d) => d.nsCode === dest) ?? bundle.destinations[0]!;
  const s = shelters.get(chosen.nsCode);
  const hero = rank === 1;
  return (
    <article className={`card bundle${hero ? ' ink' : ''}`} style={{ animationDelay: `${Math.min(rank, 6) * 45}ms` }}>
      <div className="bundle-head">
        <div className="chips-row" style={{ alignItems: 'center' }}>
          <span className="rank" aria-label={t(`Rank ${rank}`, `क्रम ${rank}`)}>
            {rank}
          </span>
          {hero && <span className="chip limey">{t('Most urgent', 'सबसे ज़रूरी')}</span>}
          <span className="chip flat">{km(chosen.distanceKm)}</span>
        </div>
        <span className="muted" style={{ fontSize: 'var(--step--1)' }}>
          {bundle.bundleId}
        </span>
      </div>
      <p className="bundle-qty">
        <Items items={bundle.items} />
      </p>
      <dl className="route">
        <dt>{t('From', 'से')}</dt>
        <dd>{lang === 'hi' ? bundle.pointNameHi : bundle.pointName}</dd>
        <dt>{t('To', 'तक')}</dt>
        <dd>
          <b>{chosen.name}</b> <span className="muted">NS {chosen.nsCode}</span>
        </dd>
      </dl>
      <ShelterTiles tMin={chosen.tMinTonight} coldestHour={chosen.coldestHour} shelter={s} hero={hero} />
      <WhyHere d={chosen} />
      {bundle.destinations.length > 1 && (
        <fieldset className="dest-choice">
          <legend>{t('Or take it to', 'या यहाँ ले जाएँ')}</legend>
          {bundle.destinations.map((d) => (
            <label key={d.nsCode}>
              <input type="radio" name={`dest-${bundle.bundleId}`} checked={dest === d.nsCode} onChange={() => setDest(d.nsCode)} />
              {d.name} · {temp(d.tMinTonight)}
            </label>
          ))}
        </fieldset>
      )}
      <div className="actions">
        <button className="btn block" type="button" disabled={busy} onClick={() => onClaim(bundle.bundleId, chosen.nsCode)}>
          {busy ? t('Claiming…', 'ले रहे हैं…') : t('Claim this bundle', 'यह बंडल ले लो')}
          <span className="go">
            <ArrowRight />
          </span>
        </button>
      </div>
    </article>
  );
}

function ActiveRun({
  run,
  shelters,
  onDelivered,
  onChanged,
  setNotice,
}: {
  run: RunView;
  shelters: Map<string, ShelterRow>;
  onDelivered: (r: RunView) => void;
  onChanged: () => void;
  setNotice: (n: Notice | null) => void;
}) {
  const { t, lang } = useLang();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState<string | null>(null);
  const [slideKey, setSlideKey] = useState(0);
  const claimed = run.status === 'CLAIMED';
  const s = shelters.get(run.destShelter);

  // The lease is absolute (45 min). Separately, a claim with no heartbeat for 30 min is released;
  // this screen sends one every 10 min while open, so warn only when that window is close.
  const leaseEnd = Date.parse(run.leaseExpiresAt);
  const leaseStart = Date.parse(run.claimedAt);
  const leftPct = pct(leaseEnd - now, leaseEnd - leaseStart);
  const heartbeatEnd = Date.parse(run.lastHeartbeatAt ?? run.claimedAt) + run.heartbeatSeconds * 1000;
  const heartbeatWarning = heartbeatEnd < leaseEnd && heartbeatEnd - now < 10 * 60_000;

  // While this screen is open, tell the server the volunteer is still coming (every 10 min).
  useEffect(() => {
    if (!claimed) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void api('POST', `/runs/${run.runId}/heartbeat`);
    }, 10 * 60_000);
    return () => clearInterval(id);
  }, [claimed, run.runId]);

  async function act(path: string, body?: unknown) {
    setBusy(true);
    const r = await api('POST', `/runs/${run.runId}/${path}`, body ?? {});
    setBusy(false);
    if (!r.body.ok) setNotice({ kind: 'lost', message: r.body.message! });
    else if (r.body.message) setNotice({ kind: 'won', message: r.body.message });
    return r;
  }

  const offer = run.offer && run.offerId !== declined ? run.offer : null;
  const destName = run.shelter?.name ?? run.destShelter;

  return (
    <>
      <section className="card ink" aria-live="polite">
        <div className="card-head" style={{ marginBottom: 0 }}>
          <div className="chips-row">
            <span className="chip limey">{claimed ? t('Claimed', 'लिया') : t('On the way', 'रास्ते में')}</span>
            <span className="chip">{run.bundleId}</span>
          </div>
        </div>
        <h1 style={{ marginTop: '1rem' }}>{claimed ? t('Pick it up', 'उठा लीजिए') : t(`Take it to ${destName}`, `${destName} ले जाइए`)}</h1>
        <p className="bundle-qty">
          <Items items={run.items} />
        </p>
        <dl className="route">
          <dt>{t('From', 'से')}</dt>
          <dd>{(lang === 'hi' ? run.point?.nameHi : run.point?.name) ?? run.pointId}</dd>
          <dt>{t('To', 'तक')}</dt>
          <dd>
            <b>{destName}</b> <span className="muted">NS {run.destShelter}</span>
          </dd>
        </dl>
        <ShelterTiles tMin={run.shelter?.tMinTonight} coldestHour={run.shelter?.coldestHour} shelter={s} hero />
      </section>

      <section className="card">
        <h3>{t('Your run', 'आपका चक्कर')}</h3>
        <ol className="steps">
          <li className="done">
            {t('Claimed', 'लिया')}
            <span className="when">{istClock(run.claimedAt)}</span>
          </li>
          <li className={claimed ? 'now' : 'done'}>
            {claimed ? t('Pick up at the point', 'पॉइंट से उठाइए') : t('Picked up', 'उठाया')}
            <span className="when">{claimed ? t('now', 'अभी') : istClock(run.pickedUpAt)}</span>
          </li>
          <li className={claimed ? '' : 'now'}>
            {t('Hand in at the shelter', 'शेल्टर पर दीजिए')}
            <span className="when">{claimed ? t('next', 'फिर') : t('now', 'अभी')}</span>
          </li>
        </ol>

        {claimed && (
          <div className="lease">
            <div className="lease-top">
              <span className="big" aria-label={t('Time left to pick up', 'उठाने का बचा समय')}>
                {countdown(leaseEnd, now)}
              </span>
              <span className="muted" style={{ textAlign: 'right', fontSize: 'var(--step--1)' }}>
                {t('left to pick up', 'उठाने को बचा')}
                <br />
                {t(`until ${istClock(run.leaseExpiresAt)}`, `${istClock(run.leaseExpiresAt)} तक`)}
              </span>
            </div>
            <div className="meter thick glowing" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(leftPct)} aria-label={t('Lease remaining', 'बचा समय')}>
              <i style={{ width: `${leftPct}%` }} />
            </div>
            <p className="source">{t('After that the bundle goes back on the board for someone else.', 'उसके बाद बंडल वापस बोर्ड पर किसी और के लिए चला जाएगा।')}</p>
          </div>
        )}
        {claimed && heartbeatWarning && (
          <p className="notice wait">
            {t(
              `No sign from you for a while: tap “I’m still coming” within ${countdown(heartbeatEnd, now)} or the claim is released.`,
              `काफ़ी देर से कोई संकेत नहीं: ${countdown(heartbeatEnd, now)} में “मैं आ रहा/रही हूँ” दबाएँ, वरना दावा छूट जाएगा।`,
            )}
          </p>
        )}

        {claimed ? (
          <>
            <div className="actions">
              <button className="btn block" type="button" disabled={busy} onClick={() => void act('pickup').then(onChanged)}>
                {t('Picked up', 'उठा लिया')}
                <span className="go">
                  <ArrowRight />
                </span>
              </button>
            </div>
            <div className="actions" style={{ marginTop: '0.5rem' }}>
              <button className="btn quiet" style={{ flex: 1 }} type="button" disabled={busy} onClick={() => void act('heartbeat').then(onChanged)}>
                {t('I’m still coming', 'मैं आ रहा/रही हूँ')}
              </button>
              <button className="btn quiet" style={{ flex: 1 }} type="button" disabled={busy} onClick={() => void act('release').then(onChanged)}>
                {t('I can’t go, release it', 'नहीं जा पाऊँगा, छोड़ दें')}
              </button>
            </div>
          </>
        ) : (
          <SlideToConfirm
            key={slideKey}
            disabled={busy}
            label={t('Slide when handed in', 'देकर स्लाइड करें')}
            ariaLabel={t(`Confirm handed in at ${destName}`, `${destName} पर दे दिया, पक्का करें`)}
            doneLabel={t('Recording…', 'दर्ज हो रहा है…')}
            onConfirm={() =>
              void act('deliver', { expectedShelter: run.destShelter }).then((r) => {
                if (r.body.ok) onDelivered({ ...run, ...(r.body.run as RunView), shelter: run.shelter, point: run.point });
                else setSlideKey((k) => k + 1);
                onChanged();
              })
            }
          />
        )}
      </section>

      <Sheet open={!!offer} title={t('Another shelter still needs this', 'किसी और शेल्टर को अब भी इसकी ज़रूरत है')} onClose={() => setDeclined(run.offerId ?? null)}>
        {offer && (
          <>
            <p>
              {t(`${destName} now needs fewer. Take it to`, `${destName} को अब कम चाहिए। इसे ले जाएँ`)} <b>{offer.toName}</b>?
            </p>
            <div className="tiles">
              <div className="tile glow">
                <span className="label">
                  <Snow size={16} /> {t('Tonight', 'आज रात')}
                </span>
                <span className="value">
                  {offer.tMinTonight == null ? '–' : offer.tMinTonight.toFixed(1)}
                  <small>°C</small>
                </span>
                <span className="foot">{offer.coldestHour ? t(`coldest at ${istClock(offer.coldestHour)}`, `${istClock(offer.coldestHour)} सबसे ठंडा`) : '\u00a0'}</span>
              </div>
              <div className="tile">
                <span className="label">{t('Distance', 'दूरी')}</span>
                <span className="value">{km(offer.distanceKm)}</span>
                <span className="foot">{claimed ? t('from the point', 'पॉइंट से') : t('from your current destination', 'अभी की मंज़िल से')}</span>
              </div>
            </div>
            <div className="actions">
              <button
                className="btn block"
                type="button"
                disabled={busy}
                onClick={() =>
                  void act('reroute/accept', { offerId: run.offerId }).then((r) => {
                    if (r.body.ok) setNotice({ kind: 'won', message: r.body.message ?? { en: `New destination: ${offer.toName}`, hi: `नई मंज़िल: ${offer.toName}` } });
                    onChanged();
                  })
                }
              >
                {t(`Go to ${offer.toName}`, `${offer.toName} जाएँ`)}
                <span className="go">
                  <ArrowRight />
                </span>
              </button>
              <button
                className="btn quiet block"
                type="button"
                disabled={busy}
                onClick={() =>
                  void act('reroute/decline', { offerId: run.offerId }).then(() => {
                    setDeclined(run.offerId ?? null);
                    onChanged();
                  })
                }
              >
                {t(`Keep going to ${destName}`, `${destName} ही जाएँ`)}
              </button>
            </div>
            <p className="source">
              {t(`Offered ${ago(offer.offeredAt, lang)}. The desk changed its need at ${istClock(offer.needUpdatedAt)}.`, `${ago(offer.offeredAt, lang)} सुझाया गया। डेस्क ने ${istClock(offer.needUpdatedAt)} पर ज़रूरत बदली।`)}
            </p>
          </>
        )}
      </Sheet>
    </>
  );
}

function Recent({ runs }: { runs: RunView[] }) {
  const { t, item } = useLang();
  const done = runs.filter((r) => r.status === 'DELIVERED' || r.status === 'RELEASED').slice(0, 8);
  if (!done.length) return null;
  return (
    <section className="card">
      <div className="card-head">
        <h3>{t('Tonight so far', 'आज रात अब तक')}</h3>
        <span className="chip flat">{done.filter((r) => r.status === 'DELIVERED').length} {t('delivered', 'पहुँचाए')}</span>
      </div>
      <ul className="trips">
        {done.map((r) => (
          <li key={r.runId}>
            <span className={`dot${r.status === 'DELIVERED' ? ' on' : ''}`} aria-hidden />
            <span className="what">
              {Object.entries(r.items).map(([k, n]) => item(k, n!)).join(', ')}
              <small>{r.shelter?.name ?? r.destShelter}</small>
            </span>
            {r.status === 'DELIVERED' ? (
              <span className="pill lime">{istClock(r.deliveredAt)}</span>
            ) : (
              <span className="pill">{r.releaseCause === 'lease-expired' ? t('Expired', 'समय खत्म') : t('Released', 'छोड़ा')}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
