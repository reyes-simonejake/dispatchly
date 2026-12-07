import { useEffect } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

const mod = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

const GROUPS: Array<{ title: string; items: Array<{ keys: string[]; does: string }> }> = [
  {
    title: "Everywhere",
    items: [
      { keys: [mod, "K"], does: "Search, go to a page, or do something" },
      { keys: ["?"], does: "Show this list" },
      { keys: ["Alt", "T"], does: "Jump to the latest message (to press Undo)" },
    ],
  },
  {
    title: "Lists",
    items: [
      { keys: ["/"], does: "Search the list" },
      { keys: ["J", "K"], does: "Next or previous row" },
      { keys: ["Enter"], does: "Open the row" },
      { keys: ["X"], does: "Select the row" },
      { keys: ["Shift", "F10"], does: "More actions for the row" },
    ],
  },
  {
    title: "Open record",
    items: [
      { keys: ["J", "K"], does: "Next or previous one" },
      { keys: [mod, "Enter"], does: "Send the message or save the note" },
      { keys: ["Esc"], does: "Close" },
    ],
  },
  {
    title: "Jobs board and calendar",
    items: [
      { keys: ["Space"], does: "Pick up a job, then drop it" },
      { keys: ["←", "→"], does: "Board: next column. Calendar: 15 minutes" },
      { keys: ["↑", "↓"], does: "Calendar: another cleaner" },
      { keys: ["Shift", "←→"], does: "Calendar: shorter or longer" },
      { keys: ["Esc"], does: "Put it back" },
    ],
  },
  {
    title: "Charts",
    items: [
      { keys: ["←", "→"], does: "Choose a bar" },
      { keys: ["Enter"], does: "See what’s behind it" },
    ],
  },
];

/** "?" opens the keyboard shortcuts. Ignored while typing. */
export function useShortcutsKey(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "?" || e.metaKey || e.ctrlKey || t?.closest("input, textarea, select, [contenteditable=true]")) return;
      e.preventDefault();
      open();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
}

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Everything you can click, you can also do from the keyboard.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
          {GROUPS.map((g) => (
            <section key={g.title} className="grid content-start gap-2">
              <h3 className="text-xs text-muted-foreground">{g.title}</h3>
              <dl className="grid gap-1.5">
                {g.items.map((i) => (
                  <div key={i.does} className="flex items-center justify-between gap-4 text-sm">
                    <dt>{i.does}</dt>
                    <dd className="flex shrink-0 items-center gap-1">
                      {i.keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
