import { MAX_MONEY_MINOR } from "@dispatchly/shared";

/** Spaces around the amount and the peso sign are fine; anything else has to be the amount itself. */
const bare = (text: string) => text.trim().replace(/^₱\s*/, "");
/** Plain digits, or digits grouped in threes by commas: "1500", "1,500". "1,5" and "12,50" are not amounts. */
const AMOUNT = /^(\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{0,2}))?$/;
const digits = (grouped: string) => grouped.replaceAll(",", "");

/**
 * What someone typed in a peso box, as centavos, or null when it is not an amount. Worked out on the digits, never with
 * floating point: "1,234.5" is 123450.
 */
export function parsePesos(text: string): number | null {
  const match = AMOUNT.exec(bare(text));
  const pesos = match ? digits(match[1] as string) : "";
  if (!match || pesos.length > 12) return null;
  const minor = Number(pesos) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return minor <= MAX_MONEY_MINOR ? minor : null;
}

/** A number that is simply larger than any amount the system holds, as opposed to something that is not a number. */
export const isTooLargePesos = (text: string) => parsePesos(text) === null && AMOUNT.test(bare(text));

/** The commas are what is wrong: "1,5" would read as an amount without them. */
export const hasMisplacedComma = (text: string) => bare(text).includes(",") && !AMOUNT.test(bare(text)) && AMOUNT.test(digits(bare(text)));

/** Centavos as the text a peso box starts with: 123450 -> "1234.50". */
export const pesosForInput = (minor: number) => `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

/** A Date as the value of a `datetime-local` input, in the viewer's own time. */
export function localDateTime(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** The server refuses money dated longer ago than this (MANUAL_PAYMENT_MAX_AGE_DAYS in the contract, PR #122). */
export const RECEIVED_MAX_AGE_DAYS = 366;
/** The earliest moment the "received" box offers. A minute inside the limit, because the box drops the seconds. */
export const earliestReceived = (now: number) => localDateTime(new Date(now - RECEIVED_MAX_AGE_DAYS * 86_400_000 + 60_000));
export const isReceivedTooOld = (local: string, now: number) => Date.parse(local) < now - RECEIVED_MAX_AGE_DAYS * 86_400_000;
