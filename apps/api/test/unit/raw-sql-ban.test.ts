import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * SEC-14: RLS does not survive SQL injection (the app role can set its own `app.*` context), so raw SQL built
 * from strings is banned in apps/api/src. Use tagged templates (`tx.$queryRaw\`...${value}\``), which bind
 * parameters. The ONE allowed exception is `SET LOCAL ROLE`, which cannot take a bind parameter: it is built by
 * setLocalRoleSql() from an allow-listed name and executed only in db-context.service.ts.
 */
const BANNED: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: "$queryRawUnsafe", pattern: /\$queryRawUnsafe\b/ },
  { name: "$executeRawUnsafe", pattern: /\$executeRawUnsafe\b/ },
  { name: "Prisma.raw", pattern: /\bPrisma\s*\.\s*raw\s*\(/ },
];

/** file (relative to src, "/" separated) → the only line content allowed to use a banned API there. */
const ALLOWED: Readonly<Record<string, RegExp>> = {
  "db/db-context.service.ts": /^\s*await tx\.\$executeRawUnsafe\(roleSql\);\s*$/,
};

interface RawSqlViolation {
  file: string;
  line: number;
  rule: string;
}

/** Pure: finds banned raw-SQL calls in the given sources. */
function findRawSqlViolations(files: ReadonlyArray<{ file: string; source: string }>): RawSqlViolation[] {
  const out: RawSqlViolation[] = [];
  for (const { file, source } of files) {
    source.split("\n").forEach((text, i) => {
      for (const rule of BANNED) {
        if (!rule.pattern.test(text)) continue;
        if (ALLOWED[file]?.test(text)) continue;
        out.push({ file, line: i + 1, rule: rule.name });
      }
    });
  }
  return out;
}

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

function readSources(dir: string): Array<{ file: string; source: string }> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return readSources(path);
    if (!/\.(?:c|m)?[jt]sx?$/.test(entry.name)) return [];
    return [{ file: relative(SRC, path).split("\\").join("/"), source: readFileSync(path, "utf8") }];
  });
}

describe("raw SQL ban (SEC-14)", () => {
  it("apps/api/src uses no unsafe raw SQL outside the SET LOCAL ROLE exception", () => {
    const sources = readSources(SRC);
    expect(sources.length).toBeGreaterThan(10); // the scan really ran over the tree
    expect(findRawSqlViolations(sources)).toEqual([]);
  });

  it("flags each banned form", () => {
    const source = [
      "await tx.$queryRawUnsafe(`SELECT * FROM leads WHERE name = '${name}'`);",
      "await tx.$executeRawUnsafe(sql);",
      "await tx.$queryRaw(Prisma.raw(sql));",
      'await tx["$executeRawUnsafe"](sql);',
      "await tx.$queryRaw`SELECT ${id}`; // safe: tagged template",
    ].join("\n");
    expect(findRawSqlViolations([{ file: "leads/leads.service.ts", source }])).toEqual([
      { file: "leads/leads.service.ts", line: 1, rule: "$queryRawUnsafe" },
      { file: "leads/leads.service.ts", line: 2, rule: "$executeRawUnsafe" },
      { file: "leads/leads.service.ts", line: 3, rule: "Prisma.raw" },
      { file: "leads/leads.service.ts", line: 4, rule: "$executeRawUnsafe" }, // bracket access is caught too
    ]);
  });

  it("the exception is narrow: only the exact role switch, only in db-context.service.ts", () => {
    const ok = "        await tx.$executeRawUnsafe(roleSql);";
    expect(findRawSqlViolations([{ file: "db/db-context.service.ts", source: ok }])).toEqual([]);
    expect(findRawSqlViolations([{ file: "db/db-context.service.ts", source: "await tx.$executeRawUnsafe(userSql);" }])).toHaveLength(1);
    expect(findRawSqlViolations([{ file: "leads/leads.service.ts", source: ok }])).toHaveLength(1);
  });
});
