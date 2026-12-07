import { Camera, Clock, ImageUp, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import type { Job } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { useStoredState } from "@/lib/use-stored-state";
import { cn } from "@/lib/utils";

const STEPS = ["Kitchen surfaces and sink", "Bathrooms and toilets", "Floors vacuumed and mopped", "Bins emptied", "Windows locked, keys back"];

/** Tick as you go. Kept on this phone for the demo (the real API will store it with the job). */
export function Checklist({ job }: { job: Job }) {
  const [done, setDone] = useStoredState<string[]>(`dispatchly.checklist.${job.id}`, []);
  const id = useId();
  const count = STEPS.filter((s) => done.includes(s)).length;
  return (
    <section aria-labelledby={`${id}-title`} className="grid gap-3 rounded-2xl bg-muted p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 id={`${id}-title`} className="text-sm font-medium">
          Checklist
        </h3>
        <span className="text-xs text-muted-foreground nums" aria-live="polite">
          {count} of {STEPS.length} done
        </span>
      </div>
      <span aria-hidden className="h-1 overflow-hidden rounded-full bg-foreground/10">
        <span className="block h-full rounded-full bg-foreground transition-[width] duration-300 ease-(--ease-out-soft)" style={{ width: `${(count / STEPS.length) * 100}%` }} />
      </span>
      <ul className="grid gap-1">
        {STEPS.map((s) => {
          const on = done.includes(s);
          return (
            <li key={s}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 transition-colors hover:bg-card has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
                <input type="checkbox" className="peer sr-only" checked={on} onChange={() => setDone(on ? done.filter((x) => x !== s) : [...done, s])} />
                <span
                  aria-hidden
                  className={cn(
                    "grid size-6 shrink-0 place-items-center rounded-full ring-1 transition-[background-color,scale] duration-(--duration-base) ease-(--ease-out-soft) peer-active:scale-90",
                    on ? "bg-primary ring-foreground/40" : "bg-card ring-border",
                  )}
                >
                  <svg viewBox="0 0 16 16" className="size-3.5 text-primary-foreground">
                    <path
                      d="M3.5 8.5l3 3 6-7"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      pathLength={1}
                      strokeDasharray={1}
                      strokeDashoffset={on ? 0 : 1}
                      className="transition-[stroke-dashoffset] duration-300 ease-(--ease-out-soft) motion-reduce:transition-none"
                    />
                  </svg>
                </span>
                <span className={cn("text-sm transition-colors", on && "text-muted-foreground line-through decoration-foreground/40")}>{s}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** "After" photo. Demo: shown on this phone only, never uploaded. */
export function PhotoTile({ job }: { job: Job }) {
  const [url, setUrl] = useState<string | null>(null);
  const id = useId();
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url]);
  return (
    <div className="grid gap-2">
      {url ? (
        <figure className="relative overflow-hidden rounded-2xl animate-in fade-in-0 zoom-in-95 duration-200">
          <img src={url} alt={`After photo for ${job.customerName}`} className="aspect-[4/3] w-full object-cover" />
          <button
            type="button"
            onClick={() => setUrl(null)}
            aria-label="Remove the photo"
            className="absolute top-2 right-2 grid size-9 place-items-center rounded-full bg-ink/80 text-ink-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4"
          >
            <Trash2 aria-hidden />
          </button>
          <figcaption className="px-1 pt-2 text-xs text-muted-foreground">Saved on this phone only in the demo.</figcaption>
        </figure>
      ) : (
        <label
          htmlFor={id}
          className="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-muted-foreground/50 p-4 text-center text-sm transition-colors hover:border-foreground hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
        >
          <span className="flex items-center gap-2 font-medium [&_svg]:size-4">
            <Camera aria-hidden />
            Add an after photo
          </span>
          <span className="text-xs text-muted-foreground">Take one or pick from your phone</span>
          <input
            id={id}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setUrl(URL.createObjectURL(f));
              toast.success("Photo added", { icon: <ImageUp aria-hidden className="size-4" /> });
            }}
          />
        </label>
      )}
    </div>
  );
}

/** One tap tells the customer you're running late. Demo: nothing is sent. */
export function RunningLate({ job }: { job: Job }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const first = job.customerName.split(" ")[0];
  const send = (m: number) => {
    setSent(m);
    setOpen(false);
    toast.success(`We told ${first} you’ll be about ${m} minutes late`, { description: "In the demo nothing is really sent." });
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="h-11 w-full rounded-full active:scale-[0.98]">
          <Clock aria-hidden />
          {sent ? `Told them: ${sent} min late` : "Running late?"}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72">
        <PopoverHeader>
          <PopoverTitle>Let {first} know</PopoverTitle>
          <PopoverDescription>We’ll send a short message: “Your cleaner is running about … late. Sorry!”</PopoverDescription>
        </PopoverHeader>
        <div className="grid grid-cols-3 gap-2">
          {[10, 20, 30].map((m) => (
            <Button key={m} variant={m === 20 ? "default" : "secondary"} onClick={() => send(m)} className="active:scale-[0.98]">
              {m} min
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
