import type { BuildPayRunInput, CreateCommissionRuleInput, PayAdjustmentInput, PayStatementDetail } from "@dispatchly/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError } from "@/api/client";
import { p4c } from "@/api/phase4c";
import { queries } from "@/api/queries";
import { formatMoney } from "@/lib/format";
import { attempts, isUnknownOutcome } from "@/lib/money-attempts";
import { invalidate } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

/**
 * Changes to pay. Nothing is optimistic: the screen shows what the server answered, then reads it again.
 * `networkMode: "always"`: offline fails at once, instead of approving pay later by itself.
 */
export function usePayMutations() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const settle = () => invalidate(queryClient, persona.id, "pay", "payouts");
  /** The answer is the whole statement, so it is on screen before the lists have been read again. */
  const show = (statement: PayStatementDetail) => queryClient.setQueryData(queries.payStatement(persona.id, statement.id).queryKey, statement);
  const money = { networkMode: "always", onSettled: settle } as const;

  const build = useMutation({ ...money, mutationFn: (input: BuildPayRunInput) => p4c.runs.build(input) });

  const addAdjustment = useMutation({
    ...money,
    mutationFn: ({ statementId, input, scope }: { statementId: string; input: PayAdjustmentInput; scope: string }) =>
      // One key per thing the person asked for: sending it again after no answer cannot add it twice.
      p4c.statements.addAdjustment(statementId, input, attempts.keyFor(scope, JSON.stringify(input), input)),
    onSuccess: (statement, { scope }) => {
      attempts.done(scope);
      show(statement);
      toast.success("Adjustment added", { description: `${statement.userName} now gets ${formatMoney(statement.payoutMinor)}.` });
    },
    onError: (e, { scope, input }) => attempts.failed(scope, attempts.keyFor(scope, JSON.stringify(input), input), isUnknownOutcome(e)),
  });

  const removeAdjustment = useMutation({
    ...money,
    mutationFn: ({ statementId, lineId }: { statementId: string; lineId: string }) => p4c.statements.removeAdjustment(statementId, lineId),
    onSuccess: (statement) => {
      show(statement);
      toast.success("Adjustment removed");
    },
    onError: (e) => toast.error(e.message),
  });

  const approve = useMutation({
    ...money,
    mutationFn: ({ statementId, expectedNetMinor }: { statementId: string; expectedNetMinor: number }) => p4c.statements.approve(statementId, { expectedNetMinor }),
    onSuccess: (statement) => {
      show(statement);
      toast.success(`Approved ${formatMoney(statement.payoutMinor)} for ${statement.userName}`);
    },
  });

  const markPaid = useMutation({
    ...money,
    mutationFn: (statementId: string) => p4c.statements.markPaid(statementId),
    onSuccess: (statement) => {
      show(statement);
      toast.success(`Recorded as paid to ${statement.userName}`);
    },
  });

  const setPayout = useMutation({
    ...money,
    mutationFn: ({ jobId, userId, payoutMinor }: { jobId: string; userId: string; payoutMinor: number | null }) => p4c.payouts.set(jobId, userId, { payoutMinor }),
    onSuccess: (saved) => {
      if (saved.payoutMinor !== null) toast.success(`${formatMoney(saved.payoutMinor)} agreed with ${saved.userName}`);
      else toast.success(`No agreed amount for ${saved.userName} on this job`, { description: "Their standard rate is used. If they have none, their pay stays blocked until you set an amount." });
    },
  });

  const createRule = useMutation({
    ...money,
    mutationFn: (input: CreateCommissionRuleInput) => p4c.rules.create(input),
    onSuccess: () => toast.success("Rule added"),
  });
  const endRule = useMutation({
    ...money,
    mutationFn: ({ ruleId, effectiveTo }: { ruleId: string; effectiveTo: string }) => p4c.rules.end(ruleId, { effectiveTo }),
    onSuccess: () => toast.success("End date saved"),
  });

  return { build, addAdjustment, removeAdjustment, approve, markPaid, setPayout, createRule, endRule };
}

export const errorCode = (error: unknown) => (error instanceof ApiError ? error.code : undefined);
