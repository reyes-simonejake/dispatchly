import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none pointer-coarse:min-h-11 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:scale-[0.98] motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-[color-mix(in_oklch,var(--primary),var(--foreground)_10%)]",
        outline:
          "border-border bg-card hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        ink: "bg-ink text-ink-foreground hover:bg-ink/85",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          // Tint with the text colour (not the near-white muted fill) so the hover and pressed
          // states stay visible on white glass in light mode and on smoked glass in dark mode.
          "hover:bg-foreground/10 hover:text-foreground active:bg-foreground/15 aria-expanded:bg-foreground/10 aria-expanded:text-foreground dark:hover:bg-foreground/14 dark:active:bg-foreground/20 dark:aria-expanded:bg-foreground/14",
        destructive:
          // Three-colour rule: destructive actions are ink; the confirm dialog names the item.
          "bg-ink text-ink-foreground hover:bg-ink/85",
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
        icon: "grid size-10 place-items-center rounded-full p-0 pointer-coarse:size-11 [&_svg]:block [&_svg:not([class*='size-'])]:size-5",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "grid size-8 place-items-center rounded-full p-0 pointer-coarse:size-11 [&_svg]:block",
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
