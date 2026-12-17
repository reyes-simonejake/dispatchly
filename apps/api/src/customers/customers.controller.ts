import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
  AddCustomerNoteInput,
  CreateCustomerInput,
  Customer,
  CustomerAddress,
  CustomerDetail,
  CustomerListQuery,
  CustomerNote,
  FindOrCreateCustomerResult,
  MergeCustomersInput,
  MergeCustomersResult,
  PageQuery,
  paged,
  TimelineItem,
  Uuid,
} from "@dispatchly/shared";
import type { Response } from "express";
import { z } from "zod";
import { CityScoped, CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited, AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { CustomersService } from "./customers.service.js";

/**
 * Customer database. Subcontractors have no access (role guard here, RLS in Postgres). Out-of-scope ids are 404,
 * not 403, so a hand-crafted id never confirms that a customer exists in another city.
 * STAFF see only customers of their own leads and assigned jobs (SEC-17: the service filters, RLS repeats it); on
 * those, only their own leads, never a manager's merge reason, and `lifetimeValueMinor` 0 (invoices are hidden).
 */
@ApiTags("customers")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER", "STAFF")
@Controller("customers")
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @ApiOkResponse({ description: "A page of customers by name. Merged customers are not listed. STAFF: only customers of their own leads and jobs.", schema: zodToOpenApi(paged(Customer)) })
  list(@Query({ schema: CustomerListQuery }) query: CustomerListQuery, @CurrentPrincipal() principal: Principal) {
    return this.customers.list(query, principal);
  }

  /** Find an existing customer by phone, then email, or create one. 201 when created, 200 when matched (nothing is overwritten). */
  @Roles("ADMIN", "CITY_MANAGER")
  @CityScoped({ from: "body", key: "cityId" })
  @AuditExempt() // the service audits creation itself; a match changes nothing and writes nothing
  @Post()
  @ApiCreatedResponse({ description: "Created, or matched an existing customer (200).", schema: zodToOpenApi(FindOrCreateCustomerResult) })
  @ApiResponse({ status: 403, ...problemResponse("`city_forbidden` (wrong city) or `customer_not_added` (ask an administrator).") })
  @ApiResponse({ status: 422, ...problemResponse("`invalid_phone`, `invalid_email` or `invalid_name`.") })
  @ApiResponse({ status: 429, ...problemResponse("Too many creates were refused this hour. See Retry-After.") })
  async create(@Body({ schema: CreateCustomerInput }) body: CreateCustomerInput, @Res({ passthrough: true }) res: Response) {
    const result = await this.customers.findOrCreate(body);
    res.status(result.created ? 201 : 200);
    return result;
  }

  /** Merge a duplicate into the survivor. Managers and admins only. Moves leads, quotes, bookings, jobs, invoices, addresses and notes. No undo. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Audited({ entity: "customer_merge", action: "UPDATE" })
  @Post("merge")
  @HttpCode(200)
  @ApiOkResponse({ description: "Rows moved to the survivor, by kind.", schema: zodToOpenApi(MergeCustomersResult) })
  @ApiResponse({ status: 403, ...problemResponse("`forbidden`: a customer, or any record of the duplicate, is outside your cities. Ask an admin to merge.") })
  @ApiResponse({ status: 404, ...problemResponse("A customer does not exist.") })
  @ApiResponse({ status: 422, ...problemResponse("`same_customer` or `customer_not_live` (already merged or deleted).") })
  merge(@Body({ schema: MergeCustomersInput }) body: MergeCustomersInput) {
    return this.customers.merge(body);
  }

  @Get(":id")
  @ApiOkResponse({ description: "The customer with first-touch attribution, notes and open leads.", schema: zodToOpenApi(CustomerDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such customer in your scope.") })
  get(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.customers.get(id, principal);
  }

  /**
   * The customer's saved addresses, newest first. Use an `id` as the booking `addressId`. Managers and admins only (SEC-39): the rows carry
   * access notes and the site contact, and booking is manager-only. Crew see a job's site through the crew job, inside the SEC-32 window.
   */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get(":id/addresses")
  @ApiOkResponse({ description: "Saved addresses of the customer. Managers and admins only.", schema: zodToOpenApi(z.array(CustomerAddress)) })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`: STAFF and subcontractors cannot list saved addresses.") })
  @ApiResponse({ status: 404, ...problemResponse("No such customer in your scope.") })
  addresses(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.customers.addresses(id, principal);
  }

  @Get(":id/timeline")
  @ApiOkResponse({ description: "Unified timeline, newest first (up to 100 most recent entries per source).", schema: zodToOpenApi(paged(TimelineItem)) })
  @ApiResponse({ status: 404, ...problemResponse("No such customer in your scope.") })
  timeline(@Param("id", { schema: Uuid }) id: string, @Query({ schema: PageQuery }) q: PageQuery, @CurrentPrincipal() principal: Principal) {
    return this.customers.timeline(id, q.page, q.pageSize, principal);
  }

  @Audited({ entity: "customer_note", action: "CREATE" })
  @Post(":id/notes")
  @ApiCreatedResponse({ description: "The note.", schema: zodToOpenApi(CustomerNote) })
  @ApiResponse({ status: 404, ...problemResponse("No such customer in your scope.") })
  addNote(@Param("id", { schema: Uuid }) id: string, @Body({ schema: AddCustomerNoteInput }) body: AddCustomerNoteInput, @CurrentPrincipal() principal: Principal) {
    return this.customers.addNote(id, body, principal);
  }
}
