import { useState } from "react";

type Next = () => HTMLElement | null | undefined;

const usable = (el: HTMLElement | null | undefined): el is HTMLElement => Boolean(el?.isConnected) && !(el as HTMLButtonElement).disabled;

/**
 * Nobody is holding focus: it is on the page, or on a whole sheet, which is where a sheet puts it by itself when the
 * focused button inside it is removed.
 */
export const focusIsAdrift = (el: Element | null) => !el || el === document.body || el.getAttribute("role") === "dialog";

/**
 * Focus `target`, or what `next` offers when it is gone. A list is often read again a moment after its dialog closes,
 * so the element is watched for a while: if it disappears (or is disabled) while the person is still on it, focus moves
 * on instead of falling to the page.
 */
function keepFocus(target: HTMLElement | null, next: Next) {
  const at = usable(target) ? target : next();
  if (!at) return;
  at.focus();
  const stop = () => {
    observer.disconnect();
    document.removeEventListener("focusin", moved);
    window.clearTimeout(timer);
  };
  const moved = (event: FocusEvent) => {
    if (event.target !== at && !focusIsAdrift(event.target as Element)) stop();
  };
  const observer = new MutationObserver(() => {
    if (usable(at)) return;
    stop();
    if (document.activeElement === at || focusIsAdrift(document.activeElement)) keepFocus(null, next);
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
  document.addEventListener("focusin", moved);
  const timer = window.setTimeout(stop, 15_000);
}

/**
 * For a dialog opened from state rather than a Radix trigger: remembers what had focus when it opened and gives it back
 * on close, so a keyboard user carries on where they were. When that button is gone, focus goes to `fallback`, else to
 * the nearest `data-focus-home` around where it was, else to the page's main area. Spread the result onto
 * `DialogContent`.
 */
export function useReturnFocus(open: boolean, fallback?: Next) {
  const [was, setWas] = useState(false);
  const [from, setFrom] = useState<{ opener: HTMLElement | null; homes: HTMLElement[] }>({ opener: null, homes: [] });
  if (open !== was) {
    setWas(open);
    // Read during this render, before the dialog's content mounts and takes focus.
    if (open) {
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const homes: HTMLElement[] = [];
      for (let el = opener?.closest<HTMLElement>("[data-focus-home]"); el; el = el.parentElement?.closest<HTMLElement>("[data-focus-home]")) homes.push(el);
      setFrom({ opener, homes });
    }
  }
  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      keepFocus(from.opener, () => fallback?.() ?? from.homes.find((el) => el.isConnected) ?? document.querySelector<HTMLElement>("main"));
    },
  };
}
