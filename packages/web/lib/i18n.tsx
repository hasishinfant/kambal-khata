'use client';

import { type Bilingual, type Item, ITEM_LABELS } from '@kk/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Lang = 'en' | 'hi';

interface LangCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  /** Pick the string for the current language. */
  t: (en: string, hi: string) => string;
  /** Render a server message ({en, hi}). */
  b: (m: Bilingual | undefined | null) => string;
  item: (item: Item | string, qty?: number) => string;
}

const Ctx = createContext<LangCtx | null>(null);

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>('en');
  useEffect(() => {
    const saved = window.localStorage.getItem('kk.lang') as Lang | null;
    setLangState(saved ?? (navigator.language.toLowerCase().startsWith('hi') ? 'hi' : 'en'));
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang === 'hi' ? 'hi' : 'en';
  }, [lang]);
  const setLang = useCallback((l: Lang) => {
    window.localStorage.setItem('kk.lang', l);
    setLangState(l);
  }, []);
  const value = useMemo<LangCtx>(
    () => ({
      lang,
      setLang,
      t: (en, hi) => (lang === 'hi' ? hi : en),
      b: (m) => (m ? (lang === 'hi' ? m.hi : m.en) : ''),
      item: (item, qty) => {
        const label = ITEM_LABELS[item as Item];
        const name = label ? (lang === 'hi' ? label.hi : label.en) : item;
        return qty === undefined ? name : `${qty} ${name}`;
      },
    }),
    [lang, setLang],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLang(): LangCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLang outside LangProvider');
  return v;
}
