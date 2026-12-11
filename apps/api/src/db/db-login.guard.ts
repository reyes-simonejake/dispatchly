import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { PrismaService } from "./prisma.service.js";

export interface DbLoginPowers {
  superuser: boolean;
  bypassRls: boolean;
  ownsTables: boolean;
}

/**
 * What a login could do: its own attributes and those of every role it can switch to. `login` defaults to the
 * connected one (`session_user`); tests name another.
 */
export async function readDbLoginPowers(db: Pick<PrismaService, "$queryRaw">, login: string | null = null): Promise<DbLoginPowers | undefined> {
  const rows = await db.$queryRaw<DbLoginPowers[]>`
    SELECT coalesce(bool_or(r.rolsuper), false) AS "superuser",
           coalesce(bool_or(r.rolbypassrls), false) AS "bypassRls",
           coalesce(bool_or(EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname = 'public' AND t.tableowner = r.rolname)), false) AS "ownsTables"
      FROM pg_roles r
     WHERE pg_has_role(coalesce(${login}::name, session_user), r.oid, 'MEMBER')`;
  return rows[0];
}

/** Pure. Why this login must not run the API, or null. Anything that is not three clear "no" answers is refused. */
export function dbLoginProblem(powers: DbLoginPowers | undefined): string | null {
  if (!powers) return "its powers could not be read";
  const has = [
    powers.superuser !== false && "superuser",
    powers.bypassRls !== false && "BYPASSRLS",
    powers.ownsTables !== false && "table owner",
  ].filter(Boolean);
  return has.length === 0 ? null : `it is, or can become, a ${has.join(", ")}`;
}

/**
 * SEC-08: row level security does not hold against a superuser, a BYPASSRLS role or the table owner, so a
 * production API refuses to start on such a DATABASE_URL (or when it cannot check). Development and test keep
 * running on the local owner login with a warning; `SET LOCAL ROLE` still applies RLS to every request there.
 */
@Injectable()
export class DbLoginGuard implements OnModuleInit {
  private readonly log = new Logger(DbLoginGuard.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.NODE_ENV !== "production") return;
    let problem: string | null;
    try {
      problem = dbLoginProblem(await readDbLoginPowers(this.prisma));
    } catch (err) {
      // The driver's message can hold the connection string: only the error's name leaves here.
      this.log.error({ msg: "database login check failed", name: (err as Error).name });
      problem = "the database could not be reached to check it";
    }
    if (problem) throw new Error(`Refusing to start: the DATABASE_URL login must not be a superuser, BYPASSRLS or table owner, and ${problem}. Use dispatchly_api.`);
  }
}
