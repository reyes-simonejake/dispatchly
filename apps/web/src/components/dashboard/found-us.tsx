import type { CampaignResult } from "@dispatchly/shared";
import { formatMoneyWhole } from "@/lib/format";
import { adKey, adName, NO_SPEND } from "@/lib/insight-words";
import { CHANNEL } from "@/lib/labels";
import { type Column, Figure, ReportTable } from "./report-table";

const COLUMNS: Column<CampaignResult>[] = [
  { key: "name", header: "How they found us", width: "34%", cell: (r) => <Figure main={<span className="font-medium">{adName(r)}</span>} sub={r.name ? CHANNEL[r.channel] : null} />, sort: adName, csv: (r) => [adName(r), CHANNEL[r.channel]], csvHeader: ["How they found us", "Channel"] },
  { key: "leads", header: "Asked", align: "right", cell: (r) => r.leads, sort: (r) => r.leads, csv: (r) => [r.leads] },
  { key: "booked", header: "Booked", align: "right", cell: (r) => r.booked, sort: (r) => r.booked, csv: (r) => [r.booked] },
  {
    key: "spend",
    header: "Ad cost",
    align: "right",
    width: "20%",
    cell: (r) => (r.spendMinor === null ? <span className="text-xs text-muted-foreground">{r.noSpendReason ? NO_SPEND[r.noSpendReason].short : "Not known"}</span> : formatMoneyWhole(r.spendMinor)),
    sort: (r) => r.spendMinor,
    csv: (r) => [r.spendMinor === null ? null : (r.spendMinor / 100).toFixed(2), r.noSpendReason ? NO_SPEND[r.noSpendReason].short : null],
    csvHeader: ["Ad cost (PHP)", "Why no cost"],
  },
  { key: "money", header: "Earned", align: "right", width: "18%", cell: (r) => formatMoneyWhole(r.revenueMinor), sort: (r) => r.revenueMinor, csv: (r) => [(r.revenueMinor / 100).toFixed(2)], csvHeader: ["Money earned (PHP)"] },
];

/** The short version of the ad report, on the overview. */
export function FoundUs({ rows }: { rows: CampaignResult[] }) {
  return (
    <ReportTable caption="Where customers found us" columns={COLUMNS} rows={rows} rowKey={adKey} initialSort={{ key: "money", desc: true }} csvName="where-customers-found-us.csv" empty="Nobody asked or booked in this period." />
  );
}
