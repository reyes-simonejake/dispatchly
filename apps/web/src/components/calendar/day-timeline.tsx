import { Plus, TriangleAlert } from "lucide-react";
import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { Job } from "@/api/types";
import { PersonAvatar } from "@/components/common/person-avatar";
import { useJobMutations } from "@/components/jobs/use-job-mutations";
import { JOB_STATUS } from "@/components/status";
import { Popover, PopoverAnchor } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatHour, formatTime, formatWeekday } from "@/lib/format";
import { type Lookups, useLookups } from "@/lib/lookups";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import {
  assignLanes,
  clashesWith,
  CREW_COL,
  END_H,
  isoAt,
  LANE_GAP,
  LANE_H,
  MIN_LEN,
  minutesAtX,
  minutesOf,
  pct,
  ROW_PAD,
  SNAP,
  SPAN_H,
  START_H,
  TICKS,
  TONE,
  trackHours,
} from "./geometry";
import { BookingSheet } from "@/components/booking/booking-sheet";
import { QuickCreateContent, type Slot } from "./quick-create";

export interface CalendarPerson {
  id: string;
  name: string;
  cityId: string;
}

type Mode = "move" | "start" | "end";
interface Edit {
  jobId: string;
  mode: Mode;
  startMin: number;
  endMin: number;
  assigneeId: string;
  via: "pointer" | "keyboard";
}
interface Draft {
  assigneeId: string;
  startMin: number;
  endMin: number;
  open: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (iso: string) => `${new Date(iso).getFullYear()}-${pad(new Date(iso).getMonth() + 1)}-${pad(new Date(iso).getDate())}`;
const localTime = (iso: string) => `${pad(new Date(iso).getHours())}:${pad(new Date(iso).getMinutes())}`;
const canMove = (j: Job) => j.status === "SCHEDULED" || j.status === "IN_PROGRESS";
const KEY_HELP = "Left and right arrows move it 15 minutes. Up and down move it to another cleaner. Hold Shift with left or right to make it shorter or longer. Enter saves, Escape cancels.";

function JobBlock({
  job,
  lane,
  day,
  lk,
  editable,
  editing,
  clash,
  onPointerDown,
  onKeyDown,
  onClickCapture,
}: {
  job: Job;
  lane: number;
  day: Date;
  lk: Lookups;
  editable: boolean;
  editing: boolean;
  clash: boolean;
  onPointerDown: (e: ReactPointerEvent, mode: Mode) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onClickCapture: (e: React.MouseEvent) => void;
}) {
  const start = trackHours(job.startsAt, day);
  const end = trackHours(job.endsAt, day);
  const short = end - start < 1;
  const status = JOB_STATUS[job.status];
  const Icon = status.icon;
  const time = `${formatTime(job.startsAt)} – ${formatTime(job.endsAt)}`;
  const handle = "absolute inset-y-1 z-[2] w-2 cursor-ew-resize rounded-full opacity-0 transition-opacity group-hover/block:opacity-100 bg-current/30";
  return (
    <Tooltip open={editing ? false : undefined}>
      <TooltipTrigger asChild>
        <Link
          to={`/jobs?open=${job.id}`}
          data-job={job.id}
          draggable={false}
          onPointerDown={(e) => onPointerDown(e, "move")}
          onKeyDown={onKeyDown}
          onClickCapture={onClickCapture}
          aria-roledescription={editable ? "movable job" : undefined}
          aria-describedby={editable ? "cal-move-help" : undefined}
          style={{
            left: `calc(${pct(start)}% + 2px)`,
            width: `max(1.75rem, calc(${pct(end - start)}% - 4px))`,
            top: ROW_PAD + lane * (LANE_H + LANE_GAP),
            height: LANE_H,
          }}
          className={cn(
            "group/block absolute z-[1] flex min-w-0 items-start gap-1.5 overflow-hidden rounded-lg px-2 py-1.5 text-xs outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
            "transition-[box-shadow,translate,left,width,top] duration-(--duration-fast) ease-(--ease-out-soft) motion-reduce:transition-none",
            TONE[job.status],
            editable ? "cursor-grab active:cursor-grabbing" : "hover:-translate-y-px",
            editing && "z-[5] shadow-(--glass-shadow) ring-2 ring-foreground transition-none",
            clash && !editing && "outline-2 outline-offset-1 outline-dashed outline-foreground",
          )}
        >
          {editable ? (
            <>
              <span aria-hidden className={cn(handle, "left-0.5")} onPointerDown={(e) => (e.stopPropagation(), onPointerDown(e, "start"))} />
              <span aria-hidden className={cn(handle, "right-0.5")} onPointerDown={(e) => (e.stopPropagation(), onPointerDown(e, "end"))} />
            </>
          ) : null}
          <span className="sr-only">{`${job.customerName}, ${lk.service(job.serviceId)}, ${time}, ${status.label}${clash ? ", clashes with another job" : ""}`}</span>
          {clash ? <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" /> : <Icon aria-hidden className="mt-px size-3.5 shrink-0" />}
          <span aria-hidden className="grid min-w-0 gap-0.5 leading-tight">
            <span className={cn("truncate font-medium", job.status === "CANCELLED" && "line-through")}>{job.customerName}</span>
            {short && !editing ? null : (
              <span className={cn("truncate nums", job.status === "IN_PROGRESS" ? "text-ink-foreground/75" : "text-muted-foreground")}>{editing ? time : `${lk.service(job.serviceId)} · ${formatTime(job.startsAt)}`}</span>
            )}
          </span>
        </Link>
      </TooltipTrigger>
      <TooltipContent side="top" className="grid gap-0.5">
        <span className="font-medium">{job.customerName}</span>
        <span className="nums">
          {lk.service(job.serviceId)} · {time}
        </span>
        <span>{status.label}</span>
        {clash ? <span className="font-medium">Clashes with another job for this cleaner</span> : null}
        {editable ? <span className="opacity-75">Drag to move, drag an edge to change the length</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}

export function DayTimeline({ jobs, day, isToday, people, canEdit }: { jobs: Job[]; day: Date; isToday: boolean; people: CalendarPerson[]; canEdit: boolean }) {
  const lk = useLookups();
  const now = useNow();
  const { schedule } = useJobMutations();
  const gridRef = useRef<HTMLDivElement>(null);
  const [edit, setEditState] = useState<Edit | null>(null);
  const editRef = useRef<Edit | null>(null);
  const setEdit = (next: Edit | null) => {
    editRef.current = next;
    setEditState(next);
  };
  const [draft, setDraft] = useState<Draft | null>(null);
  const [announce, setAnnounce] = useState("");
  const [booking, setBooking] = useState<Slot | null>(null);
  const suppressClick = useRef(false);
  /** After a keyboard save, focus returns to the block once it re-mounts in its new row. */
  const refocus = useRef<{ id: string; row: string } | null>(null);

  const nowH = (now - day.getTime()) / 3_600_000 - START_H;
  const showNow = isToday && nowH >= 0 && nowH <= SPAN_H;

  // What's on screen: the real jobs, with the one being moved shown where it would land.
  const shown = jobs.map((j) => (edit && j.id === edit.jobId ? { ...j, startsAt: isoAt(day, edit.startMin), endsAt: isoAt(day, edit.endMin), assigneeId: edit.assigneeId } : j));
  const ids = new Set([...people.map((p) => p.id), ...shown.map((j) => j.assigneeId)]);
  const rows = [...ids]
    .map((id) => {
      const list = shown.filter((j) => j.assigneeId === id);
      return { assigneeId: id, name: lk.person(id) ?? people.find((p) => p.id === id)?.name ?? "No one yet", list, ...assignLanes(list) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const rowOrder = rows.map((r) => r.assigneeId);

  // Keep keyboard focus on the block being moved, even when it changes row (and so re-mounts).
  useEffect(() => {
    const target = edit?.via === "keyboard" ? { id: edit.jobId, row: edit.assigneeId } : refocus.current;
    if (!target) return;
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-track="${target.row}"] [data-job="${target.id}"]`);
    if (!el) return;
    if (document.activeElement !== el) el.focus();
    if (!edit) refocus.current = null;
  });

  const trackWidth = () => gridRef.current?.querySelector<HTMLElement>("[data-track]")?.getBoundingClientRect().width ?? 1;
  const rowAt = (y: number) => {
    for (const el of gridRef.current?.querySelectorAll<HTMLElement>("[data-track]") ?? []) {
      const r = el.getBoundingClientRect();
      if (y >= r.top && y < r.bottom) return el.dataset.track ?? null;
    }
    return null;
  };

  function commit(ed: Edit) {
    setEdit(null);
    const job = jobs.find((j) => j.id === ed.jobId);
    if (!job) return;
    const next = { startsAt: isoAt(day, ed.startMin), endsAt: isoAt(day, ed.endMin), assigneeId: ed.assigneeId };
    if (next.startsAt === job.startsAt && next.endsAt === job.endsAt && next.assigneeId === job.assigneeId) {
      setAnnounce("Nothing changed.");
      return;
    }
    const who = lk.person(next.assigneeId) ?? "the cleaner";
    const clash = clashesWith({ ...job, ...next }, jobs);
    const moved = next.assigneeId !== job.assigneeId ? ` with ${who}` : "";
    const message = ed.mode === "move" ? `Moved ${job.customerName} to ${formatTime(next.startsAt)}${moved}` : `${job.customerName} is now ${formatTime(next.startsAt)} – ${formatTime(next.endsAt)}`;
    const warning = clash.length ? `${who} now has ${clash.length === 1 ? "another job" : `${clash.length} other jobs`} at the same time.` : undefined;
    refocus.current = ed.via === "keyboard" ? { id: job.id, row: next.assigneeId } : null;
    setAnnounce(`${message}.${warning ? ` ${warning}` : ""}`);
    schedule.mutate({ job, ...next, message, warning });
  }

  function beginDrag(e: ReactPointerEvent, job: Job, mode: Mode) {
    if (!canEdit || !canMove(job) || e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const s0 = minutesOf(job.startsAt, day);
    const e0 = minutesOf(job.endsAt, day);
    const width = trackWidth();
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4 && Math.abs(ev.clientY - y0) < 4) return;
      moved = true;
      const dm = Math.round(((ev.clientX - x0) / width) * SPAN_H * 60 / SNAP) * SNAP;
      let s = s0;
      let en = e0;
      if (mode === "move") {
        const len = e0 - s0;
        s = Math.min(END_H * 60 - len, Math.max(START_H * 60, s0 + dm));
        en = s + len;
      } else if (mode === "start") s = Math.min(e0 - MIN_LEN, Math.max(START_H * 60, s0 + dm));
      else en = Math.max(s0 + MIN_LEN, Math.min(END_H * 60, e0 + dm));
      setEdit({ jobId: job.id, mode, startMin: s, endMin: en, assigneeId: mode === "move" ? (rowAt(ev.clientY) ?? job.assigneeId) : job.assigneeId, via: "pointer" });
    };
    const stop = (save: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onEsc);
      const ed = editRef.current;
      if (moved) suppressClick.current = true;
      if (save && moved && ed) commit(ed);
      else setEdit(null);
    };
    const onUp = () => stop(true);
    const onEsc = (ev: globalThis.KeyboardEvent) => ev.key === "Escape" && stop(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onEsc);
  }

  function onBlockKey(e: KeyboardEvent, job: Job) {
    if (!canEdit || !canMove(job)) return;
    const ed = edit?.jobId === job.id && edit.via === "keyboard" ? edit : null;
    if (!ed) {
      if (e.key === " " || e.key.toLowerCase() === "m") {
        e.preventDefault();
        setEdit({ jobId: job.id, mode: "move", startMin: minutesOf(job.startsAt, day), endMin: minutesOf(job.endsAt, day), assigneeId: job.assigneeId, via: "keyboard" });
        setAnnounce(`Moving ${job.customerName}. ${KEY_HELP}`);
      }
      return;
    }
    const len = ed.endMin - ed.startMin;
    const say = (n: Edit) => {
      setEdit(n);
      setAnnounce(`${formatTime(isoAt(day, n.startMin))} to ${formatTime(isoAt(day, n.endMin))}, ${lk.person(n.assigneeId) ?? ""}`);
    };
    switch (e.key) {
      case "ArrowLeft":
      case "ArrowRight": {
        e.preventDefault();
        const d = e.key === "ArrowLeft" ? -SNAP : SNAP;
        if (e.shiftKey) say({ ...ed, mode: "end", endMin: Math.max(ed.startMin + MIN_LEN, Math.min(END_H * 60, ed.endMin + d)) });
        else {
          const s = Math.min(END_H * 60 - len, Math.max(START_H * 60, ed.startMin + d));
          say({ ...ed, mode: "move", startMin: s, endMin: s + len });
        }
        break;
      }
      case "ArrowUp":
      case "ArrowDown": {
        e.preventDefault();
        const i = rowOrder.indexOf(ed.assigneeId) + (e.key === "ArrowUp" ? -1 : 1);
        const next = rowOrder[Math.max(0, Math.min(rowOrder.length - 1, i))];
        if (next) say({ ...ed, mode: "move", assigneeId: next });
        break;
      }
      case "Enter":
      case " ":
        e.preventDefault();
        commit(ed);
        break;
      case "Escape":
        e.preventDefault();
        refocus.current = { id: job.id, row: job.assigneeId };
        setEdit(null);
        setAnnounce("Move cancelled.");
        break;
      default:
    }
  }

  function beginCreate(e: ReactPointerEvent<HTMLDivElement>, assigneeId: string) {
    if (!canEdit || e.button !== 0 || e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const start = minutesAtX(e.clientX - rect.left, rect.width);
    let end = start;
    let moved = false;
    setDraft({ assigneeId, startMin: start, endMin: start + 60, open: false });
    const onMove = (ev: PointerEvent) => {
      const m = minutesAtX(ev.clientX - rect.left, rect.width);
      if (Math.abs(m - start) >= SNAP) moved = true;
      end = m;
      if (moved) setDraft({ assigneeId, startMin: Math.min(start, end), endMin: Math.max(start, end, Math.min(start, end) + MIN_LEN), open: false });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const s = moved ? Math.min(start, end) : Math.min(start, END_H * 60 - 120);
      const en = moved ? Math.max(Math.max(start, end), s + MIN_LEN) : s + 120;
      setDraft({ assigneeId, startMin: s, endMin: en, open: true });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function openDraftFor(assigneeId: string) {
    const nowMin = isToday ? Math.ceil(((now - day.getTime()) / 60_000) / SNAP) * SNAP : 0;
    const s = Math.min(END_H * 60 - 120, Math.max(9 * 60, nowMin));
    setDraft({ assigneeId, startMin: s, endMin: s + 120, open: true });
  }

  const draftSlot: Slot | null = draft
    ? { assigneeId: draft.assigneeId, cityId: people.find((p) => p.id === draft.assigneeId)?.cityId ?? "", startsAt: isoAt(day, draft.startMin), endsAt: isoAt(day, draft.endMin) }
    : null;

  return (
    <section aria-label={`Jobs by cleaner, ${formatWeekday(day)}`} className="surface-card p-2 sm:p-3">
      {canEdit ? (
        <p id="cal-move-help" className="sr-only">
          Press Space or M to move this job. {KEY_HELP}
        </p>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
      <div className="max-h-[calc(100svh-15rem)] min-h-72 overflow-auto rounded-[calc(var(--radius-card-size)-0.5rem)]">
        <div ref={gridRef} className="relative grid min-w-[65rem] [--crew-col:10rem] sm:[--crew-col:13rem]" style={{ gridTemplateColumns: `${CREW_COL} minmax(0, 1fr)` }}>
          <div className="sticky top-0 left-0 z-40 flex h-11 items-center bg-muted pl-4 text-[13px] text-muted-foreground">Cleaner</div>
          <div className="sticky top-0 z-30 h-11 bg-muted">
            <div className="relative mx-4 h-full">
              {TICKS.map((h, i) => (
                <span
                  key={h}
                  className={cn(
                    "absolute top-1/2 -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground nums",
                    i === 0 ? "translate-x-0" : i === TICKS.length - 1 ? "-translate-x-full" : "-translate-x-1/2",
                  )}
                  style={{ left: `${pct(h - START_H)}%` }}
                >
                  {formatHour(new Date(2000, 0, 1, h))}
                </span>
              ))}
            </div>
          </div>

          {rows.map((row) => {
            const height = ROW_PAD * 2 + row.lanes * LANE_H + (row.lanes - 1) * LANE_GAP;
            const hours = row.list.filter((j) => j.status !== "CANCELLED").reduce((s, j) => s + (Date.parse(j.endsAt) - Date.parse(j.startsAt)) / 3_600_000, 0);
            const clashIds = new Set(row.list.filter((j) => j.status !== "CANCELLED" && clashesWith(j, row.list).length > 0).map((j) => j.id));
            const isTarget = edit?.mode === "move" && edit.assigneeId === row.assigneeId && jobs.find((j) => j.id === edit.jobId)?.assigneeId !== row.assigneeId;
            const rowDraft = draft?.assigneeId === row.assigneeId ? draft : null;
            return (
              <div key={row.assigneeId} className="group/row contents">
                <div className={cn("sticky left-0 z-20 flex min-w-0 items-center gap-1 sm:gap-3 border-b border-border bg-(--row-bg) pr-2 pl-3 sm:pl-4", isTarget && "bg-accent-soft")} style={{ height }}>
                  <span className="hidden sm:contents">
                    <PersonAvatar name={row.name} size="md" />
                  </span>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-sm font-medium">{row.name}</span>
                    <span className="truncate text-xs text-muted-foreground nums">
                      {clashIds.size ? (
                        <span className="mr-1 inline-flex h-4 items-center rounded-full bg-primary px-1.5 text-[10px] font-medium text-primary-foreground">Double-booked</span>
                      ) : null}
                      {row.list.length} {row.list.length === 1 ? "job" : "jobs"} · {Math.round(hours * 10) / 10} h
                    </span>
                  </span>
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => openDraftFor(row.assigneeId)}
                      aria-label={`Book a job for ${row.name}`}
                      className="grid size-7 shrink-0 place-items-center rounded-full pointer-coarse:size-11 pointer-coarse:opacity-100 text-muted-foreground opacity-0 outline-none transition-opacity group-hover/row:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"
                    >
                      <Plus aria-hidden />
                    </button>
                  ) : null}
                </div>
                <div className={cn("border-b border-border bg-(--row-bg) transition-colors", isTarget && "bg-accent-soft")} style={{ height }}>
                  <div
                    data-track={row.assigneeId}
                    onPointerDown={(e) => beginCreate(e, row.assigneeId)}
                    className={cn("relative mx-4 h-full", canEdit && "cursor-cell")}
                  >
                    {TICKS.map((h) => (
                      <span key={h} aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-border" style={{ left: `${pct(h - START_H)}%` }} />
                    ))}
                    {row.placed.map(({ job, lane }) => (
                      <JobBlock
                        key={job.id}
                        job={job}
                        lane={lane}
                        day={day}
                        lk={lk}
                        editable={canEdit && canMove(job)}
                        editing={edit?.jobId === job.id}
                        clash={clashIds.has(job.id)}
                        onPointerDown={(e, mode) => beginDrag(e, jobs.find((j) => j.id === job.id) ?? job, mode)}
                        onKeyDown={(e) => onBlockKey(e, jobs.find((j) => j.id === job.id) ?? job)}
                        onClickCapture={(e) => {
                          if (suppressClick.current || edit) e.preventDefault();
                          suppressClick.current = false;
                        }}
                      />
                    ))}
                    {rowDraft && draftSlot ? (
                      <Popover open={rowDraft.open} onOpenChange={(o) => !o && setDraft(null)}>
                        <PopoverAnchor asChild>
                          <div
                            aria-hidden
                            className="pointer-events-none absolute z-[3] grid place-items-center rounded-lg border-2 border-dashed border-foreground/60 bg-accent-soft/80 text-xs font-medium nums"
                            style={{
                              left: `calc(${pct(rowDraft.startMin / 60 - START_H)}% + 2px)`,
                              width: `calc(${pct((rowDraft.endMin - rowDraft.startMin) / 60)}% - 4px)`,
                              top: ROW_PAD,
                              height: LANE_H,
                            }}
                          >
                            {formatTime(draftSlot.startsAt)}
                          </div>
                        </PopoverAnchor>
                        {rowDraft.open ? <QuickCreateContent slot={draftSlot} lk={lk} onDone={() => setDraft(null)} onBook={(slot) => (setDraft(null), setBooking(slot))} /> : null}
                      </Popover>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}

          {showNow ? (
            <div aria-hidden className="pointer-events-none absolute top-11 bottom-0 z-[15]" style={{ left: `calc(${CREW_COL} + 1rem)`, right: "1rem" }}>
              <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground" style={{ left: `${pct(nowH)}%` }}>
                <span className="dot-accent absolute -top-1.5 left-1/2 size-3 -translate-x-1/2 rounded-full" />
              </span>
            </div>
          ) : null}
        </div>
      </div>
      {booking ? (
        <BookingSheet
          key={booking.startsAt + booking.assigneeId}
          open
          onOpenChange={(o) => !o && setBooking(null)}
          initial={{ date: localDate(booking.startsAt), start: localTime(booking.startsAt), end: localTime(booking.endsAt), userId: booking.assigneeId }}
        />
      ) : null}
      {showNow ? <p className="sr-only">The dark line marks the time now, {formatTime(new Date(now).toISOString())}.</p> : null}
    </section>
  );
}
