import type { JobDetail } from "@dispatchly/shared";
import type { Tx } from "../db/db-context.service.js";
import { MANAGER_JOB_INCLUDE, toJobDetail } from "./job-mapper.js";

/** Loads one job the way managers see it, or null when it does not exist or RLS hides it. */
export async function loadManagerJob(tx: Tx, id: string, viewerId: string): Promise<JobDetail | null> {
  const row = await tx.job.findFirst({ where: { id, deletedAt: null }, include: MANAGER_JOB_INCLUDE });
  return row ? toJobDetail(row, viewerId) : null;
}
