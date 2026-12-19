import type { Bilingual } from './types';

/**
 * Outcome messages returned by commands (spec C2, UI3: conflicts are phrased as next actions).
 * English strings keep the report's Hinglish phrases so both audiences recognise them.
 */
export const MSG = {
  claimed: (minutes: number): Bilingual => ({
    en: `Aapko mil gaya: you got it. Pick it up within ${minutes} min.`,
    hi: `आपको मिल गया! ${minutes} मिनट में उठा लीजिए।`,
  }),
  bundleTaken: (alternatives: number): Bilingual =>
    alternatives > 0
      ? {
          en: `Kisi aur ne le liya: someone else claimed this. ${alternatives} nearby bundle${alternatives > 1 ? 's' : ''}:`,
          hi: `किसी और ने ले लिया। पास के ${alternatives} बंडल:`,
        }
      : {
          en: 'Kisi aur ne le liya: someone else claimed this. No other bundle is free right now.',
          hi: 'किसी और ने ले लिया। अभी कोई और बंडल खाली नहीं है।',
        },
  needFilled: (shelterName: string | null): Bilingual =>
    shelterName
      ? {
          en: `This shelter's need was just filled. Take it to ${shelterName} instead?`,
          hi: `इस शेल्टर की ज़रूरत अभी पूरी हो गई। ${shelterName} ले जाएँ?`,
        }
      : {
          en: "This shelter's need was just filled, and no other shelter needs this bundle right now.",
          hi: 'इस शेल्टर की ज़रूरत अभी पूरी हो गई, और अभी किसी और शेल्टर को यह बंडल नहीं चाहिए।',
        },
  leaseExpired: (at: string | null | undefined): Bilingual => ({
    en: `Your claim expired${at ? ` at ${at.slice(11, 16)}` : ''} and the bundle went back to the point. Claim it again if it is still free.`,
    hi: `आपका दावा${at ? ` ${at.slice(11, 16)} बजे` : ''} समाप्त हो गया और बंडल वापस पॉइंट पर चला गया। खाली हो तो फिर से लें।`,
  }),
  released: (): Bilingual => ({
    en: 'This claim was released and the bundle is back at the point.',
    hi: 'यह दावा छोड़ दिया गया और बंडल वापस पॉइंट पर है।',
  }),
  pickedUp: (): Bilingual => ({ en: 'Picked up. Ride safe.', hi: 'उठा लिया। सुरक्षित चलाइए।' }),
  delivered: (shelterName: string): Bilingual => ({
    en: `Delivered to ${shelterName}. Shukriya!`,
    hi: `${shelterName} पहुँचा दिया। शुक्रिया!`,
  }),
  alreadyDone: (): Bilingual => ({ en: 'Already done.', hi: 'पहले ही हो चुका है।' }),
  rerouted: (shelterName: string): Bilingual => ({
    en: `New destination: ${shelterName}.`,
    hi: `नई मंज़िल: ${shelterName}।`,
  }),
  offerStale: (): Bilingual => ({
    en: 'That re-route offer is no longer valid. Your run is unchanged.',
    hi: 'यह नया रास्ता अब मान्य नहीं है। आपका रन पहले जैसा है।',
  }),
  idempotencyMismatch: (): Bilingual => ({
    en: 'This request key was already used for a different action.',
    hi: 'यह अनुरोध कुंजी किसी और काम के लिए इस्तेमाल हो चुकी है।',
  }),
  stateConflict: (): Bilingual => ({
    en: 'Something changed just now. Refresh and try again.',
    hi: 'अभी कुछ बदल गया। रिफ्रेश करके फिर कोशिश करें।',
  }),
  notFound: (what: string): Bilingual => ({ en: `${what} not found.`, hi: `${what} नहीं मिला।` }),
  forbidden: (): Bilingual => ({
    en: 'Your role cannot do this.',
    hi: 'आपकी भूमिका यह नहीं कर सकती।',
  }),
  invalid: (detail: string): Bilingual => ({ en: `Invalid request: ${detail}`, hi: `गलत अनुरोध: ${detail}` }),
  busy: (): Bilingual => ({
    en: 'Too many people are acting on this at once. Try again in a moment.',
    hi: 'इस पर एक साथ बहुत लोग काम कर रहे हैं। एक पल में फिर कोशिश करें।',
  }),
  needsSaved: (overBy: number): Bilingual =>
    overBy > 0
      ? {
          en: `Saved. ${overBy} unit${overBy > 1 ? 's' : ''} already on the way will be offered to other shelters.`,
          hi: `सेव हो गया। रास्ते में ${overBy} यूनिट दूसरे शेल्टरों को भेजे जाएँगे।`,
        }
      : { en: 'Saved. Volunteers see the new need now.', hi: 'सेव हो गया। वॉलंटियर अब नई ज़रूरत देख रहे हैं।' },
  donationRecorded: (units: number, bundles: number): Bilingual => ({
    en: `Recorded ${units} units in ${bundles} bundle${bundles > 1 ? 's' : ''}.`,
    hi: `${units} यूनिट, ${bundles} बंडल में दर्ज हुए।`,
  }),
};

export type ErrorCode =
  | 'BUNDLE_TAKEN'
  | 'NEED_FILLED'
  | 'LEASE_EXPIRED'
  | 'RELEASED'
  | 'IDEMPOTENCY_MISMATCH'
  | 'OFFER_STALE'
  | 'STATE_CONFLICT'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVALID'
  | 'BUSY';

export const STATUS_OF: Record<ErrorCode, number> = {
  BUNDLE_TAKEN: 409,
  NEED_FILLED: 409,
  LEASE_EXPIRED: 409,
  RELEASED: 409,
  IDEMPOTENCY_MISMATCH: 409,
  OFFER_STALE: 409,
  STATE_CONFLICT: 409,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID: 400,
  BUSY: 503,
};
