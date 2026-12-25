/**
 * Real-API helpers for payments. Each test invoices its own finished job (made through the API), so nothing here
 * changes the seeded invoices other specs count. Fictional data only.
 */
import { randomInt, randomUUID } from "node:crypto";
import { type APIRequestContext, expect, request as playwrightRequest } from "@playwright/test";
import { acceptedQuote, body, callerFor, type Caller, finishJob, firstCustomerId, freeWorkingStart } from "./jobs";
import { API_URL, bearer, CITY, SERVICE } from "./real";

export interface SentInvoice {
  id: string;
  number: string;
  customerName: string;
  totalMinor: number;
}

const address = () => `10.${randomInt(1, 255)}.${randomInt(0, 255)}.${randomInt(1, 255)}`;

/** A SENT invoice in Santa Aurelia with nothing paid: quote accepted, booked for the partner team, finished, invoiced, sent. */
export async function sentInvoice(manager: Caller, sub: Caller, unitPriceMinor = 100_000): Promise<SentInvoice> {
  // A finished job takes about twenty calls, and the limit is per address: each invoice comes from its own.
  const ctx: APIRequestContext = await playwrightRequest.newContext({ extraHTTPHeaders: { "x-forwarded-for": address() } });
  try {
    const m = callerFor(ctx, manager.token, manager.userId);
    const crew = callerFor(ctx, sub.token, sub.userId);
    const quote = await acceptedQuote(ctx, m, await firstCustomerId(m), unitPriceMinor);
    const startsAt = await freeWorkingStart(sub.userId, 40, 340);
    const slot = { startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 2 * 3_600_000).toISOString() };
    const booked = await m.post("/bookings", { quoteId: quote.id, address: { line1: `${randomInt(100, 999)} Qa Payment Road`, postcode: "1001" }, serviceId: SERVICE.deepClean, ...slot, crewUserIds: [sub.userId], allowOutsideArea: true });
    expect(booked.status(), await body(booked)).toBe(201);
    const jobId = (await booked.json()).job.id as string;
    await finishJob(crew, jobId);
    const made = await m.post("/invoices", { jobId });
    expect(made.status(), await body(made)).toBe(201);
    const sent = await m.post(`/invoices/${(await made.json()).id}/send`);
    expect(sent.status(), await body(sent)).toBe(200);
    const invoice = (await sent.json()) as SentInvoice;
    return { id: invoice.id, number: invoice.number, customerName: invoice.customerName, totalMinor: invoice.totalMinor };
  } finally {
    await ctx.dispose();
  }
}

/** A money-moving POST as the API expects it: with an Idempotency-Key (a fresh one unless given). */
export const moneyPost = (api: APIRequestContext, who: Caller, path: string, data: object, key: string = randomUUID()) =>
  api.post(`${API_URL}${path}`, { headers: { ...bearer(who.token), "idempotency-key": key }, data });

/** Every page of a list endpoint. */
export async function allPages<T>(who: Caller, path: string, pageSize = 100): Promise<{ items: T[]; total: number; first: Record<string, unknown> }> {
  const items: T[] = [];
  let first: Record<string, unknown> | undefined;
  for (let page = 1; ; page++) {
    const r = await who.get(`${path}${path.includes("?") ? "&" : "?"}page=${page}&pageSize=${pageSize}`);
    expect(r.status(), await body(r)).toBe(200);
    const data = (await r.json()) as { items: T[]; total: number };
    first ??= data as unknown as Record<string, unknown>;
    items.push(...data.items);
    if (data.items.length === 0 || items.length >= data.total) return { items, total: data.total, first };
  }
}

export const SANTA_AURELIA = CITY.santaAurelia;
