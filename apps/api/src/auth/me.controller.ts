import { Controller, Get, Req } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Session } from "@dispatchly/shared";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { ProblemException } from "../common/problem-details.js";
import { DbContextService } from "../db/db-context.service.js";
import type { AuthenticatedRequest } from "./request.js";

@ApiTags("auth")
@ApiBearerAuth()
@Controller("me")
export class MeController {
  constructor(private readonly db: DbContextService) {}

  /** Who is signed in. Reads the user row through RLS inside the request transaction. */
  @Get()
  @ApiOkResponse({ description: "The signed-in user and their scope.", schema: zodToOpenApi(Session) })
  @ApiResponse({ status: 401, ...problemResponse("Missing, invalid or expired token, or the user is inactive.") })
  async me(@Req() req: AuthenticatedRequest): Promise<Session> {
    const principal = req.principal!;
    const user = await this.db.tx.user.findFirst({
      where: { id: principal.userId, deletedAt: null },
      select: { id: true, companyId: true, name: true, email: true, role: true, active: true, cities: { select: { cityId: true } } },
    });
    if (!user || !user.active || user.role !== principal.role) {
      throw new ProblemException({ type: "about:blank", title: "Unauthorized", status: 401, detail: "Sign in to continue.", code: "inactive_user" });
    }
    return Session.parse({
      user: {
        id: user.id,
        companyId: user.companyId,
        name: user.name,
        email: user.email,
        role: user.role,
        cityIds: user.cities.map((c) => c.cityId),
      },
      allCities: user.role === "ADMIN",
      expiresAt: (req.tokenExpiresAt ?? new Date()).toISOString(),
    });
  }
}
