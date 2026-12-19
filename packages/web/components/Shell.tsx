'use client';

import type { Actor, Role } from '@kk/core';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { readSession, type Session, writeSession } from '../lib/auth';
import { type Lang, LangProvider, useLang } from '../lib/i18n';
import { LiveProvider, useApiData, useLive, useLiveMessage } from '../lib/live';
import { Blanket, Grid, Home, Route, Store } from './Icons';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <LangProvider>
      <LiveProvider>{children}</LiveProvider>
    </LangProvider>
  );
}

export function useSession(): Session | null | undefined {
  // undefined = not read yet (first render), null = signed out.
  const [s, setS] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    const read = () => setS(readSession());
    read();
    window.addEventListener('kk-session', read);
    window.addEventListener('storage', read);
    return () => {
      window.removeEventListener('kk-session', read);
      window.removeEventListener('storage', read);
    };
  }, []);
  return s;
}

/** Spec UI4: the replay banner is permanent and says exactly what is simulated. */
export function ReplayBanner() {
  const { t } = useLang();
  return (
    <div className="replay" role="note">
      <strong>{t('Replay night.', 'रीप्ले रात।')}</strong>{' '}
      {t(
        'Shelters, occupancy and the forecast are real. Collection points, stock, needs and volunteers are demo data.',
        'शेल्टर, भीड़ और मौसम असली हैं। कलेक्शन पॉइंट, स्टॉक, ज़रूरतें और वॉलंटियर डेमो हैं।',
      )}
    </div>
  );
}

export function LangToggle() {
  const { lang, setLang } = useLang();
  const opts: [Lang, string][] = [
    ['hi', 'हिंदी'],
    ['en', 'English'],
  ];
  return (
    <div className="lang" role="group" aria-label="Language / भाषा">
      {opts.map(([l, label]) => (
        <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)} lang={l}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** Spec L3/R4: the ledger's balance, live. Green only when every unit is accounted for. */
export function DriftBadge({ large = false }: { large?: boolean }) {
  const { t } = useLang();
  const { data } = useApiData<{ ok: boolean; invariant: { drift: number; doubleClaims: number; ledgerEvents: number; checkedAt: string } }>('/invariant');
  const [live, setLive] = useState<{ drift: number; doubleClaims: number } | null>(null);
  useLiveMessage((m) => {
    if (m.type === 'invariant') setLive({ drift: m.drift, doubleClaims: m.doubleClaims });
  });
  const inv = live ?? data?.invariant ?? null;
  if (!inv) return <span className={`drift${large ? ' drift-large' : ''}`}>…</span>;
  const okay = inv.drift === 0 && inv.doubleClaims === 0;
  return (
    <span className={`drift${okay ? ' ok' : ' bad'}${large ? ' drift-large' : ''}`} title={t('Units in the ledger minus units counted in stock, runs and shelters', 'खाते की इकाइयाँ बनाम स्टॉक, रास्ते और शेल्टर में गिनी इकाइयाँ')}>
      {okay ? t('Ledger balanced', 'खाता बराबर') : t('Ledger drift', 'खाते में अंतर')}
      <b>{inv.drift}</b>
    </span>
  );
}

const NAV: { href: string; role: Role; en: string; hi: string; icon: ReactNode }[] = [
  { href: '/volunteer/', role: 'volunteer', en: 'Runs', hi: 'चक्कर', icon: <Route size={18} /> },
  { href: '/desk/', role: 'desk', en: 'Shelter desk', hi: 'शेल्टर डेस्क', icon: <Home size={18} /> },
  { href: '/point/', role: 'coordinator', en: 'Point', hi: 'पॉइंट', icon: <Store size={18} /> },
  { href: '/board/', role: 'coordinator', en: 'Board', hi: 'बोर्ड', icon: <Grid size={18} /> },
];

/** The brand mark, shared by the start page and the signed-in header. */
export function Mark() {
  return (
    <>
      <span className="mark-badge" aria-hidden>
        <Blanket size={22} />
      </span>
      <span className="mark-text">
        <span lang="hi">कंबल खाता</span>
        <span className="mark-en">Kambal Khata</span>
      </span>
    </>
  );
}

export const initial = (name: string) => name.replace(/^(vol|desk|point|coord)-/i, '').trim().charAt(0).toUpperCase() || '?';

export function Shell({ need, children, wide = false }: { need: Role; children: (actor: Actor) => ReactNode; wide?: boolean }) {
  const session = useSession();
  const router = useRouter();
  const path = usePathname();
  const { t } = useLang();
  const { connected } = useLive();

  useEffect(() => {
    if (session === null) router.replace('/');
    const out = () => {
      writeSession(null);
      router.replace('/');
    };
    window.addEventListener('kk-unauthorised', out);
    return () => window.removeEventListener('kk-unauthorised', out);
  }, [session, router]);

  if (!session) return <div className="boot">…</div>;
  const actor = session.actor;
  const allowed = actor.roles.includes(need);

  return (
    <>
      <ReplayBanner />
      <header className="bar">
        <Link href="/" className="mark" aria-label="Kambal Khata">
          <Mark />
        </Link>
        <nav aria-label={t('Screens', 'स्क्रीन')}>
          {NAV.filter((n) => actor.roles.includes(n.role)).map((n) => (
            <Link key={n.href} href={n.href} aria-current={path === n.href ? 'page' : undefined}>
              {n.icon}
              {t(n.en, n.hi)}
            </Link>
          ))}
        </nav>
        <div className="bar-end">
          <DriftBadge />
          <span className={`sock${connected ? ' on' : ''}`} title={connected ? t('Live updates on', 'लाइव अपडेट चालू') : t('Reconnecting; checking every 2 s', 'फिर से जुड़ रहा है; हर 2 सेकंड जाँच')}>
            {connected ? t('Live', 'लाइव') : t('Polling', 'जाँच')}
          </span>
          <LangToggle />
          <button
            type="button"
            className="who"
            aria-label={t(`Sign out ${actor.name}`, `${actor.name} साइन आउट`)}
            title={t(`Sign out ${actor.name}`, `${actor.name} साइन आउट`)}
            onClick={() => {
              writeSession(null);
              router.replace('/');
            }}
          >
            <span className="avatar" aria-hidden>
              {initial(actor.name)}
            </span>
            <span className="sign-out-name">
              {actor.name} <small>· {t('Sign out', 'साइन आउट')}</small>
            </span>
          </button>
        </div>
      </header>
      <main className={wide ? 'page wide' : 'page'}>
        {allowed ? (
          children(actor)
        ) : (
          <p className="empty">
            {t('This screen is for another role. Sign in as the right person from the start page.', 'यह स्क्रीन किसी और भूमिका के लिए है। शुरुआत पेज से सही व्यक्ति के रूप में साइन इन करें।')}
          </p>
        )}
      </main>
    </>
  );
}

/** Spec UI6: where a number comes from and how old it is. */
export function Source({ children }: { children: ReactNode }) {
  return <p className="source">{children}</p>;
}

export function Sheet({ open, title, children, onClose }: { open: boolean; title: string; children: ReactNode; onClose?: () => void }) {
  useEffect(() => {
    if (!open || !onClose) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="sheet-back" role="presentation">
      <section className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </section>
    </div>
  );
}
