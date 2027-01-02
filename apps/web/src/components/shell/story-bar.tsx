import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useNavigate } from "react-router";
import { setRequestContext } from "@/api/client";
import { Button } from "@/components/ui/button";
import { iconButtonClass } from "@/components/common/icon-button";
import { setStoryStep, STORY, useStoryStep } from "@/lib/demo-story";

/** Demo build only: what to look at on this screen, and the way to the next one. */
export function StoryBar({ onPersona }: { /** Inside the app the session has to change too; outside it there is none yet. */ onPersona?: (id: string) => void }) {
  const index = useStoryStep();
  const navigate = useNavigate();
  const step = index === null ? undefined : STORY[index];
  if (index === null || !step) return null;

  function goTo(next: number) {
    const to = STORY[next];
    if (!to) {
      setStoryStep(null);
      void navigate("/start");
      return;
    }
    if (to.personaId) (onPersona ?? ((id) => setRequestContext({ personaId: id })))(to.personaId);
    setStoryStep(next);
    void navigate(to.path);
  }

  const last = index === STORY.length - 1;
  return (
    <section aria-label="Demo guide" className="mb-5 grid gap-3 rounded-(--radius-card-size) bg-ink py-3.5 pr-3.5 pl-5 text-ink-foreground sm:flex sm:items-center sm:gap-6">
      <div role="status" className="min-w-0 flex-1">
        <p className="text-xs opacity-80 nums">
          Step {index + 1} of {STORY.length} · {step.who}
        </p>
        <h2 className="mt-0.5 text-base font-medium text-balance">{step.title}</h2>
        <p className="mt-0.5 text-sm text-pretty opacity-80">{step.body}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button type="button" aria-label="Close the guide" onClick={() => setStoryStep(null)} className={iconButtonClass("lg", "text-ink-foreground hover:bg-ink-foreground/10 hover:text-ink-foreground")}>
          <X aria-hidden />
        </button>
        {index > 0 ? (
          <button type="button" aria-label="Back one step" onClick={() => goTo(index - 1)} className={iconButtonClass("lg", "text-ink-foreground hover:bg-ink-foreground/10 hover:text-ink-foreground")}>
            <ArrowLeft aria-hidden />
          </button>
        ) : null}
        <Button className="ml-auto" onClick={() => goTo(index + 1)}>
          {last ? "Finish" : "Next step"}
          <ArrowRight aria-hidden />
        </Button>
      </div>
    </section>
  );
}
