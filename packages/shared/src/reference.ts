import { z } from "zod";
import { IsoDateTime, Uuid } from "./common.js";
import { Role } from "./enums.js";

/** Owner: backend. An id and the name to show for it. */
export const NamedRef = z.object({ id: Uuid, name: z.string() });
export type NamedRef = z.infer<typeof NamedRef>;

/** Owner: backend. How many days ahead `AssignablePerson.workingWindows` look. */
export const REFERENCE_AVAILABILITY_DAYS = 14;

/** Owner: backend. Someone a lead can be assigned to. No contact details, pay or capacity. */
export const AssignablePerson = NamedRef.extend({
  role: Role,
  cityIds: z.array(Uuid).max(50),
  serviceIds: z.array(Uuid).max(100),
  /** Additive. The person's working windows (UTC) that overlap the next REFERENCE_AVAILABILITY_DAYS days, soonest first, for suggestions. Not time off or booked jobs: use `/schedule/check`. */
  workingWindows: z.array(z.object({ startsAt: IsoDateTime, endsAt: IsoDateTime })).max(60),
});
export type AssignablePerson = z.infer<typeof AssignablePerson>;

/**
 * Owner: backend. Response of `GET /reference`: the names behind the ids, in the caller's scope. Cities and people
 * are limited to the caller's cities (admin: all); STAFF get only themselves in `people`.
 */
export const ReferenceData = z.object({
  cities: z.array(NamedRef).max(200),
  services: z.array(NamedRef).max(200),
  people: z.array(AssignablePerson).max(1000),
});
export type ReferenceData = z.infer<typeof ReferenceData>;

/** Owner: backend. Response of `GET /public/widgets/:widgetKey`: what the booking form offers. Public on purpose. */
export const WidgetCatalogue = z.object({
  companyName: z.string(),
  cities: z.array(NamedRef).max(200),
  services: z.array(NamedRef).max(200),
});
export type WidgetCatalogue = z.infer<typeof WidgetCatalogue>;
