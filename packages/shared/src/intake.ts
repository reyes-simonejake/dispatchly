import { z } from "zod";
import { PhoneInput } from "./leads.js";
import { Uuid } from "./common.js";

/** Owner: backend. The public widget key of a company ("wk_" + 24 to 64 letters or digits). Not a secret. */
export const WidgetKey = z.string().regex(/^wk_[A-Za-z0-9]{24,64}$/, "Invalid widget key.");

const attr = (max: number) => z.string().trim().max(max).optional();

/** Owner: backend. What the booking form captured from the URL and the browser. All optional, all capped. */
export const PublicLeadAttribution = z.object({
  gclid: attr(200),
  fbclid: attr(200),
  utmSource: attr(200),
  utmMedium: attr(200),
  utmCampaign: attr(200),
  utmTerm: attr(200),
  utmContent: attr(200),
  landingPage: attr(2000),
  referrer: attr(2000),
});
export type PublicLeadAttribution = z.infer<typeof PublicLeadAttribution>;

/**
 * Owner: backend. Body of the PUBLIC `POST /leads` (no login). The marketing channel is NOT sent: the server
 * derives it from `gclid` / `fbclid` / utm values. Unknown keys are dropped.
 * `website` is a honeypot: a real visitor never sees or fills the field, so the form must send it empty or omit
 * it. A request that fills it is answered exactly like a real one but nothing is stored.
 */
export const PublicLeadInput = z.object({
  widgetKey: WidgetKey,
  name: z.string().trim().min(1).max(120),
  phone: PhoneInput,
  email: z
    .union([z.literal("").transform(() => undefined), z.string().trim().max(254).pipe(z.email())])
    .optional(),
  cityId: Uuid,
  serviceId: Uuid,
  message: z.string().trim().max(2000).optional(),
  attribution: PublicLeadAttribution.default({}),
  website: z.string().max(200).optional(),
});
export type PublicLeadInput = z.infer<typeof PublicLeadInput>;

/**
 * Owner: backend. Response of the public `POST /leads` (201). Deliberately says nothing else: no ids, no
 * assignee, no sign of whether the contact already existed or the submission was a duplicate.
 */
export const PublicLeadReceipt = z.object({ status: z.literal("received") });
export type PublicLeadReceipt = z.infer<typeof PublicLeadReceipt>;
