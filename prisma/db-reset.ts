/**
 * Shared reset logic. Empties every table (TRUNCATE ... CASCADE). Refuses to run against anything that
 * is not a local/dev database unless ALLOW_REMOTE_RESET=1 is set explicitly (a dev or throwaway branch).
 */
import type { PrismaClient } from "@prisma/client";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres", "db"]);

/** True when the database host is one of the local hosts (compose, localhost). */
export function isLocalTarget(url = process.env.DATABASE_URL): boolean {
  return !!url && LOCAL_HOSTS.has(new URL(url).hostname);
}

export function assertSafeTarget(url = process.env.DATABASE_URL): void {
  if (!url) throw new Error("DATABASE_URL is not set");
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to reset: NODE_ENV=production");
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host) && process.env.ALLOW_REMOTE_RESET !== "1") {
    throw new Error(
      `Refusing to reset non-local database host "${host}". Set ALLOW_REMOTE_RESET=1 only for a dev or throwaway branch.`,
    );
  }
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  assertSafeTarget();
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (rows.length === 0) return;
  const list = rows.map((r) => `"public"."${r.tablename}"`).join(", ");
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

