import { ArrowRight, Building2, Globe, HardHat, MapPin, type LucideIcon } from "lucide-react";
import { useEffect } from "react";
import { Link, useNavigate } from "react-router";
import { setRequestContext } from "@/api/client";
import { LogoMark } from "@/components/common/logo-mark";
import { Button } from "@/components/ui/button";
import { BOOKING_PATH } from "@/lib/attribution";
import { setStoryStep, STORY } from "@/lib/demo-story";

const ROLES: ReadonlyArray<{ id: string; icon: LucideIcon; title: string; name: string; body: string; home: string }> = [
  { id: "usr-morgan", icon: Building2, title: "Owner", name: "Ramil Bautista", body: "All four cities: money, ads, pay and settings.", home: "/dashboard" },
  { id: "usr-dana", icon: MapPin, title: "City manager", name: "Liza Mendoza", body: "One city: its inquiries, calendar, jobs and bills.", home: "/dashboard" },
  { id: "usr-rosa", icon: HardHat, title: "Cleaner", name: "Bea Santillan", body: "Today’s jobs on a phone, and their own pay.", home: "/today" },
];

const cardClass =
  "group flex items-start gap-3.5 rounded-(--radius-card-size) glass p-4 text-left outline-none transition-colors hover:bg-(--glass-bg-strong) focus-visible:ring-3 focus-visible:ring-ring/50";
const Chip = ({ icon: Icon }: { icon: LucideIcon }) => (
  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-ink text-ink-foreground">
    <Icon className="size-4.5" aria-hidden />
  </span>
);

/** The demo's front door: follow the story, or pick someone to be. Demo builds only (see app/router.tsx). */
export default function StartRoute() {
  const navigate = useNavigate();
  useEffect(() => {
    document.title = "Try the demo · Dispatchly";
    return () => {
      document.title = "Dispatchly";
    };
  }, []);

  function open(personaId: string, path: string) {
    setRequestContext({ personaId });
    setStoryStep(null);
    void navigate(path);
  }
  function follow() {
    setStoryStep(0);
    void navigate(STORY[0]!.path);
  }

  return (
    <main className="mx-auto grid min-h-svh w-full max-w-6xl content-center gap-8 px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:gap-14">
      <div className="grid justify-items-start gap-6">
        <p className="inline-flex items-center gap-2 rounded-full glass py-1.5 pr-4 pl-1.5 text-base font-medium tracking-tight">
          <LogoMark />
          <span translate="no">Dispatchly</span>
        </p>
        <div className="grid gap-4">
          <h1 className="text-4xl font-medium tracking-tight text-balance sm:text-5xl sm:leading-[1.08]">Run a cleaning business in four cities from one place.</h1>
          <p className="max-w-[46ch] text-base text-pretty text-muted-foreground">
            From the first ad click to the cleaner’s pay. This is a working demo with made-up people and no real money. What you change stays in this browser and starts fresh each day.
          </p>
        </div>
        <Button size="lg" onClick={follow}>
          Show me how it works
          <ArrowRight aria-hidden />
        </Button>
        <p className="-mt-3 text-sm text-muted-foreground">{STORY.length} short steps, about three minutes. No sign-up.</p>
      </div>

      <section aria-labelledby="start-roles" className="grid gap-3">
        <h2 id="start-roles" className="px-1 text-sm font-medium text-muted-foreground">
          Or look around as
        </h2>
        {ROLES.map((r) => (
          <button key={r.id} type="button" className={cardClass} onClick={() => open(r.id, r.home)}>
            <Chip icon={r.icon} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="text-base font-medium">{r.title}</span>
              <span className="text-sm text-pretty text-muted-foreground">{r.body}</span>
              <span className="text-xs text-muted-foreground">{r.name}</span>
            </span>
            <ArrowRight className="mt-3 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden />
          </button>
        ))}
        <Link to={BOOKING_PATH} onClick={() => setStoryStep(null)} className={cardClass}>
          <Chip icon={Globe} />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-base font-medium">Customer</span>
            <span className="text-sm text-pretty text-muted-foreground">The public booking form, as if they came from an ad.</span>
          </span>
          <ArrowRight className="mt-3 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden />
        </Link>
      </section>
    </main>
  );
}
