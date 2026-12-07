import { useTheme } from "@/lib/theme"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const Toaster = ({ ...props }: ToasterProps) => {
  const { resolvedTheme: theme } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      position="top-center"
      offset={{ top: 84 }}
      mobileOffset={{ top: 76, left: 12, right: 12 }}
      style={
        {
          "--normal-bg": "var(--glass-bg-strong)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "transparent",
          "--border-radius": "1rem",
          "--width": "min(26rem, calc(100vw - 1.5rem))",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast items-center! gap-3! p-3.5! pr-3! text-sm! shadow-pop! backdrop-blur-xl backdrop-saturate-150",
          title: "font-medium! text-sm!",
          description: "text-muted-foreground! text-[0.8125rem]! leading-snug!",
          icon: "m-0! size-5! [&_svg]:size-5!",
          actionButton: "h-8! rounded-full! bg-ink! px-3.5! text-xs! font-medium! text-ink-foreground! transition-[opacity,scale] hover:opacity-90 active:scale-[0.97]",
          cancelButton: "h-8! rounded-full! bg-secondary! px-3.5! text-xs! font-medium! text-foreground!",
          closeButton: "bg-card! border-border!",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
