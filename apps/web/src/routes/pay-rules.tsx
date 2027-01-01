import { COMMISSION_RULE_WRITE_ROLES, type CommissionRule } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Lock, Percent, Plus } from "lucide-react";
import { useState } from "react";
import { queries } from "@/api/queries";
import { PayTabs } from "@/components/pay/pay-tabs";
import { RuleFormSheet } from "@/components/pay/rule-form-sheet";
import { usePayMutations } from "@/components/pay/use-pay-mutations";
import { EmptyState, LoadingState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatDay } from "@/lib/format";
import { type Lookups, useLookups } from "@/lib/lookups";
import { addDays, localDay, momentFor, rateExplained, rateHeadline, ROLE_PLURAL, ruleState, termsOf, workedExample, type RuleState } from "@/lib/pay-words";
import { useSession } from "@/lib/session";
import { useReturnFocus } from "@/lib/use-return-focus";
import { RouteGate } from "./route-gate";

const GROUPS: { state: RuleState; title: string }[] = [
  { state: "active", title: "In force now" },
  { state: "upcoming", title: "Starting later" },
  { state: "ended", title: "Ended" },
];

const whoWhat = (rule: CommissionRule, lk: Lookups) =>
  `${rule.role === null ? "Cleaners and city managers" : (ROLE_PLURAL[rule.role as keyof typeof ROLE_PLURAL] ?? rule.role)}, ${rule.serviceId === null ? "any cleaning" : lk.service(rule.serviceId)}`;

function RuleRow({ rule, onEnd }: { rule: CommissionRule; onEnd?: () => void }) {
  const lk = useLookups();
  const terms = termsOf(rule);
  const state = ruleState(rule);
  const endWords = rule.effectiveTo ? "Change end" : "End rule";
  return (
    <li className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-[11rem_minmax(0,1fr)_auto] sm:items-center">
      <p className={state === "ended" ? "text-2xl leading-tight font-light text-muted-foreground nums" : "text-2xl leading-tight font-light tracking-[-0.02em] nums"}>{rateHeadline(terms)}</p>
      <div className="grid min-w-0 gap-0.5">
        <p className="text-sm font-medium">{whoWhat(rule, lk)}</p>
        <p className="text-sm text-muted-foreground text-pretty">
          {rateExplained(terms)}. {terms.kind === "FLAT" ? "" : workedExample(terms, 1_000_000)}
        </p>
        <p className="text-xs text-muted-foreground">
          {state === "upcoming" ? "Starts" : "From"} {formatDay(rule.effectiveFrom)}
          {rule.effectiveTo ? `, stops ${formatDay(rule.effectiveTo)}` : ""}
        </p>
        {rule.used ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock aria-hidden className="size-3.5 shrink-0" />
            Already used on pay, so only its end can change.
          </p>
        ) : null}
      </div>
      {onEnd && state !== "ended" ? (
        <Button variant="outline" className="justify-self-start" aria-label={`${endWords} for ${whoWhat(rule, lk)}`} onClick={onEnd}>
          {endWords}
        </Button>
      ) : null}
    </li>
  );
}

function EndDialog({ rule, onClose }: { rule: CommissionRule | null; onClose: () => void }) {
  const returnFocus = useReturnFocus(rule !== null);
  return (
    <Dialog open={rule !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent showCloseButton={false} className="sm:max-w-md" {...returnFocus}>
        {rule ? <EndForm key={rule.id} rule={rule} onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EndForm({ rule, onClose }: { rule: CommissionRule; onClose: () => void }) {
  const lk = useLookups();
  const { endRule } = usePayMutations();
  // A rule that has not started yet cannot stop before the day after it starts.
  const today = localDay();
  const earliest = momentFor(today) > rule.effectiveFrom ? today : addDays(localDay(rule.effectiveFrom), 1);
  const [day, setDay] = useState(rule.effectiveTo ? localDay(rule.effectiveTo) : earliest);
  const valid = day >= earliest && momentFor(day) > rule.effectiveFrom;
  return (
    <form
      noValidate
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !endRule.isPending) endRule.mutate({ ruleId: rule.id, effectiveTo: momentFor(day) }, { onSuccess: onClose });
      }}
    >
      <DialogHeader>
        <DialogTitle>Stop this rule?</DialogTitle>
        <DialogDescription>
          {rateHeadline(termsOf(rule))} for {whoWhat(rule, lk)}. Jobs finished before the date you pick still pay it.
        </DialogDescription>
      </DialogHeader>
      <Field data-invalid={!valid}>
        <FieldLabel htmlFor="end-date">Stops from</FieldLabel>
        <Input id="end-date" type="date" min={earliest} value={day} onChange={(e) => setDay(e.target.value)} aria-invalid={!valid} aria-describedby="end-help" />
        <FieldDescription id="end-help">{!valid ? "Choose a date after it starts, today or later." : earliest === today ? "Choose today to stop it now." : "It has not started yet. The earliest it can stop is the day after it starts."}</FieldDescription>
      </Field>
      {endRule.isError ? (
        <p role="alert" className="rounded-lg bg-muted p-3 text-sm font-medium">
          {endRule.error.message}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Keep it running
        </Button>
        <Button type="submit" variant="destructive" disabled={!valid || endRule.isPending}>
          {endRule.isPending ? "Saving…" : "Stop the rule"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function RulesScreen() {
  const { persona } = useSession();
  const canWrite = COMMISSION_RULE_WRITE_ROLES.includes(persona.role);
  const query = useQuery(queries.commissionRules(persona.id));
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<CommissionRule | null>(null);
  const add = canWrite ? (
    <Button onClick={() => setAdding(true)}>
      <Plus aria-hidden />
      New rule
    </Button>
  ) : null;

  return (
    <>
      <PayTabs />
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] sm:text-[2rem]">Commission rules</h1>
          <p className="mt-1.5 max-w-[65ch] text-sm text-muted-foreground text-pretty">
            What a finished job pays once its invoice is paid. Partner teams get an agreed amount instead.{canWrite ? " To change a rule, stop it and add a new one." : " Only the owner can change these."}
          </p>
        </div>
        {add}
      </header>
      <QueryView
        query={query}
        what="the commission rules"
        loading={<LoadingState label="Loading rules" rows={5} />}
        isEmpty={(d) => d.length === 0}
        empty={<EmptyState icon={Percent} title="No commission rules yet" description="Without a rule, finished jobs pay no commission." action={add ?? undefined} />}
      >
        {(rules) => (
          <div className="grid gap-4">
            {GROUPS.map((g) => {
              const inGroup = rules.filter((r) => ruleState(r) === g.state).sort((a, b) => Number(a.serviceId === null) - Number(b.serviceId === null) || b.effectiveFrom.localeCompare(a.effectiveFrom));
              return inGroup.length === 0 ? null : (
                <section key={g.state} aria-labelledby={`rules-${g.state}`} className="surface-card px-5 pt-4 pb-1 sm:px-6">
                  <h2 id={`rules-${g.state}`} className="text-base font-medium">
                    {g.title}
                  </h2>
                  <ul className="mt-1 divide-y divide-border">
                    {inGroup.map((r) => (
                      <RuleRow key={r.id} rule={r} onEnd={canWrite ? () => (setEnding(r)) : undefined} />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </QueryView>
      <RuleFormSheet open={adding} onClose={() => setAdding(false)} />
      <EndDialog rule={ending} onClose={() => setEnding(null)} />
    </>
  );
}

export default function PayRulesRoute() {
  return (
    <RouteGate routeId="pay">
      <RulesScreen />
    </RouteGate>
  );
}
