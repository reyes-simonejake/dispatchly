/**
 * SEC-08: when API_DATABASE_URL is set, the API under test must really be on that least-privileged login (not the
 * fixture owner), and must still be able to do its boot-time and request work. Skipped when it is not set.
 */
import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { DbContextService } from "../../src/db/db-context.service.js";
import { PrismaService } from "../../src/db/prisma.service.js";
import { bootApp } from "./app.js";
import { cleanup, F, ownerClient, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
afterAll(async () => {
  await cleanup(owner);
  await owner.$disconnect();
});

describe("the API's own database login", () => {
  it("lists companies for the sweeper through the SYSTEM-only function", async () => {
    await seedFixtures(owner);
    const { app, close } = await bootApp();
    try {
      expect(await app.get(DbContextService).listCompanyIds()).toEqual(expect.arrayContaining([F.company, F.otherCompany]));
    } finally {
      await close();
    }
  });

  it.skipIf(!process.env.API_DATABASE_URL)("is not privileged and is not the owner", async () => {
    const { app, close } = await bootApp();
    try {
      const rows = await app.get(PrismaService).$queryRaw<Array<{ who: string; super: boolean; bypass: boolean }>>`
        SELECT current_user::text AS who, rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
      expect(rows[0]).toEqual({ who: "dispatchly_api", super: false, bypass: false });
    } finally {
      await close();
    }
  });
});
