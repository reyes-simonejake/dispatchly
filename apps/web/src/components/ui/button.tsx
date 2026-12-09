import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/40 active:not-aria-[haspopup]:scale-[0.98] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "fill-primary",
        outline:
          "border-border bg-card shadow-xs transition-[background-color,border-color,box-shadow,color,translate] hover:border-(--edge-hover) hover:bg-accent-soft hover:text-accent-strong hover:shadow-(--shadow-card) active:bg-(--press-wash) aria-expanded:bg-accent-soft aria-expanded:text-accent-strong",
        ink: "fill-ink",
        secondary:
          "fill-secondary",
        ghost:
          // Tint with the text colour (not the near-white muted fill) so the hover and pressed
          // states stay visible on white glass in light mode and on smoked glass in dark mode.
          "transition-colors hover:bg-(--hover-wash) hover:text-accent-strong active:bg-(--press-wash) aria-expanded:bg-(--hover-wash) aria-expanded:text-accent-strong",
        destructive:
          // Muted red, always behind a confirm dialog that names the item.
          "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        link: "text-foreground underline decoration-foreground/40 underline-offset-4 hover:decoration-foreground",
      },
      size: {
        // Page and card actions: 40px pills (Finexy "Transfer / Request").
        default:
          "h-10 gap-2 rounded-full px-4 has-data-[icon=inline-end]:pr-3.5 has-data-[icon=inline-start]:pl-3.5",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        // Toolbar controls inside a card: 36px, 12px radius (Finexy "Filter").
        sm: "h-9 gap-1.5 rounded-lg px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        // Touch-first primary (crew Today): 48px pill.
        lg: "h-12 gap-2 rounded-full px-5 text-base [&_svg:not([class*='size-'])]:size-5",
        icon: "grid size-10 place-items-center rounded-full p-0 [&_svg]:block [&_svg:not([class*='size-'])]:size-5",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "grid size-8 place-items-center rounded-full p-0 [&_svg]:block",
        "icon-lg": "grid size-11 place-items-center rounded-full p-0 [&_svg]:block [&_svg:not([class*='size-'])]:size-5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
