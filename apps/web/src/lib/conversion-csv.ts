/**
 * The upload files for offline conversions. Each platform names its own columns; the values are the same: the click id the
 * customer arrived with, when the job was finished (Philippine time, with the offset written out), its value in pesos
 * before VAT, and the currency. No name or contact detail.
 */
import type { AdPlatform, ConversionRow } from "@dispatchly/shared";
import { pesosForInput } from "./money-input";

/** "2026-12-05 14:30:00+0800" */
const manilaStamp = (iso: string) => `${new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ")}+0800`;

export interface ConversionFile {
  header: string[];
  rows: string[][];
}

export function conversionFile(platform: AdPlatform, rows: ConversionRow[]): ConversionFile {
  if (platform === "GOOGLE_ADS") {
    return {
      header: ["Google Click ID", "Conversion Name", "Conversion Time", "Conversion Value", "Conversion Currency"],
      rows: rows.map((r) => [r.clickId, "Job completed", manilaStamp(r.convertedAt), pesosForInput(r.valueMinor), r.currency]),
    };
  }
  return {
    header: ["event_name", "event_time", "fbc", "value", "currency", "order_id"],
    // Meta takes a click as "fb.1.<when>.<fbclid>". We keep the id, not when it was clicked, so the job's time stands in.
    rows: rows.map((r) => ["Purchase", String(Math.floor(Date.parse(r.convertedAt) / 1000)), `fb.1.${Date.parse(r.convertedAt)}.${r.clickId}`, pesosForInput(r.valueMinor), r.currency, r.jobReference]),
  };
}
