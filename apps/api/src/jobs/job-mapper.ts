import {
  CrewJobDetail as CrewJobDetailSchema,
  type CrewJobDetail,
  type CrewJobView,
  type JobAddress,
  type JobChecklistItem,
  type JobDetail,
  type JobPhoto,
  type JobSummary,
  type PhotoMimeType,
} from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import { checklistProgress } from "./job-state.js";
import { siteWindow } from "./site-window.js";

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// ───────────── what each audience may load ─────────────

/** Managers: the whole job. */
export const MANAGER_JOB_INCLUDE = {
  service: { select: { name: true } },
  customer: { select: { id: true, name: true } },
  address: true,
  booking: { select: { id: true, quote: { select: { id: true, totalMinor: true } } } },
  assignments: { select: { userId: true, isLead: true, user: { select: { name: true, role: true } } }, orderBy: [{ isLead: "desc" }, { createdAt: "asc" }] },
  checklist: { orderBy: [{ sort: "asc" }, { label: "asc" }] },
  photos: { where: { deletedAt: null }, orderBy: { createdAt: "asc" } },
  statusEvents: { orderBy: { at: "asc" }, include: { actor: { select: { name: true } } } },
  overrides: { orderBy: { createdAt: "asc" }, include: { user: { select: { name: true } }, actor: { select: { name: true } } } },
} satisfies Prisma.JobInclude;
export type ManagerJobRow = Prisma.JobGetPayload<{ include: typeof MANAGER_JOB_INCLUDE }>;

/**
 * Crew (STAFF and SUBCONTRACTOR): an explicit SELECT, never `include`. There is no customer, booking, quote, invoice, assignment or user
 * relation here at all, so no price, payout, customer contact or other crew member can reach the response however the mapper changes.
 */
export const CREW_JOB_SELECT = {
  id: true,
  reference: true,
  status: true,
  scheduledStart: true,
  scheduledEnd: true,
  startedAt: true,
  completedAt: true,
  cancelledAt: true,
  onSiteMinutes: true,
  notes: true,
  cancelReason: true,
  service: { select: { name: true } },
  // SEC-32: NOT a relation. The site row is hidden by RLS outside its window and a required relation would make Prisma throw for the whole job.
  // It is loaded separately (CREW_ADDRESS_SELECT) and a missing row means hidden.
  addressId: true,
  checklist: { select: { id: true, label: true, sort: true, required: true, done: true, doneAt: true }, orderBy: [{ sort: "asc" }, { label: "asc" }] },
  photos: { where: { deletedAt: null }, select: { id: true, kind: true, status: true, mimeType: true, sizeBytes: true, caption: true, takenAt: true, createdAt: true, uploadedById: true }, orderBy: { createdAt: "asc" } },
  statusEvents: { select: { id: true, fromStatus: true, toStatus: true, at: true, actorId: true }, orderBy: { at: "asc" } },
} satisfies Prisma.JobSelect;
export type CrewJobRow = Prisma.JobGetPayload<{ select: typeof CREW_JOB_SELECT }>;

/** The site of a job as the crew may see it: no id, no customer. Read with `address.findMany({ where: { id: { in } } })`: a hidden row is just absent. */
export const CREW_ADDRESS_SELECT = { id: true, line1: true, line2: true, postcode: true, contactName: true, accessNotes: true, latitude: true, longitude: true } satisfies Prisma.AddressSelect;
export type CrewAddressRow = Prisma.AddressGetPayload<{ select: typeof CREW_ADDRESS_SELECT }>;
export type CrewAddressById = ReadonlyMap<string, CrewAddressRow>;

// ───────────── pure mappers ─────────────

const checklistItem = (c: { id: string; label: string; sort: number; required: boolean; done: boolean; doneAt: Date | null }): JobChecklistItem => ({
  id: c.id,
  label: c.label,
  sort: c.sort,
  required: c.required,
  done: c.done,
  doneAt: iso(c.doneAt),
});

const photo = (p: { id: string; kind: "BEFORE" | "AFTER"; status: "PENDING" | "READY"; mimeType: string; sizeBytes: number; caption: string | null; takenAt: Date | null; createdAt: Date; uploadedById: string | null }, viewerId: string): JobPhoto => ({
  id: p.id,
  kind: p.kind,
  status: p.status,
  mimeType: p.mimeType as PhotoMimeType,
  sizeBytes: p.sizeBytes,
  caption: p.caption,
  takenAt: iso(p.takenAt),
  createdAt: p.createdAt.toISOString(),
  mine: p.uploadedById === viewerId,
});

export const toJobPhoto = photo;

type SummaryRow = Pick<ManagerJobRow, "id" | "reference" | "status" | "cityId" | "serviceId" | "customerId" | "scheduledStart" | "scheduledEnd" | "service" | "customer" | "address" | "assignments" | "checklist" | "booking">;

const addressLine = (a: { line1: string; postcode: string }) => `${a.line1}, ${a.postcode}`.slice(0, 300);

export function toJobSummary(row: SummaryRow): JobSummary {
  const progress = checklistProgress(row.checklist);
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    cityId: row.cityId,
    serviceId: row.serviceId,
    serviceName: row.service.name,
    customerId: row.customerId,
    customerName: row.customer?.name ?? "Customer",
    addressLine: addressLine(row.address),
    scheduledStart: row.scheduledStart.toISOString(),
    scheduledEnd: row.scheduledEnd.toISOString(),
    assignees: row.assignments.map((a) => ({ userId: a.userId, name: a.user.name, kind: a.user.role === "SUBCONTRACTOR" ? "SUBCONTRACTOR" : "STAFF", isLead: a.isLead })),
    priceMinor: row.booking?.quote?.totalMinor ?? null,
    checklistDone: progress.done,
    checklistTotal: progress.total,
  };
}

const address = (a: ManagerJobRow["address"]): JobAddress => ({
  id: a.id,
  line1: a.line1,
  line2: a.line2,
  postcode: a.postcode,
  contactName: a.contactName,
  accessNotes: a.accessNotes,
  latitude: a.latitude,
  longitude: a.longitude,
});

export function toJobDetail(row: ManagerJobRow, viewerId: string): JobDetail {
  return {
    ...toJobSummary(row),
    bookingId: row.booking?.id ?? null,
    quoteId: row.booking?.quote?.id ?? null,
    address: address(row.address),
    startedAt: iso(row.startedAt),
    completedAt: iso(row.completedAt),
    onSiteMinutes: row.onSiteMinutes,
    cancelledAt: iso(row.cancelledAt),
    cancelReason: row.cancelReason,
    notes: row.notes,
    checklist: row.checklist.map(checklistItem),
    photos: row.photos.map((p) => photo(p, viewerId)),
    events: row.statusEvents.map((e) => ({ id: e.id, from: e.fromStatus, to: e.toStatus, at: e.at.toISOString(), actorName: e.actor?.name ?? null })),
    overrides: row.overrides.map((o) => ({ userId: o.userId, userName: o.user.name, reason: o.reason, actorName: o.actor.name, at: o.createdAt.toISOString() })),
  };
}

/**
 * SEC-32: the address is shown only when the database returned the row AND the window is open (defence in depth: the API never relies on RLS
 * alone, and the window also tells the client when the address appears). Hidden = `address: null`, `site.visible: false`, still a 200.
 */
export function toCrewJob(row: CrewJobRow, addresses: CrewAddressById, now: Date = new Date()): CrewJobView {
  const progress = checklistProgress(row.checklist);
  const window = siteWindow({ status: row.status, scheduledStart: row.scheduledStart, completedAt: row.completedAt, cancelledAt: row.cancelledAt }, now);
  const found = window.visible ? addresses.get(row.addressId) : undefined;
  const address = found ? { line1: found.line1, line2: found.line2, postcode: found.postcode, contactName: found.contactName, accessNotes: found.accessNotes, latitude: found.latitude, longitude: found.longitude } : null;
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    serviceName: row.service.name,
    scheduledStart: row.scheduledStart.toISOString(),
    scheduledEnd: row.scheduledEnd.toISOString(),
    address,
    site: { ...window, visible: address !== null },
    startedAt: iso(row.startedAt),
    completedAt: iso(row.completedAt),
    onSiteMinutes: row.onSiteMinutes,
    notes: row.notes,
    cancelReason: row.cancelReason,
    checklistDone: progress.done,
    checklistTotal: progress.total,
    requiredRemaining: progress.requiredRemaining,
  };
}

/** Parsed through the STRICT crew schema on the way out: an unexpected field fails here instead of reaching a subcontractor. */
export function toCrewJobDetail(row: CrewJobRow, addresses: CrewAddressById, viewerId: string, now: Date = new Date()): CrewJobDetail {
  return CrewJobDetailSchema.parse({
    ...toCrewJob(row, addresses, now),
    checklist: row.checklist.map(checklistItem),
    photos: row.photos.map((p) => photo(p, viewerId)),
    events: row.statusEvents.map((e) => ({ id: e.id, from: e.fromStatus, to: e.toStatus, at: e.at.toISOString(), byMe: e.actorId === viewerId })),
  });
}
