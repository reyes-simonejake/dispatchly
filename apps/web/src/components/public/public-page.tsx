import type { ReactNode } from "react";
import { LogoMark } from "@/components/common/logo-mark";
import { StoryBar } from "@/components/shell/story-bar";

/** Centred card for the two screens outside the app shell: sign-in and the booking form. */
export function PublicPage({ title, description, children, wide = false }: { title: string; description: string; children: ReactNode; wide?: boolean }) {
  return (
    <main className={`mx-auto flex min-h-svh w-full ${wide ? "max-w-2xl" : "max-w-lg"} flex-col justify-center gap-5 px-3 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-6`}>
      {__USE_MOCKS__ ? <StoryBar /> : null}
      <p className="inline-flex items-center gap-2 self-start rounded-full glass py-1.5 pr-4 pl-1.5 text-base font-medium tracking-tight">
        <LogoMark />
        <span translate="no">Dispatchly</span>
      </p>
      <div className="surface-card grid gap-5 p-5 sm:p-7">
        <div className="grid gap-1.5">
          <h1 className="text-2xl font-medium tracking-tight text-balance break-words">{title}</h1>
          <p className="text-sm text-pretty text-muted-foreground">{description}</p>
        </div>
        {children}
      </div>
    </main>
  );
}
