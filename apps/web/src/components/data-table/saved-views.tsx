import { zodResolver } from "@hookform/resolvers/zod";
import { Bookmark, BookmarkPlus, Check, Trash2 } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { undoToast } from "@/lib/optimistic";
import { useStoredState } from "@/lib/use-stored-state";

export interface SavedView {
  id: string;
  label: string;
  /** The list's URL query (search, tab, filters, sort), without ?open= or ?page=. */
  search: string;
}

const Name = z.object({ label: z.string().trim().min(1, "Give it a name.").max(32, "Keep it short, under 32 letters.") });
type Name = z.infer<typeof Name>;
const viewQuery = (params: URLSearchParams) => {
  const next = new URLSearchParams(params);
  next.delete("open");
  next.delete("page");
  next.sort();
  return next.toString();
};

/**
 * Ready-made and saved filters for a list ("My late inquiries"). Saving keeps the
 * current search, tab, filters and sort on this device.
 */
export function SavedViews({ id, builtIn }: { id: string; builtIn: SavedView[] }) {
  const [params, setParams] = useSearchParams();
  const [mine, setMine] = useStoredState<SavedView[]>(`dispatchly.views.${id}`, []);
  const [naming, setNaming] = useState(false);
  const form = useForm<Name>({ resolver: zodResolver(Name), defaultValues: { label: "" } });
  const current = viewQuery(params);
  const active = [...builtIn, ...mine].find((v) => v.search === current);
  const apply = (v: SavedView) => setParams(new URLSearchParams(v.search), { replace: true });
  const save = form.handleSubmit(({ label }) => {
    setMine((m) => [...m, { id: `v-${Date.now().toString(36)}`, label, search: current }]);
    toast.success(`Saved “${label}”`, { description: "Find it under Views on this device." });
    form.reset();
    setNaming(false);
  });
  const remove = (v: SavedView) => {
    setMine((m) => m.filter((x) => x.id !== v.id));
    undoToast(`Removed “${v.label}”`, () => setMine((m) => [...m, v]));
  };
  return (
    <Popover open={naming} onOpenChange={setNaming}>
      <DropdownMenu>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="h-9 shrink-0">
              <Bookmark aria-hidden />
              <span className="max-w-36 truncate">{active?.label ?? "Views"}</span>
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Ready-made</DropdownMenuLabel>
          {builtIn.map((v) => (
            <DropdownMenuItem key={v.id} onSelect={() => apply(v)}>
              <span className="flex-1 truncate">{v.label}</span>
              {active?.id === v.id ? <Check aria-hidden /> : null}
            </DropdownMenuItem>
          ))}
          {mine.length ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Saved by you</DropdownMenuLabel>
              {mine.map((v) => (
                <DropdownMenuItem key={v.id} onSelect={() => apply(v)} className="group/view">
                  <span className="flex-1 truncate">{v.label}</span>
                  {active?.id === v.id ? <Check aria-hidden /> : null}
                  <button
                    type="button"
                    aria-label={`Remove ${v.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      remove(v);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 group-hover/view:opacity-100 group-focus/view:opacity-100 hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
                  >
                    <Trash2 aria-hidden />
                  </button>
                </DropdownMenuItem>
              ))}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!current || Boolean(active)} onSelect={() => window.setTimeout(() => setNaming(true), 0)}>
            <BookmarkPlus aria-hidden />
            Save what’s shown now…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent align="end" className="w-72">
        <form onSubmit={save} className="grid gap-3" noValidate>
          <Field data-invalid={Boolean(form.formState.errors.label)}>
            <FieldLabel htmlFor={`view-name-${id}`}>Name this view</FieldLabel>
            <Input id={`view-name-${id}`} placeholder="Like “Santa Aurelia, waiting”" autoFocus {...form.register("label")} />
            <FieldError errors={[form.formState.errors.label]} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setNaming(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm">
              Save view
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
