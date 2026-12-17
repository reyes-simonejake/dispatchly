import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { quoteLink } from "@/lib/quote-rules";

/**
 * Copies the customer's quote page address. The token is the secret that opens the page, so it is only ever put on the
 * clipboard on a click, never logged or put in a toast. When the browser refuses the clipboard, the caller can show the address to select.
 */
export function CopyLinkButton({ token, label = "Copy customer link", size = "sm", variant = "outline", onFallback }: { token: string; label?: string; size?: "sm" | "default"; variant?: "outline" | "secondary" | "default"; onFallback?: () => void }) {
  const [done, setDone] = useState(false);
  const timer = useRef<number>(0);
  async function copy() {
    try {
      await navigator.clipboard.writeText(quoteLink(token));
      setDone(true);
      toast.success("Link copied", { description: "Send it to the customer. Anyone with the link can see this quote." });
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setDone(false), 2500);
    } catch {
      onFallback?.();
      toast.error("Your browser blocked copying. Select the link and copy it by hand.");
    }
  }
  return (
    <Button type="button" variant={variant} size={size} onClick={() => void copy()} className="pointer-coarse:h-11">
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
      {done ? "Copied" : label}
    </Button>
  );
}
