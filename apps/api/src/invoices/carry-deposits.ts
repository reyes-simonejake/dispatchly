import { ProblemException } from "../common/problem-details.js";
import type { Tx } from "../db/db-context.service.js";

/** What the database's carry needs: one raw call and one read of the invoice, both on the caller's own transaction. */
export type CarryTx = Pick<Tx, "$queryRaw"> & { invoice: Pick<Tx["invoice"], "findUniqueOrThrow"> };

export const carryConflict = () =>
  new ProblemException({ type: "about:blank", title: "Conflict", status: 409, code: "state_conflict", detail: "The deposit changed while the invoice was being made. Try again." });

/**
 * Carry the quote's deposits onto the DRAFT invoice just inserted (SEC-41). Runs `app_carry_deposits` on the CALLER's session: no switch to
 * SYSTEM. The database function checks the role (ADMIN, SYSTEM, or CITY_MANAGER of the invoice's city), locks the invoice, derives every
 * filter from it (same quote, company and city, DEPOSIT, not attached, not FAILED) and sets `paidMinor` from SUCCEEDED and REFUNDED
 * payments. A PENDING deposit is carried but adds nothing to `paidMinor` until it succeeds.
 *
 * `expectedPaidMinor` is what the API priced from the deposits it read. If the database's result differs, a deposit changed in between (a
 * webhook settled or failed it): 409 `state_conflict`, and the throw rolls the whole request back. Refusals from the function are mapped by
 * db-errors.ts (42501 `not allowed` -> 404, 23514 `not a DRAFT made from a quote` -> 409).
 */
export async function carryQuoteDeposits(tx: CarryTx, invoiceId: string, expectedPaidMinor: number): Promise<{ carried: number; paidMinor: number }> {
  const rows = await tx.$queryRaw<Array<{ n: number }>>`SELECT app_carry_deposits(${invoiceId}::uuid) AS n`;
  const carried = Number(rows[0]?.n ?? 0);
  const { paidMinor } = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { paidMinor: true } });
  if (paidMinor !== expectedPaidMinor) throw carryConflict();
  return { carried, paidMinor };
}
