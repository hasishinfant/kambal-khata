import { IST_OFFSET_MIN } from '@kk/core';
import type { Lang } from './i18n';

const IST = IST_OFFSET_MIN * 60_000;
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_HI = ['जन', 'फ़र', 'मार्च', 'अप्रै', 'मई', 'जून', 'जुला', 'अग', 'सित', 'अक्टू', 'नव', 'दिस'];

/** "21:40" in India time, whatever the device's time zone. */
export function istClock(iso: string | null | undefined): string {
  if (!iso) return '–';
  const d = new Date(Date.parse(iso) + IST);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** "17 Dec" from "2026-12-17" or an ISO time. */
export function dayMonth(isoOrDate: string | null | undefined, lang: Lang): string {
  if (!isoOrDate) return '–';
  const d = isoOrDate.length <= 10 ? new Date(`${isoOrDate}T00:00:00Z`) : new Date(Date.parse(isoOrDate) + IST);
  return `${d.getUTCDate()} ${(lang === 'hi' ? MONTHS_HI : MONTHS_EN)[d.getUTCMonth()]}`;
}

/** "4 min ago" / "4 मिनट पहले". */
export function ago(iso: string | null | undefined, lang: Lang, now = Date.now()): string {
  if (!iso) return lang === 'hi' ? 'कभी नहीं' : 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  const [n, en, hi] =
    s < 60 ? [s, 's', 'सेकंड'] : s < 3600 ? [Math.round(s / 60), 'min', 'मिनट'] : s < 172_800 ? [Math.round(s / 3600), 'h', 'घंटे'] : [Math.round(s / 86_400), 'days', 'दिन'];
  return lang === 'hi' ? `${n} ${hi} पहले` : `${n} ${en} ago`;
}

export const temp = (t: number | null | undefined) => (t == null ? '–' : `${t.toFixed(1)} °C`);
export const km = (k: number | null | undefined) => (k == null ? '–' : `${k < 10 ? k.toFixed(1) : Math.round(k)} km`);

/** mm:ss until a time; negative clamps at 0. */
export function countdown(untilMs: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((untilMs - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
