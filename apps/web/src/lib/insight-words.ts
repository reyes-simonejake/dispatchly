/** The report screens' words for the same things, so every screen says them the same way. */
import type { CampaignResult, NoSpendReason } from "@dispatchly/shared";
import { formatMoney } from "./format";
import { CHANNEL } from "./labels";

export const NO_SPEND: Record<NoSpendReason, { short: string; long: string }> = {
  NOT_AN_AD: { short: "Free", long: "Not a paid ad, so there is no cost." },
  NO_CAMPAIGN: { short: "Ad not named", long: "They came from an ad, but the link did not say which one, so no cost can be matched to them." },
  SHARED: { short: "Company-wide ad", long: "This ad runs for every city. Its cost can’t be split, so it isn’t compared with one city’s money." },
  BY_SERVICE: { short: "Not split by service", long: "Ad costs are recorded per ad, not per service. Choose all services to see it." },
};

/** What a row of the ad report is called. */
export const adName = (r: Pick<CampaignResult, "name" | "channel">) => r.name ?? CHANNEL[r.channel];
export const adKey = (r: Pick<CampaignResult, "campaignId" | "channel">) => r.campaignId ?? r.channel;

/** "₱4.20": what came back for one peso of ads. */
export const backPerPeso = (roas: number) => formatMoney(Math.round(roas * 100));

/** "14.2", "3" */
export const hours = (minutes: number) => String(Math.round(minutes / 6) / 10);

/** "41 of 52" as a share, or a dash when there is nothing to divide by. */
export const percentOr = (ratio: number | null, missing = "—") => (ratio === null ? missing : `${Math.round(ratio * 100)}%`);
