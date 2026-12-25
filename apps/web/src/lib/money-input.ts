import { MAX_MONEY_MINOR } from "@dispatchly/shared";

/**
 * What someone typed in a peso box, as centavos, or null when it is not an amount. Worked out on the digits, never with
 * floating point: "1,234.5" is 123450.
 */
export function parsePesos(text: string): number | null {
  const clean = text.replace(/[\s,₱]/g, "");
  const match = /^(\d{1,12})(?:\.(\d{0,2}))?$/.exec(clean);
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return minor <= MAX_MONEY_MINOR ? minor : null;
}

/** A number that is simply larger than any amount the system holds, as opposed to something that is not a number. */
export const isTooLargePesos = (text: string) => parsePesos(text) === null && /^\d+(\.\d{0,2})?$/.test(text.replace(/[\s,₱]/g, ""));

/** Centavos as the text a peso box starts with: 123450 -> "1234.50". */
export const pesosForInput = (minor: number) => `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

/** A Date as the value of a `datetime-local` input, in the viewer's own time. */
export function localDateTime(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}
