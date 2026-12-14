import { useQuery } from "@tanstack/react-query";
import { ImageOff } from "lucide-react";
import { useState } from "react";
import type { JobPhoto } from "@dispatchly/shared";
import { queries } from "@/api/queries";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const KIND = { BEFORE: "Before", AFTER: "After" } as const;

/**
 * One photo. Its link is asked for when the tile shows, lasts 5 minutes, is kept in memory only and is never written
 * to storage or logged. If it lapses or fails, the tile says so and offers to ask again.
 */
export function PhotoThumb({ jobId, photo, className }: { jobId: string; photo: JobPhoto; className?: string }) {
  const { persona } = useSession();
  const link = useQuery(queries.photoUrl(persona.id, jobId, photo.id));
  const [broken, setBroken] = useState(false);
  const failed = link.isError || broken;
  return (
    <figure className={cn("relative aspect-4/3 min-w-0 overflow-hidden rounded-xl bg-muted", className)}>
      {link.data && !failed ? (
        <img src={link.data.url} alt={`${KIND[photo.kind]} photo`} loading="lazy" onError={() => setBroken(true)} className="size-full object-cover" />
      ) : failed ? (
        <button
          type="button"
          onClick={() => {
            setBroken(false);
            void link.refetch();
          }}
          className="grid size-full place-content-center justify-items-center gap-1 p-2 text-center text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ImageOff aria-hidden className="size-5" />
          Couldn’t load. Tap to try again.
        </button>
      ) : (
        <Skeleton className="size-full rounded-none" />
      )}
      <figcaption className="absolute bottom-1.5 left-1.5 rounded-full bg-card px-2 py-0.5 text-[11px] font-medium text-foreground shadow-xs">{KIND[photo.kind]}</figcaption>
    </figure>
  );
}
