/**
 * CLI: empties the database (guarded, see db-reset.ts).
 *
 *   pnpm --filter @dispatchly/db reset          # empty
 *   pnpm --filter @dispatchly/db reseed         # empty, then seed
 */
import { PrismaClient } from "@prisma/client";
import { resetDatabase } from "./db-reset.ts";
import { seed } from "./seed.ts";

const prisma = new PrismaClient();
try {
  await resetDatabase(prisma);
  console.log("database reset");
  if (process.argv.includes("--seed")) await seed(prisma);
} finally {
  await prisma.$disconnect();
}
