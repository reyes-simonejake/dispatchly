import type { PublicLeadAttribution } from "@dispatchly/shared";

/**
 * First-touch attribution of the public booking form: captured from the landing URL on the first visit,
 * kept for 90 days, and sent back unchanged with the booking.
 */
const KEY = "dispatchly.first-touch";
const MAX_AGE_MS = 90 * 24 * 3600_000;
const PARAMS = { gclid: "gclid", fbclid: "fbclid", utm_source: "utmSource", utm_medium: "utmMedium", utm_campaign: "utmCampaign", utm_term: "utmTerm", utm_content: "utmContent" } as const;

/** The demo links to the form the way an ad would, so the story has a source to show. */
export const BOOKING_PATH = __USE_MOCKS__ ? "/book?utm_source=google&utm_medium=cpc&utm_campaign=Deep+clean%2C+spring&gclid=demo-click-1234" : "/book";

export function readAttribution(search: string, href: string, referrer: string): PublicLeadAttribution {
  const params = new URLSearchParams(search);
  const found: PublicLeadAttribution = {};
  for (const [param, key] of Object.entries(PARAMS)) {
    const value = params.get(param)?.trim().slice(0, 200);
    if (value) found[key] = value;
  }
  if (href) found.landingPage = href.slice(0, 2000);
  if (referrer) found.referrer = referrer.slice(0, 2000);
  return found;
}

const hasCampaign = (a: PublicLeadAttribution) => Boolean(a.gclid || a.fbclid || a.utmSource || a.utmCampaign);

/** Returns the stored first touch, saving this visit when there is none (or only a visit with no campaign). */
export function captureAttribution(search: string, href: string, referrer: string, storage: Storage, now = Date.now()): PublicLeadAttribution {
  const visit = readAttribution(search, href, referrer);
  try {
    const raw = storage.getItem(KEY);
    const stored = raw ? (JSON.parse(raw) as { at: number; data: PublicLeadAttribution }) : null;
    if (stored && now - stored.at < MAX_AGE_MS && (hasCampaign(stored.data) || !hasCampaign(visit))) return stored.data;
    storage.setItem(KEY, JSON.stringify({ at: now, data: visit }));
  } catch {
    // Storage blocked or damaged: this visit is still sent.
  }
  return visit;
}
