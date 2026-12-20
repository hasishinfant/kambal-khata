'use client';

import type { Role } from '@kk/core';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { ArrowRight } from '../components/Icons';
import { ImpactPanel } from '../components/Impact';
import { initial, LangToggle, Mark, ReplayBanner, useSession } from '../components/Shell';
import { type DemoUser, demoUsers, homeFor, signInCognito, signInLocal } from '../lib/auth';
import { type AppConfig, loadConfig } from '../lib/config';
import { useLang } from '../lib/i18n';

const ROLE_TEXT: Record<Role, { en: string; hi: string }> = {
  volunteer: { en: 'Volunteers', hi: 'वॉलंटियर' },
  desk: { en: 'Shelter desks', hi: 'शेल्टर डेस्क' },
  coordinator: { en: 'Points and coordinators', hi: 'पॉइंट और कोऑर्डिनेटर' },
};

function PeoplePicker({ users, onPick, busyId }: { users: DemoUser[] | null; onPick: (u: DemoUser) => void; busyId?: string | null }) {
  const { t } = useLang();
  return (
    <>
      {(['volunteer', 'desk', 'coordinator'] as Role[]).map((role) => (
              <div key={role} style={{ marginBottom: '1rem' }}>
                <h3>{t(ROLE_TEXT[role].en, ROLE_TEXT[role].hi)}</h3>
                <div className="people">
                  {users
                    ?.filter((u) => u.role === role)
                    .map((u) => (
                      <button
                        key={u.userId}
                        type="button"
                        onClick={() => onPick(u)}
                        disabled={busyId != null}
                        aria-busy={busyId === u.userId}
                      >
                        <span className="avatar" aria-hidden>
                          {initial(u.name)}
                        </span>
                        <span>
                          <b>{u.name}</b>
                          <span className="muted">{u.blurb}</span>
                        </span>
                      </button>
                    ))}
                </div>
              </div>
            ))}
    </>
  );
}

export default function Start() {
  const { t } = useLang();
  const router = useRouter();
  const session = useSession();
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [users, setUsers] = useState<DemoUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    void loadConfig().then((c) => {
      setCfg(c);
      if (c.mode === 'local')
        demoUsers()
          .then(setUsers)
          .catch(() => setError('local-down'));
    });
  }, []);

  async function signInAs(user: string, pass: string) {
    setBusy(true);
    setBusyId(user);
    setError(null);
    try {
      const s = await signInCognito(user.trim(), pass);
      router.push(homeFor(s.actor));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setBusyId(null);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void signInAs(username, password);
  }

  return (
    <>
      <ReplayBanner />
      <header className="bar">
        <span className="mark">
          <Mark />
        </span>
        <div className="bar-end">
          <LangToggle />
        </div>
      </header>
      <main className="page">
        <section className="card ink hero">
          <span className="orb" aria-hidden />
          <div className="chips-row" style={{ marginBottom: '1.25rem' }}>
            <span className="chip limey">{t('Delhi · winter nights', 'दिल्ली · सर्दियों की रातें')}</span>
            <span className="chip">{t('Live ledger', 'लाइव खाता')}</span>
          </div>
          <h1>{t('Every blanket, accounted for.', 'हर कंबल का हिसाब।')}</h1>
          <p className="muted">
            {t(
              'A shared account book for winter donations going to Delhi’s night shelters. When two volunteers tap the same bundle, exactly one gets it. When a shelter needs less, the person on the road is sent where it is needed most.',
              'दिल्ली के रैन बसेरों तक जाने वाले सर्दियों के दान का साझा खाता। दो वॉलंटियर एक ही बंडल पर टैप करें, तो सिर्फ़ एक को मिलता है। किसी शेल्टर की ज़रूरत घटे, तो रास्ते वाले को वहाँ भेजा जाता है जहाँ सबसे ज़्यादा ज़रूरत है।',
            )}
          </p>
          {session && (
            <p>
              <a className="btn" href={homeFor(session.actor)}>
                {t(`Continue as ${session.actor.name}`, `${session.actor.name} के रूप में जारी रखें`)}
                <span className="go">
                  <ArrowRight />
                </span>
              </a>
            </p>
          )}
        </section>

        <ImpactPanel />

        {cfg?.mode === 'aws' && (
          <section className="card">
            <h2>{t('Who are you tonight?', 'आज रात आप कौन हैं?')}</h2>
            {cfg.demoUsers?.length ? (
              <>
                <PeoplePicker
                  users={cfg.demoUsers.map((u) => ({ ...u, token: '' }))}
                  busyId={busyId}
                  onPick={(u) => void signInAs(u.userId, cfg.demoUsers!.find((d) => d.userId === u.userId)!.password)}
                />
                {error && <p className="notice lost">{error}</p>}
                <p className="source">
                  {t(
                    'Demo accounts on a demo pool: sign-ins are public on purpose so anyone can try every role. Real shelters, occupancy and forecast; stock, needs and volunteers are demo data.',
                    'डेमो पूल के डेमो खाते: साइन इन जान-बूझकर सार्वजनिक हैं ताकि कोई भी हर भूमिका आज़मा सके। शेल्टर, हाज़िरी और मौसम असली; स्टॉक, ज़रूरत और वॉलंटियर डेमो डेटा हैं।',
                  )}
                </p>
              </>
            ) : null}
            <details open={!cfg.demoUsers?.length}>
              <summary>{t('Sign in with your own account', 'अपने खाते से साइन इन करें')}</summary>
              <form onSubmit={submit}>
                <label className="field" htmlFor="u">
                  {t('Username', 'यूज़रनेम')}
                </label>
                <input id="u" type="text" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
                <label className="field" htmlFor="p" style={{ marginTop: '0.75rem' }}>
                  {t('Password', 'पासवर्ड')}
                </label>
                <input id="p" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                {!cfg.demoUsers?.length && error && <p className="notice lost">{error}</p>}
                <div className="actions">
                  <button className="btn block" disabled={busy}>
                    {busy ? t('Signing in…', 'साइन इन हो रहा है…') : t('Sign in', 'साइन इन')}
                  </button>
                </div>
              </form>
            </details>
          </section>
        )}

        {cfg?.mode === 'local' && (
          <section className="card">
            <h2>{t('Who are you tonight?', 'आज रात आप कौन हैं?')}</h2>
            {error === 'local-down' && (
              <p className="notice lost">
                {t('The local API is not answering on port 4000. Start everything with npm run dev.', 'लोकल API पोर्ट 4000 पर जवाब नहीं दे रहा। npm run dev से सब शुरू करें।')}
              </p>
            )}
            <PeoplePicker users={users} onPick={(u) => router.push(homeFor(signInLocal(u).actor))} />
            <p className="source">{t('Local mode: no passwords. The deployed app signs in through Cognito.', 'लोकल मोड: पासवर्ड नहीं। डिप्लॉय किया ऐप Cognito से साइन इन करता है।')}</p>
          </section>
        )}

        <section className="card">
          <h2>{t('Try it in 90 seconds', '90 सेकंड में आज़माएँ')}</h2>
          <ol className="howto">
            <li>{t('Open two windows. Sign in as Ritu in one and Aman in the other. Both tap Claim on the same bundle: one sees “Aapko mil gaya”, the other “Kisi aur ne le liya” with three bundles nearby.', 'दो विंडो खोलें। एक में ऋतु, दूसरी में अमन। दोनों एक ही बंडल पर “ले लो” दबाएँ: एक को “आपको मिल गया”, दूसरे को “किसी और ने ले लिया” और पास के तीन बंडल दिखेंगे।')}</li>
            <li>{t('In a third window, sign in as Sunita ji (Fatehpuri desk) and write “ab sirf 5 kambal chahiye”. Confirm the table.', 'तीसरी विंडो में सुनीता जी (फ़तेहपुरी डेस्क) बनकर लिखें “अब सिर्फ़ 5 कंबल चाहिए”। तालिका पक्की करें।')}</li>
            <li>{t('Watch Ritu’s screen: within a second she is offered the most urgent shelter that still needs blankets.', 'ऋतु की स्क्रीन देखें: एक सेकंड में उसे सबसे ज़रूरी शेल्टर का सुझाव आता है जिसे अब भी कंबल चाहिए।')}</li>
            <li>{t('Sign in as Neha, open the board and run test E1: 50 or 200 simultaneous claims, exactly one winner, drift 0.', 'नेहा बनकर बोर्ड खोलें और टेस्ट E1 चलाएँ: 50 या 200 एक साथ दावे, सिर्फ़ एक विजेता, अंतर 0।')}</li>
          </ol>
        </section>
      </main>
    </>
  );
}
