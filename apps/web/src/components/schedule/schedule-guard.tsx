import { createContext, type ReactNode, use, useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { conflictFrom, type ConflictInfo } from "@/lib/schedule-conflict";
import { ScheduleConflictDialog } from "./conflict-dialog";

/** Thrown when someone looks at a clash and chooses another time. Not an error to show. */
export class ConflictDeclined extends Error {
  constructor() {
    super("Chose another time.");
    this.name = "ConflictDeclined";
  }
}

type Run<T> = (override?: { reason: string }) => Promise<T>;
interface Guard {
  /**
   * Runs a scheduling request. On 409 `schedule_conflict` the clash dialog opens; confirming repeats the SAME request with the
   * reason, cancelling throws ConflictDeclined. Any other failure passes through.
   */
  attempt: <T>(run: Run<T>, what: string) => Promise<T>;
}

const GuardContext = createContext<Guard | null>(null);

interface Open {
  info: ConflictInfo;
  what: string;
  run: Run<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

/** One clash dialog for the whole signed-in app, so every drag, booking and assignment asks the same way. */
export function ScheduleGuardProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const [pending, setPending] = useState(false);

  const attempt = useCallback(<T,>(run: Run<T>, what: string) => {
    return new Promise<T>((resolve, reject) => {
      run().then(resolve, (error: unknown) => {
        const info = conflictFrom(error);
        if (!info) return reject(error);
        setOpen({ info, what, run: run as Run<unknown>, resolve: resolve as (v: unknown) => void, reject });
      });
    });
  }, []);

  const confirm = (reason: string) => {
    const o = open;
    if (!o) return;
    setPending(true);
    o.run({ reason }).then(
      (v) => {
        setPending(false);
        setOpen(null);
        o.resolve(v);
      },
      (error: unknown) => {
        setPending(false);
        const again = conflictFrom(error);
        // Somebody else took the slot in the meantime: show the new list.
        if (again) return setOpen({ ...o, info: again });
        setOpen(null);
        toast.error(error instanceof Error ? error.message : "That didn’t save.");
        o.reject(error);
      },
    );
  };
  const cancel = () => {
    const o = open;
    setOpen(null);
    o?.reject(new ConflictDeclined());
  };

  const value = useMemo<Guard>(() => ({ attempt }), [attempt]);
  return (
    <GuardContext value={value}>
      {children}
      <ScheduleConflictDialog key={open ? open.info.conflicts.map((c) => c.startsAt + c.userId + c.kind).join("|") : "closed"} info={open?.info ?? null} what={open?.what ?? "this time"} pending={pending} onConfirm={confirm} onCancel={cancel} />
    </GuardContext>
  );
}

export function useScheduleGuard(): Guard {
  const guard = use(GuardContext);
  if (!guard) throw new Error("useScheduleGuard must be used inside ScheduleGuardProvider");
  return guard;
}
