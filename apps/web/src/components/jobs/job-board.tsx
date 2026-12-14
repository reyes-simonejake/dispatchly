import {
  type Announcements,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardCode,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  PointerSensor,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useQueryClient } from "@tanstack/react-query";
import { GripVertical, ListChecks, X } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import type { JobStatus } from "@dispatchly/shared";
import { queries } from "@/api/queries";
import type { Job } from "@/api/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { judgeMove, openRequired } from "@/lib/job-rules";
import { useSession } from "@/lib/session";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PersonAvatar } from "@/components/common/person-avatar";
import { JOB_STATUS } from "@/components/status";
import { formatMoney, formatMoneyFit, formatWhen } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { useJobMutations } from "./use-job-mutations";

/** The four steps a job moves through, left to right. Cancelled jobs stay in the list view. */
export const BOARD_COLUMNS = ["SCHEDULED", "IN_PROGRESS", "DONE", "PAID"] as const satisfies readonly JobStatus[];
type Column = (typeof BOARD_COLUMNS)[number];
const isColumn = (v: unknown): v is Column => BOARD_COLUMNS.includes(v as Column);

const HINT: Record<Column, string> = {
  SCHEDULED: "Booked and waiting for the day",
  IN_PROGRESS: "A cleaner is there now",
  DONE: "Finished, not paid yet",
  PAID: "Set when the invoice is paid",
};

/**
 * Keyboard moves: once a card is picked up with Space, Left/Right jump a whole
 * column (not 25 px at a time), Space drops it, Escape puts it back.
 */
const jumpColumns: KeyboardCoordinateGetter = (event, { currentCoordinates, context }) => {
  const dir = event.code === KeyboardCode.Right ? 1 : event.code === KeyboardCode.Left ? -1 : 0;
  if (!dir) return undefined;
  event.preventDefault();
  const { over, active, collisionRect, droppableRects } = context;
  const current = (over?.id ?? active?.data.current?.status) as Column | undefined;
  const index = current ? BOARD_COLUMNS.indexOf(current) : 0;
  const target = BOARD_COLUMNS[Math.min(BOARD_COLUMNS.length - 1, Math.max(0, index + dir))];
  const rect = target ? droppableRects.get(target) : undefined;
  if (!rect || !collisionRect) return currentCoordinates;
  return { x: currentCoordinates.x + (rect.left + rect.width / 2 - (collisionRect.left + collisionRect.width / 2)), y: currentCoordinates.y };
};

function JobCard({ job, lk, now, overlay = false }: { job: Job; lk: Lookups; now: number; overlay?: boolean }) {
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 rounded-xl border border-border bg-(--row-bg) p-3 text-left text-sm transition-[box-shadow,translate,rotate] duration-(--duration-fast)",
        overlay ? "rotate-1 shadow-(--glass-shadow) ring-2 ring-foreground" : "hover:shadow-(--glass-shadow)",
      )}
    >
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate font-medium">{job.customerName}</span>
          <span className="truncate text-xs text-muted-foreground">
            {lk.service(job.serviceId)} · {formatWhen(job.startsAt, now)}
          </span>
        </div>
        <GripVertical aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      </div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <PersonAvatar name={lk.person(job.assigneeId) ?? "?"} size="xs" />
          <span className="truncate">{lk.person(job.assigneeId)}</span>
        </span>
        {job.checklistTotal ? (
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-muted-foreground nums" title={`${job.checklistDone} of ${job.checklistTotal} checklist steps ticked`}>
            <ListChecks aria-hidden className="size-3.5" />
            {job.checklistDone}/{job.checklistTotal}
          </span>
        ) : null}
        {job.priceMinor === undefined ? null : (
          <span title={formatMoney(job.priceMinor)} className="shrink-0 whitespace-nowrap nums">
            {formatMoneyFit(job.priceMinor)}
          </span>
        )}
      </div>
    </div>
  );
}

function DraggableCard({ job, lk, now, onOpen }: { job: Job; lk: Lookups; now: number; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: job.id, data: { status: job.status } });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    listeners?.onKeyDown?.(e);
    if (e.key === "Enter" && !isDragging && !e.defaultPrevented) onOpen();
  };
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onKeyDown={onKeyDown}
      onClick={onOpen}
      aria-roledescription="movable job"
      className={cn("relative cursor-grab touch-none rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:cursor-grabbing", isDragging && "opacity-35")}
    >
      {/* One spoken sentence that starts with the visible name; the card itself is for the eyes. */}
      <span className="sr-only">{`${job.customerName}, ${lk.service(job.serviceId)}, ${formatWhen(job.startsAt, now)}. ${JOB_STATUS[job.status].label}.`}</span>
      <div aria-hidden>
        <JobCard job={job} lk={lk} now={now} />
      </div>
    </div>
  );
}

function BoardColumn({ status, jobs, lk, now, showMoney, onOpen }: { status: Column; jobs: Job[]; lk: Lookups; now: number; showMoney: boolean; onOpen: (j: Job) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const spec = JOB_STATUS[status];
  const Icon = spec.icon;
  const total = jobs.reduce((s, j) => s + (j.priceMinor ?? 0), 0);
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={`col-${status}`}
      className={cn(
        "flex min-h-72 min-w-0 flex-col gap-3 rounded-(--radius-card-size) border border-transparent bg-muted/70 p-3 transition-[background-color,border-color] duration-(--duration-fast)",
        isOver && "border-foreground/40 bg-accent-soft",
      )}
    >
      <header className="grid gap-0.5 px-1">
        <h2 id={`col-${status}`} className="flex items-center gap-2 text-sm font-medium">
          {Icon ? <Icon aria-hidden className="size-4" /> : null}
          {spec.label}
          <span className="grid h-5 min-w-5 place-items-center rounded-full bg-card px-1.5 text-[11px] nums">{jobs.length}</span>
        </h2>
        <p className="truncate text-xs text-muted-foreground">
          {HINT[status]}
          {showMoney && jobs.length ? <span className="nums"> · {formatMoneyFit(total)}</span> : null}
        </p>
      </header>
      <ul className="-mx-1 grid grid-cols-[minmax(0,1fr)] max-h-[calc(100svh-22rem)] min-h-24 content-start gap-2 overflow-y-auto px-1 pb-1">
        {jobs.length === 0 ? (
          <li className="grid h-20 place-items-center rounded-xl border border-dashed border-border text-xs text-muted-foreground">Drop a job here</li>
        ) : (
          jobs.map((j) => (
            <li key={j.id} className="min-w-0">
              <DraggableCard job={j} lk={lk} now={now} onOpen={() => onOpen(j)} />
            </li>
          ))
        )}
      </ul>
    </section>
  );
}

/**
 * Jobs as a board: drag a card to the next step, or Tab to it, Space to pick it up,
 * Left/Right to move, Space to drop. Moving to Paid asks first; every move can be undone.
 */
export function JobBoard({ jobs, lk, canEdit, showMoney, onOpen }: { jobs: Job[]; lk: Lookups; canEdit: boolean; showMoney: boolean; onOpen: (j: Job) => void }) {
  const now = useNow();
  const { status } = useJobMutations();
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const [dragging, setDragging] = useState<Job | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reopening, setReopening] = useState<Job | null>(null);
  const [blocked, setBlocked] = useState<{ job: Job; open: Array<{ id: string; label: string }> } | null>(null);
  const isManager = persona.role === "ADMIN" || persona.role === "CITY_MANAGER";
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: jumpColumns, keyboardCodes: { start: [KeyboardCode.Space], cancel: [KeyboardCode.Esc], end: [KeyboardCode.Space, KeyboardCode.Enter] } }),
  );
  const byId = (id: unknown) => jobs.find((j) => j.id === id);
  const label = (id: unknown) => (isColumn(id) ? JOB_STATUS[id].label : "no column");
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${byId(active.id)?.customerName ?? "job"}. Use left and right arrows to move it, Space to drop, Escape to cancel.`,
    onDragOver: ({ active, over }) => `${byId(active.id)?.customerName ?? "Job"} is over ${label(over?.id)}.`,
    onDragEnd: ({ active, over }) => `${byId(active.id)?.customerName ?? "Job"} dropped in ${label(over?.id)}.`,
    onDragCancel: ({ active }) => `Move cancelled. ${byId(active.id)?.customerName ?? "Job"} stayed where it was.`,
  };

  /** One step at a time. Finishing first looks at the checklist, so the reason is named before anything is sent. */
  const move = async (job: Job, to: Column) => {
    setNotice(null);
    const verdict = judgeMove(job.status, to, isManager);
    if (!verdict.ok) return setNotice(verdict.reason);
    if (verdict.kind === "reopen") return setReopening(job);
    if (verdict.to === "DONE") {
      try {
        const detail = await queryClient.fetchQuery({ ...queries.jobDetail(persona.id, job.id), staleTime: 0 });
        const open = openRequired(detail.checklist);
        if (open.length > 0) return setBlocked({ job, open });
      } catch {
        // Could not look: the server checks the same rule and answers with its own message.
      }
    }
    status.mutate({ job, to: verdict.to });
  };
  const onDragStart = (e: DragStartEvent) => setDragging(byId(e.active.id) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const job = byId(e.active.id);
    if (job && isColumn(e.over?.id)) void move(job, e.over.id);
  };

  const columns = BOARD_COLUMNS.map((c) => ({ status: c, jobs: jobs.filter((j) => j.status === c) }));
  const grid = <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">{columns.map((c) => <BoardColumn key={c.status} {...c} lk={lk} now={now} showMoney={showMoney} onOpen={onOpen} />)}</div>;

  if (!canEdit) return grid;
  return (
    <>
      {notice ? (
        <Alert data-testid="board-notice" className="mb-3 pr-12">
          <AlertTitle>That job stays where it is</AlertTitle>
          <AlertDescription>{notice}</AlertDescription>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss this message" className="absolute top-1 right-1 grid size-9 place-items-center rounded-full outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:size-11">
            <X aria-hidden className="size-4" />
          </button>
        </Alert>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={rectIntersection}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
        accessibility={{ announcements, screenReaderInstructions: { draggable: "To move a job, press Space to pick it up, then the left and right arrow keys to choose a column, and Space to drop it. Press Escape to cancel. Press Enter to open it." } }}
      >
        {grid}
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2,0,0,1)" }}>{dragging ? <JobCard job={dragging} lk={lk} now={now} overlay /> : null}</DragOverlay>
      </DndContext>
      <ConfirmDialog
        open={reopening !== null}
        title="Reopen this job?"
        description={reopening ? `${reopening.customerName}’s job goes back to “Cleaning now”, and its finish time is cleared. Only do this if it was finished by mistake.` : ""}
        confirmLabel="Yes, reopen it"
        onCancel={() => setReopening(null)}
        onConfirm={() => {
          if (reopening) status.mutate({ job: reopening, to: "IN_PROGRESS", reopen: true });
          setReopening(null);
        }}
      />
      <Dialog open={blocked !== null} onOpenChange={(o) => !o && setBlocked(null)}>
        <DialogContent showCloseButton={false} className="sm:max-w-md" data-testid="done-blocked">
          <DialogHeader>
            <DialogTitle>Not finished yet</DialogTitle>
            <DialogDescription>
              {blocked ? `${blocked.job.customerName}’s job can’t be marked finished until ${blocked.open.length === 1 ? "this required step is" : `these ${blocked.open.length} required steps are`} ticked.` : ""}
            </DialogDescription>
          </DialogHeader>
          <ul className="grid gap-1.5">
            {blocked?.open.map((i) => (
              <li key={i.id} className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
                <ListChecks aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words">{i.label}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBlocked(null)}>
              Close
            </Button>
            <Button
              onClick={() => {
                if (blocked) onOpen(blocked.job);
                setBlocked(null);
              }}
            >
              Open the job
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
