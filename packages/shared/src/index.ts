/**
 * THE CONTRACT. Frontend, Backend and QA all depend on this package. Owner: backend.
 * Change it only through a handoff (see docs/WORKFLOW.md), never silently.
 *
 * Conventions: money is integer minor units (PHP centavos, see money.ts); timestamps are UTC ISO strings ending in "Z";
 * statuses are enums that mirror the Postgres enums; ids are UUIDs; errors are RFC 9457 problem details;
 * lists are `{ items, total }`.
 */
export * from "./common.js";
export * from "./enums.js";
export * from "./money.js";
export * from "./invoice.js";
export * from "./payments.js";
export * from "./payroll.js";
export * from "./insights.js";
export * from "./leads.js";
export * from "./entities.js";
export * from "./auth.js";
export * from "./routing.js";
export * from "./intake.js";
export * from "./inbox.js";
export * from "./customers.js";
export * from "./reference.js";
export * from "./problem-codes.js";
export * from "./scheduling.js";
export * from "./quotes.js";
export * from "./jobs.js";
