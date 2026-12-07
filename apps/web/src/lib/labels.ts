import type { Lead, StaffKind } from "@/api/types";

export const CHANNEL: Record<Lead["source"]["channel"], string> = {
  GOOGLE_ADS: "Google ad",
  META_ADS: "Facebook or Instagram ad",
  ORGANIC: "Found our website",
  REFERRAL: "Friend or family",
  DIRECT: "Called or walked in",
};

export const STAFF_KIND: Record<StaffKind, string> = { STAFF: "Cleaner", SUBCONTRACTOR: "Partner team", CITY_MANAGER: "City manager" };
