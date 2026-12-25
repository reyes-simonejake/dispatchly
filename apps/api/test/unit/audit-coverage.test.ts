import "reflect-metadata";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RequestMethod } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { AUDIT_EXEMPT, AUDITED } from "../../src/common/audited.js";
import { IS_PUBLIC, ROLES } from "../../src/auth/decorators.js";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? controllerFiles(p) : name.endsWith(".controller.ts") ? [p] : [];
  });
}

interface Route {
  where: string;
  method: RequestMethod;
  isPublic: boolean;
  audited: boolean;
  exempt: boolean;
  hasRoles: boolean;
}

async function allRoutes(): Promise<Route[]> {
  const routes: Route[] = [];
  for (const file of controllerFiles(SRC)) {
    const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const exported of Object.values(mod)) {
      if (typeof exported !== "function" || Reflect.getMetadata("path", exported) === undefined) continue;
      for (const name of Object.getOwnPropertyNames(exported.prototype)) {
        const handler = (exported.prototype as Record<string, unknown>)[name];
        if (name === "constructor" || typeof handler !== "function") continue;
        const method = Reflect.getMetadata("method", handler) as RequestMethod | undefined;
        if (method === undefined) continue;
        routes.push({
          where: `${relative(SRC, file)}#${exported.name}.${name}`,
          method,
          isPublic: Reflect.getMetadata(IS_PUBLIC, handler) === true || Reflect.getMetadata(IS_PUBLIC, exported) === true,
          audited: Reflect.getMetadata(AUDITED, handler) !== undefined || Reflect.getMetadata(AUDITED, exported) !== undefined,
          exempt: Reflect.getMetadata(AUDIT_EXEMPT, handler) === true || Reflect.getMetadata(AUDIT_EXEMPT, exported) === true,
          hasRoles: Reflect.getMetadata(ROLES, handler) !== undefined || Reflect.getMetadata(ROLES, exported) !== undefined,
        });
      }
    }
  }
  return routes;
}

const SAFE = new Set([RequestMethod.GET, RequestMethod.HEAD, RequestMethod.OPTIONS]);

describe("audit coverage: every mutation is audited (SPEC 4.13)", () => {
  it("finds the controllers (guards against the walker silently seeing nothing)", async () => {
    const routes = await allRoutes();
    expect(routes.length).toBeGreaterThan(5);
    expect(routes.some((r) => r.where.includes("AuthController.login"))).toBe(true);
  }, 30_000); // the first call loads every module of the app: over 5 s on a busy machine

  it("every authenticated POST/PUT/PATCH/DELETE route declares @Audited or @AuditExempt", async () => {
    const missing = (await allRoutes()).filter((r) => !SAFE.has(r.method) && !r.isPublic && !r.audited && !r.exempt).map((r) => r.where);
    expect(missing, `add @Audited({ entity, action }) to: ${missing.join(", ")}`).toEqual([]);
  });

  it("every authenticated route says which roles may call it, except /me", async () => {
    const open = (await allRoutes()).filter((r) => !r.isPublic && !r.hasRoles && !r.where.includes("MeController") && !r.where.includes("AuthController.logoutAll")).map((r) => r.where);
    expect(open, `add @Roles(...) to: ${open.join(", ")}`).toEqual([]);
  });
});
