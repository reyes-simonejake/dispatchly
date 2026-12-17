import { Injectable } from "@nestjs/common";
import type { BookingResult, CreateBookingInput } from "@dispatchly/shared";
import type { Principal } from "../auth/principal.js";
import { extractSqlState } from "../common/db-errors.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { loadManagerJob } from "../jobs/job-loader.js";
import { eligibleCrew, problem } from "../jobs/jobs.service.js";
import { readLines } from "../quotes/quote-mapper.js";
import { serviceIdOfLines } from "../quotes/quote-policy.js";
import { insertLeadEvent } from "../routing/lead-writes.js";
import { ScheduleGuard } from "../scheduling/schedule-guard.js";
import { endFromDuration, slotProblem } from "../scheduling/slots.js";

const OPEN_LEAD_STATUSES = ["NEW", "ASSIGNED", "CONTACTED", "QUOTED"] as const;

/**
 * Books an ACCEPTED quote (demo step 5): booking CONFIRMED, job SCHEDULED, the service's checklist copied, crew assigned, lead BOOKED. All of it
 * runs in the request's single transaction, so a refused crew member (conflict) leaves nothing behind: repeat the call with an override reason.
 */
@Injectable()
export class BookingsService {
  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
    private readonly guard: ScheduleGuard,
  ) {}

  private async serviceOfQuoteLines(tx: Tx, lines: unknown): Promise<string | null> {
    const parsed = readLines(lines);
    const ids = [...new Set(parsed.flatMap((l) => (l.priceItemId ? [l.priceItemId] : [])))];
    if (ids.length === 0) return null;
    const items = await tx.priceItem.findMany({ where: { id: { in: ids } }, select: { id: true, serviceId: true, kind: true } });
    return serviceIdOfLines(parsed, new Map(items.map((i) => [i.id, i])));
  }

  async create(input: CreateBookingInput, principal: Principal, now: Date = new Date()): Promise<BookingResult> {
    const tx = this.db.tx;
    const quote = await tx.quote.findFirst({
      where: { id: input.quoteId, deletedAt: null },
      select: { id: true, status: true, customerId: true, cityId: true, companyId: true, leadId: true, lines: true, addressId: true, lead: { select: { serviceId: true, status: true } } },
    });
    if (!quote) throw problem(404, "Not Found", "not_found", "The quote does not exist or you cannot access it.");
    if (quote.status !== "ACCEPTED") throw problem(409, "Conflict", "quote_not_accepted", "Only an accepted quote can be booked.");
    if (await tx.booking.findFirst({ where: { quoteId: quote.id }, select: { id: true } })) throw problem(409, "Conflict", "booking_exists", "This quote is already booked.");

    // The service: what the caller chose, else the lead's, else the one the quote's price-list lines belong to.
    const serviceId = input.serviceId ?? quote.lead?.serviceId ?? (await this.serviceOfQuoteLines(tx, quote.lines));
    if (!serviceId) throw problem(422, "Unprocessable Content", "service_required", "Choose the service to book: this quote has no lead and no price-list line to take it from.");
    const service = await tx.service.findFirst({ where: { id: serviceId, active: true }, select: { id: true, name: true, defaultDurationMin: true } });
    if (!service) throw problem(422, "Unprocessable Content", "service_not_found", "That service does not exist or is no longer offered.");

    const start = new Date(input.startsAt);
    const end = input.endsAt ? new Date(input.endsAt) : endFromDuration(start, service.defaultDurationMin);
    if (slotProblem(start, end)) throw problem(422, "Unprocessable Content", "invalid_slot", "The end must be after the start, within 12 hours.");

    // Address: a saved one of THIS customer in THIS city (the one chosen, else the quote's own), or a new one.
    let addressId: string;
    let postcode: string;
    const savedId = input.address ? undefined : (input.addressId ?? quote.addressId ?? undefined);
    if (!input.address && !savedId) throw problem(422, "Unprocessable Content", "address_required", "Choose where the work happens: this quote has no address.");
    if (savedId) {
      const a = await tx.address.findFirst({ where: { id: savedId, customerId: quote.customerId, cityId: quote.cityId, deletedAt: null }, select: { id: true, postcode: true } });
      if (!a && !input.addressId) throw problem(422, "Unprocessable Content", "address_required", "The quote's address was removed. Choose where the work happens.");
      if (!a) throw problem(422, "Unprocessable Content", "address_not_found", "That address does not belong to this customer.");
      addressId = a.id;
      postcode = a.postcode;
    } else {
      const n = input.address!;
      const created = await tx.address.create({
        data: { companyId: quote.companyId, cityId: quote.cityId, customerId: quote.customerId, label: n.label ?? null, line1: n.line1, line2: n.line2 ?? null, postcode: n.postcode, contactName: n.contactName ?? null, accessNotes: n.accessNotes ?? null, latitude: n.latitude ?? null, longitude: n.longitude ?? null },
        select: { id: true },
      });
      addressId = created.id;
      postcode = n.postcode;
      await this.audit.record({ action: "CREATE", entity: "address", entityId: created.id, cityId: quote.cityId, after: { customerId: quote.customerId } });
    }

    const warnings: string[] = [];
    const area = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT app_in_service_area(${quote.cityId}::uuid, ${serviceId}::uuid, ${postcode}) AS ok`;
    if (area[0]?.ok === false) {
      if (!input.allowOutsideArea) throw problem(422, "Unprocessable Content", "outside_service_area", "This address is outside the area the city serves for this service.");
      warnings.push("Booked outside the service area on purpose.");
    }

    const crew: Array<{ id: string; name: string }> = [];
    for (const userId of input.crewUserIds) {
      const person = await eligibleCrew(tx, userId, quote.cityId, serviceId);
      if (!person) throw problem(422, "Unprocessable Content", "crew_not_eligible", "One of those people is not active crew for this city and service.");
      crew.push(person);
    }

    let bookingId: string;
    try {
      bookingId = (await tx.booking.create({ data: { companyId: quote.companyId, cityId: quote.cityId, quoteId: quote.id, customerId: quote.customerId, addressId, status: "CONFIRMED", startsAt: start, endsAt: end }, select: { id: true } })).id;
    } catch (err) {
      if (extractSqlState(err) === "23505") throw problem(409, "Conflict", "booking_exists", "This quote is already booked.");
      throw err;
    }
    const job = await tx.job.create({
      data: { companyId: quote.companyId, cityId: quote.cityId, serviceId, customerId: quote.customerId, addressId, bookingId, status: "SCHEDULED", scheduledStart: start, scheduledEnd: end },
      select: { id: true, reference: true },
    });
    await tx.$queryRaw`SELECT app_job_checklist_apply(${job.id}::uuid) AS n`;
    await this.audit.record({ action: "CREATE", entity: "booking", entityId: bookingId, cityId: quote.cityId, after: { quoteId: quote.id, startsAt: start.toISOString(), endsAt: end.toISOString() } });
    await this.audit.record({ action: "CREATE", entity: "job", entityId: job.id, cityId: quote.cityId, after: { reference: job.reference, status: "SCHEDULED", bookingId } });

    if (crew.length > 0) {
      const { value: assignmentIds, overrideIds } = await this.guard.run({
        tx,
        role: principal.role,
        jobId: job.id,
        cityId: quote.cityId,
        start,
        end,
        people: crew.map((c) => ({ userId: c.id, name: c.name })),
        override: input.override,
        statement: async () => {
          const ids: string[] = [];
          for (const [i, c] of crew.entries()) {
            ids.push((await tx.jobAssignment.create({ data: { companyId: quote.companyId, cityId: quote.cityId, jobId: job.id, userId: c.id, isLead: i === 0 }, select: { id: true } })).id);
          }
          return ids;
        },
      });
      for (const [i, c] of crew.entries()) {
        await this.audit.record({
          action: overrideIds.length ? "OVERRIDE" : "CREATE",
          entity: "job_assignment",
          entityId: assignmentIds[i]!,
          cityId: quote.cityId,
          after: { jobId: job.id, userId: c.id, isLead: i === 0, overridden: overrideIds.length > 0 },
          ...(input.override ? { reason: input.override.reason } : {}),
        });
      }
    }

    if (quote.leadId && quote.lead && (OPEN_LEAD_STATUSES as readonly string[]).includes(quote.lead.status)) {
      await tx.lead.updateMany({ where: { id: quote.leadId }, data: { status: "BOOKED" } });
      await insertLeadEvent(tx, { companyId: quote.companyId, cityId: quote.cityId, leadId: quote.leadId, kind: "STATUS", text: `Booked as ${job.reference}.`, actorId: principal.userId, at: now });
    }

    const detail = await loadManagerJob(tx, job.id, principal.userId);
    if (!detail) throw new Error("job vanished after create");
    return { bookingId, status: "CONFIRMED", job: detail, warnings };
  }
}
