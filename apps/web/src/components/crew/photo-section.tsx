import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Camera, Loader2, RotateCw, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import type { CrewJobDetail } from "@dispatchly/shared";
import { p3 } from "@/api/phase3";
import { PhotoThumb } from "@/components/photos/photo-thumb";
import { Button } from "@/components/ui/button";
import { checkPhoto, formatBytes, PHOTO_ACCEPT, PHOTO_LIMITS_TEXT } from "@/lib/photo-rules";
import { useSession } from "@/lib/session";

type Kind = "BEFORE" | "AFTER";
interface Upload {
  key: string;
  file: File;
  kind: Kind;
  step: "sending" | "failed";
  message?: string;
}
const KIND_LABEL: Record<Kind, string> = { BEFORE: "before", AFTER: "after" };

/**
 * Photos in three steps, the safe way: ask the server where to put it (it builds the storage key; we only say the type and size),
 * send the file straight to that address, then tell the server it arrived so it can check it. Type and size are checked here first,
 * and the limits are shown before anyone picks a file.
 */
export function PhotoSection({ job, locked }: { job: CrewJobDetail; locked: boolean }) {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const hint = useId();
  const refs = { BEFORE: useRef<HTMLInputElement>(null), AFTER: useRef<HTMLInputElement>(null) };

  const send = useMutation({
    mutationFn: async ({ file, kind }: { file: File; kind: Kind; key: string }) => {
      const check = checkPhoto(file, job.photos.length);
      if (!check.ok) throw new Error(check.message);
      const ticket = await p3.photos.announce(job.id, { kind, mimeType: check.mimeType, sizeBytes: file.size });
      await p3.photos.upload(ticket.upload, file);
      return p3.photos.confirm(job.id, ticket.photo.id);
    },
    onSuccess: (_p, { key }) => {
      setUploads((u) => u.filter((x) => x.key !== key));
      void queryClient.invalidateQueries({ queryKey: [persona.id, "crew"] });
      toast.success("Photo added");
    },
    onError: (e, { key }) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, step: "failed", message: e.message } : x))),
  });

  const add = (kind: Kind, files: FileList | null) => {
    for (const file of Array.from(files ?? [])) {
      const check = checkPhoto(file, job.photos.length + uploads.length);
      if (!check.ok) {
        toast.error(check.message);
        continue;
      }
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setUploads((u) => [...u, { key, file, kind, step: "sending" }]);
      send.mutate({ file, kind, key });
    }
  };
  const retry = (u: Upload) => {
    setUploads((list) => list.map((x) => (x.key === u.key ? { ...x, step: "sending" } : x)));
    send.mutate({ file: u.file, kind: u.kind, key: u.key });
  };

  return (
    <section aria-labelledby="photos-title" className="surface-card grid gap-3 p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="photos-title" className="text-base font-medium">
          Photos
        </h2>
        <span className="text-xs text-muted-foreground nums">{job.photos.length} added</span>
      </div>
      {locked ? null : (
        <>
          <p id={hint} className="text-xs text-muted-foreground">
            {PHOTO_LIMITS_TEXT}
          </p>
          <div className="grid grid-cols-2 gap-2">
            {(["BEFORE", "AFTER"] as const).map((kind) => (
              <div key={kind}>
                <input ref={refs[kind]} type="file" accept={PHOTO_ACCEPT} capture="environment" multiple className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => (add(kind, e.target.files), (e.target.value = ""))} />
                <Button type="button" variant="secondary" className="h-12 w-full rounded-full text-sm" aria-describedby={hint} onClick={() => refs[kind].current?.click()}>
                  <Camera aria-hidden />
                  Add {KIND_LABEL[kind]} photo
                </Button>
              </div>
            ))}
          </div>
        </>
      )}
      {uploads.length > 0 ? (
        <ul className="grid gap-2" aria-live="polite" aria-label="Photos being added">
          {uploads.map((u) => (
            <li key={u.key} className="flex min-h-11 items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
              {u.step === "sending" ? <Loader2 aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" /> : <X aria-hidden className="size-4 shrink-0" />}
              <span className="grid min-w-0 flex-1">
                <span className="truncate">{u.file.name}</span>
                <span className="text-xs text-muted-foreground">{u.step === "sending" ? `Sending ${KIND_LABEL[u.kind]} photo, ${formatBytes(u.file.size)}…` : u.message}</span>
              </span>
              {u.step === "failed" ? (
                <span className="flex shrink-0 gap-1">
                  <Button type="button" size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => retry(u)}>
                    <RotateCw aria-hidden />
                    Try again
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="pointer-coarse:h-11" aria-label={`Remove ${u.file.name}`} onClick={() => setUploads((l) => l.filter((x) => x.key !== u.key))}>
                    <X aria-hidden />
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {job.photos.length === 0 && uploads.length === 0 ? (
        <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">No photos yet. Take a before photo when you arrive and an after photo when you are done.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2">
          {job.photos.map((p) => (
            <li key={p.id} className="min-w-0">
              <PhotoThumb jobId={job.id} photo={p} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
