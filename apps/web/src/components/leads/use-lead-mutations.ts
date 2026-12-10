import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { InboxLead, LeadDetail, LeadStatus } from "@dispatchly/shared";
import { api } from "@/api";
import { crm } from "@/api/crm";
import { LEAD_STATUS } from "@/components/status";
import { useLookups } from "@/lib/lookups";
import { invalidate, patchLists, undoToast } from "@/lib/optimistic";
import { useSession } from "@/lib/session";

const isOpenStatus = (s: LeadStatus) => s === "NEW" || s === "ASSIGNED";

/**
 * Inquiry changes. `contact` and `reassign` are the contract endpoints (real and demo);
 * `status`, `assign` and `reply` exist only in the demo mock, so the screens hide them otherwise.
 * Status and owner show on screen straight away and roll back if the server refuses.
 */
export function useLeadMutations() {
  const { persona } = useSession();
  const lk = useLookups();
  const queryClient = useQueryClient();
  const key = [persona.id, "leads"];
  const settle = () => invalidate(queryClient, persona.id, "leads", "dashboard", "notifications");

  const status = useMutation({
    mutationFn: ({ lead, status }: { lead: InboxLead; status: LeadStatus; undo?: boolean }) => api.leads.setStatus(lead.id, status),
    onMutate: async ({ lead, status }) => ({
      rollback: await patchLists<InboxLead>(queryClient, key, (rows) =>
        rows.map((l) => (l.id === lead.id ? { ...l, status, firstReplyAt: l.firstReplyAt ?? (isOpenStatus(status) ? null : new Date().toISOString()) } : l)),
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
    mutationFn: ({ leads, assigneeId }: { leads: InboxLead[]; assigneeId: string | null; undo?: boolean }) => api.leads.assign(leads.map((l) => l.id), assigneeId),
    onMutate: async ({ leads, assigneeId }) => {
      const ids = new Set(leads.map((l) => l.id));
      return {
        rollback: await patchLists<InboxLead>(queryClient, key, (rows) =>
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
        const byOwner = new Map<string | null, InboxLead[]>();
        for (const l of leads) byOwner.set(l.assigneeId, [...(byOwner.get(l.assigneeId) ?? []), l]);
        for (const [owner, list] of byOwner) await assign.mutateAsync({ leads: list.map((l) => ({ ...l, assigneeId })), assigneeId: owner, undo: true }).catch(() => undefined);
      });
    },
    onSettled: settle,
  });

  const reply = useMutation({
    mutationFn: ({ lead, message }: { lead: InboxLead; message: string }) => api.leads.reply(lead.id, message),
    onError: (e) => toast.error(e.message),
    onSuccess: (_r, { lead }) => toast.success(`Message sent to ${lead.customerName}`, { description: "It’s in their timeline. In the demo nothing is really sent." }),
    onSettled: settle,
  });

  const detailKey = (leadId: string) => [persona.id, "leads", "detail", leadId];

  const contact = useMutation({
    mutationFn: ({ lead }: { lead: InboxLead }) => crm.leads.contact(lead.id),
    onMutate: async ({ lead }) => ({
      rollback: await patchLists<InboxLead>(queryClient, key, (rows) =>
        rows.map((l) => (l.id === lead.id ? { ...l, status: isOpenStatus(l.status) ? "CONTACTED" : l.status, firstReplyAt: l.firstReplyAt ?? new Date().toISOString() } : l)),
      ),
    }),
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      toast.error(e.message);
    },
    onSuccess: (detail: LeadDetail) => {
      queryClient.setQueryData(detailKey(detail.id), detail);
      toast.success(`First contact with ${detail.customerName} noted`);
    },
    onSettled: settle,
  });

  const reassign = useMutation({
    mutationFn: ({ lead, assigneeId, reason }: { lead: InboxLead; assigneeId: string; assigneeName: string; reason: string }) =>
      crm.leads.reassign(lead.id, { assigneeId, reason }),
    onError: (e) => toast.error(e.message),
    onSuccess: (detail, { assigneeName }) => {
      queryClient.setQueryData(detailKey(detail.id), detail);
      toast.success(`${assigneeName} is now looking after ${detail.customerName}`);
    },
    onSettled: settle,
  });

  return { status, assign, reply, contact, reassign };
}
