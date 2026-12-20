'use client';

import type { ImpactView } from '@kk/core';
import { useEffect, useState } from 'react';
import { loadConfig } from '../lib/config';
import { useLang } from '../lib/i18n';
import { Package, Route, Snow } from './Icons';

/** Public, aggregate-only: works before anyone signs in, so a visitor sees the stakes first. */
function useImpact(everyMs = 8000) {
  const [impact, setImpact] = useState<ImpactView | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const cfg = await loadConfig();
        const res = await fetch(`${cfg.apiUrl}/public/impact`, { cache: 'no-store' });
        const json = (await res.json()) as { ok: boolean; impact?: ImpactView };
        if (!stop && json.impact) {
          setImpact(json.impact);
          setFailed(false);
        }
      } catch {
        if (!stop) setFailed(true);
      }
      if (!stop) timer = setTimeout(load, everyMs);
    };
    void load();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [everyMs]);
  return { impact, failed };
}

const hoursText = (h: number | null | undefined, en: boolean) => {
  if (h == null) return en ? 'time not known' : 'समय पता नहीं';
  if (h < 1) return en ? 'under an hour' : 'एक घंटे से कम';
  return en ? `in ${Math.round(h)} h` : `${Math.round(h)} घंटे में`;
};

export function ImpactPanel({ heading }: { heading?: boolean }) {
  const { t, lang } = useLang();
  const en = lang === 'en';
  const { impact: i, failed } = useImpact();
  const pct = i ? Math.round(i.covered * 100) : 0;
  const people = i ? i.people.atMetShelters + i.people.atOpenShelters : 0;

  return (
    <section className="card impact" aria-live="polite">
      {heading !== false && (
        <div className="section-title">
          <h2>{t('Tonight, live', 'आज रात, लाइव')}</h2>
          <span className="chip flat">{t('Public. No sign-in needed.', 'सार्वजनिक। साइन इन नहीं चाहिए।')}</span>
        </div>
      )}
      {!i && (
        <p className="muted">
          {failed
            ? t('The live numbers could not be loaded. Try again in a moment.', 'लाइव आँकड़े नहीं आ सके। थोड़ी देर में फिर कोशिश करें।')
            : t('Loading tonight’s numbers…', 'आज रात के आँकड़े आ रहे हैं…')}
        </p>
      )}
      {i && (
        <>
          <div className="tiles">
            <div className="tile ink">
              <span className="label">{t('Gap closed', 'कमी पूरी')}</span>
              <span className="value">
                {pct}
                <small>%</small>
              </span>
              <div className="meter" aria-hidden>
                <i style={{ width: `${pct}%` }} />
              </div>
              <span className="foot">
                {t(`${i.units.asked - i.units.open} of ${i.units.asked} units claimed or delivered`, `${i.units.asked} में से ${i.units.asked - i.units.open} यूनिट तय या पहुँचे`)}
              </span>
            </div>
            <div className="tile glow">
              <span className="label">{t('People covered', 'लोगों तक')}</span>
              <span className="value">{i.people.atMetShelters.toLocaleString('en-IN')}</span>
              <span className="foot">
                {t(`of ${people.toLocaleString('en-IN')} who slept at shelters with a need`, `उन ${people.toLocaleString('en-IN')} में से जो ज़रूरत वाले शेल्टरों में सोए`)}
              </span>
            </div>
            <div className="tile">
              <span className="label">
                <Route size={16} /> {t('On the road', 'रास्ते में')}
              </span>
              <span className="value">{i.units.onTheWay}</span>
              <span className="foot">{t(`${i.units.delivered} delivered`, `${i.units.delivered} पहुँचे`)}</span>
            </div>
            <div className="tile">
              <span className="label">
                <Snow size={16} /> {t('Coldest still waiting', 'सबसे ठंडा, अब भी इंतज़ार में')}
              </span>
              <span className="value">
                {i.coldestOpen?.tMinTonight == null ? '–' : i.coldestOpen.tMinTonight.toFixed(1)}
                <small>°C</small>
              </span>
              <span className="foot">
                {i.coldestOpen ? `${i.coldestOpen.name}, ${t('coldest hour', 'सबसे ठंडा समय')} ${hoursText(i.coldestOpen.hoursToColdest, en)}` : t('Every posted need is covered', 'हर ज़रूरत पूरी')}
              </span>
            </div>
          </div>
          {i.biggestGaps.length > 0 && (
            <>
              <h3 className="gaps-title">
                <Package size={16} /> {t('Biggest gaps right now', 'अभी सबसे बड़ी कमी')}
              </h3>
              <ul className="gaps">
                {i.biggestGaps.map((g) => (
                  <li key={g.nsCode}>
                    <span>{g.name}</span>
                    <b>{t(`${g.open} units open`, `${g.open} यूनिट बाकी`)}</b>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="source">
            {t(
              'Headcount is last night’s real DUSIB occupancy. Stock, needs and volunteers are demo data. Counts only: no names, no ledger lines.',
              'गिनती DUSIB की पिछली रात की असली हाज़िरी है। स्टॉक, ज़रूरत और वॉलंटियर डेमो डेटा हैं। सिर्फ़ गिनती: कोई नाम या खाता-पंक्ति नहीं।',
            )}
          </p>
        </>
      )}
    </section>
  );
}
