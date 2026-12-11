import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type Size = "sm" | "md" | "lg";

/**
 * Round icon-only button. A fixed square with grid centring and a fixed icon size,
 * so the glyph sits dead centre (no padding, line-height or baseline involved).
 *   sm: 32px box, 16px icon (inside table rows)
 *   md: 40px box, 20px icon (rail, top bar)
 *   lg: 44px box, 20px icon (touch-first places)
 * On touch screens every size is at least 44px.
 */
const SIZE: Record<Size, string> = {
  sm: "size-8 pointer-coarse:size-11 [&_svg]:size-4",
  md: "size-10 pointer-coarse:size-11 [&_svg]:size-5",
  lg: "size-11 [&_svg]:size-5",
};

export const iconButtonClass = (size: Size = "md", className?: string) =>
  cn(
    "relative grid shrink-0 place-items-center rounded-full p-0 leading-none outline-none transition-colors",
    "focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
    "[&_svg]:block [&_svg]:shrink-0",
    SIZE[size],
    className,
  );

interface IconButtonProps extends ComponentProps<"button"> {
  /** Required: an icon-only button has no visible text. */
  "aria-label": string;
  size?: Size;
}

export function IconButton({ size = "md", className, type = "button", ...props }: IconButtonProps) {
  return <button type={type} className={iconButtonClass(size, className)} {...props} />;
}
