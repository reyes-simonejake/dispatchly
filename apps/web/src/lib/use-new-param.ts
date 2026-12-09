import { useState } from "react";
import { useSearchParams } from "react-router";

/**
 * Open/closed state for a screen's "add" form that can also be opened from a link: `?new=1`
 * (the command palette and every empty state use it). Closing clears the param.
 */
export function useNewParam(): [boolean, (open: boolean) => void] {
  const [params, setParams] = useSearchParams();
  const [local, setLocal] = useState(false);
  const open = local || params.get("new") === "1";
  const set = (next: boolean) => {
    setLocal(next);
    if (!next && params.has("new")) setParams((p) => (p.delete("new"), p), { replace: true });
  };
  return [open, set];
}
