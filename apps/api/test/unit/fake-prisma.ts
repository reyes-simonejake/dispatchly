import { vi } from "vitest";

/** A stand-in PrismaService: $transaction runs the callback with a recording tx. No database. */
export function createFakePrisma(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ kind: string; sql?: string; values?: unknown[] }> = [];
  const tx = {
    $executeRawUnsafe: vi.fn(async (sql: string) => {
      calls.push({ kind: "unsafe", sql });
      return 0;
    }),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ kind: "raw", sql: strings.join("?"), values });
      return 1;
    }),
    // Also answers the SEC-08 boot check as an unprivileged login.
    $queryRaw: vi.fn(async () => [{ "?column?": 1, superuser: false, bypassRls: false, ownsTables: false }]),
    user: { findFirst: vi.fn(async () => null) },
    auditLog: { create: vi.fn(async () => ({ id: "x" })) },
    ...overrides,
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>, _opts?: unknown) => fn(tx)),
    $queryRaw: tx.$queryRaw,
    $disconnect: vi.fn(async () => undefined),
  };
  return { prisma, tx, calls };
}
