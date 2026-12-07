import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { LeadStatus } from "@dispatchly/shared";
import { api } from "@/api";
import type { Lead } from "@/api/types";
import { LEAD_STATUS } from "@/components/status";
import { useLookups } from "@/lib/lookups";
import { invalidate, patchLists, undoToast } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

const isOpenStatus = (s: LeadStatus) => s === "NEW" || s === "ASSIGNED";

/** Local timeline line, shown at once; the server's own copy replaces it on refetch. */
const localEvent = (kind: NonNullable<Lead["events"]>[number]["kind"], text: string, by: string) => ({ id: `local-${Date.now()}`, kind, at: new Date().toISOString(), text, by });

/**
 * Inquiry changes: status, owner and replies. Each shows on screen straight away,
 * rolls back if the server refuses, and (apart from replies) offers Undo.
 */
export function useLeadMutations() {
  const { persona } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const key = [persona.id, "leads"];
  const settle = () => invalidate(queryClient, persona.id, "leads", "dashboard", "notifications");

  const status = useMutation({
    mutationFn: ({ lead, status }: { lead: Lead; status: LeadStatus; undo?: boolean }) => api.leads.setStatus(lead.id, status),
    onMutate: async ({ lead, status }) => ({
      rollback: await patchLists<Lead>(queryClient, key, (rows) =>
        rows.map((l) =>
          l.id === lead.id
            ? { ...l, status, firstReplyAt: l.firstReplyAt ?? (isOpenStatus(status) ? null : new Date().toISOString()), events: [...(l.events ?? []), localEvent("STATUS", `Marked as ${LEAD_STATUS[status].label}`, persona.name)] }
            : l,
        ),
      ),
    }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (_r, { lead, status: next, undo }) => {
      if (undo) return toast.success(`${lead.customerName} is back to ${LEAD_STATUS[next].label}`);
      undoToast(`${lead.customerName}: ${LEAD_STATUS[next].label}`, () => status.mutate({ lead: { ...lead, status: next }, status: lead.status, undo: true }));
    },
    onSettled: settle,
  });

  /** `before` maps each lead to its previous owner, so Undo puts every one back. */
  const assign = useMutation({
    mutationFn: ({ leads, assigneeId }: { leads: Lead[]; assigneeId: string | null; undo?: boolean }) => api.leads.assign(leads.map((l) => l.id), assigneeId),
    onMutate: async ({ leads, assigneeId }) => {
      const ids = new Set(leads.map((l) => l.id));
      return {
        rollback: await patchLists<Lead>(queryClient, key, (rows) =>
          rows.map((l) => (ids.has(l.id) ? { ...l, assigneeId, status: l.status === "NEW" && assigneeId ? "ASSIGNED" : l.status } : l)),
        ),
      };
    },
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (_r, { leads, assigneeId, undo }) => {
      if (undo) return toast.success("Put back to who had them before");
      const who = lk.person(assigneeId) ?? "No one";
      const what = leads.length === 1 ? (leads[0]?.customerName ?? "1 inquiry") : `${leads.length} inquiries`;
      undoToast(`${who} is now looking after ${what}`, async () => {
        // Group by previous owner: one request per owner.
        const byOwner = new Map<string | null, Lead[]>();
        for (const l of leads) byOwner.set(l.assigneeId, [...(byOwner.get(l.assigneeId) ?? []), l]);
        for (const [owner, list] of byOwner) await assign.mutateAsync({ leads: list.map((l) => ({ ...l, assigneeId })), assigneeId: owner, undo: true }).catch(() => undefined);
      });
    },
    onSettled: settle,
  });

  const reply = useMutation({
    mutationFn: ({ lead, message }: { lead: Lead; message: string }) => api.leads.reply(lead.id, message),
    onMutate: async ({ lead, message }) => ({
      rollback: await patchLists<Lead>(queryClient, key, (rows) =>
        rows.map((l) =>
          l.id === lead.id
            ? { ...l, status: isOpenStatus(l.status) ? "CONTACTED" : l.status, firstReplyAt: l.firstReplyAt ?? new Date().toISOString(), events: [...(l.events ?? []), localEvent("REPLIED", `Sent a message: “${message}”`, persona.name)] }
            : l,
        ),
      ),
    }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (_r, { lead }) => toast.success(`Message sent to ${lead.customerName}`, { description: "It’s in their timeline. In the demo nothing is really sent." }),
    onSettled: settle,
  });

  return { status, assign, reply };
}
