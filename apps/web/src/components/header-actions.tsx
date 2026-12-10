import { Ellipsis, ExternalLink, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useMediaQuery } from "@/lib/use-media-query";

export type HeaderAction = { label: string; icon: LucideIcon; disabled?: boolean } & (
  | { onSelect: () => void; href?: undefined }
  /** A page that opens in a new tab. */
  | { href: string; onSelect?: undefined }
);

const newTab = <span className="sr-only">(opens in a new tab)</span>;

/**
 * The secondary actions of a page header. From 640px up they are outline buttons; on
 * a phone they fold into one "More actions" menu so the primary action stands alone.
 */
export function SecondaryActions({ actions }: { actions: HeaderAction[] }) {
  const narrow = useMediaQuery("(max-width: 639px)");
  if (!narrow) {
    return actions.map((a) =>
      a.href !== undefined ? (
        <Button key={a.label} variant="outline" asChild>
          <a href={a.href} target="_blank" rel="noreferrer">
            <a.icon aria-hidden />
            {a.label}
            {newTab}
          </a>
        </Button>
      ) : (
        <Button key={a.label} variant="outline" disabled={a.disabled} onClick={a.onSelect}>
          <a.icon aria-hidden />
          {a.label}
        </Button>
      ),
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* order-last: the menu sits after the primary action, which takes the rest of the row. */}
        <Button variant="outline" size="icon" aria-label="More page actions" className="order-last">
          <Ellipsis aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {actions.map((a) =>
          a.href !== undefined ? (
            <DropdownMenuItem key={a.label} asChild>
              <a href={a.href} target="_blank" rel="noreferrer">
                <a.icon aria-hidden />
                {a.label}
                {newTab}
                <ExternalLink aria-hidden className="ml-auto" />
              </a>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={a.label} disabled={a.disabled} onSelect={a.onSelect}>
              <a.icon aria-hidden />
              {a.label}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
