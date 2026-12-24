import { useState } from "react";

/**
 * For a dialog opened from state rather than a Radix trigger: remembers what had focus when it opened and gives it back
 * on close, so a keyboard user carries on where they were. Spread the result onto `DialogContent`.
 */
export function useReturnFocus(open: boolean) {
  const [was, setWas] = useState(false);
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  if (open !== was) {
    setWas(open);
    // Read during this render, before the dialog's content mounts and takes focus.
    if (open) setOpener(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  }
  return {
    onCloseAutoFocus: (event: Event) => {
      if (!opener?.isConnected) return;
      event.preventDefault();
      opener.focus();
    },
  };
}
