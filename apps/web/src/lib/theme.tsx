import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

export type Theme = "light" | "dark" | "system";

export const isTheme = (v: string): v is Theme => v === "light" || v === "dark" || v === "system";

const STORAGE_KEY = "dispatchly.theme";
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

interface ThemeState {
  theme: Theme;
  resolvedTheme: "light" | "dark";
  /** `from`: the point the new theme grows out of (the toggle you pressed), in viewport px. */
  setTheme: (theme: Theme, from?: { x: number; y: number }) => void;
}

const ThemeContext = createContext<ThemeState | null>(null);

function readTheme(): Theme {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === "light" || v === "dark" ? v : "system";
}

function applyTheme(resolved: "light" | "dark") {
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
}

const REVEAL_MS = 450;
const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Switches theme with motion:
 *   - View Transitions API: the new theme is revealed as a circle growing from `from`
 *     (450ms ease-out), over a frozen snapshot of the old one.
 *   - No API: colours crossfade for 200ms (`.theme-fading` in index.css).
 *   - Reduced motion: instant.
 */
function switchWithMotion(commit: () => void, from?: { x: number; y: number }) {
  if (prefersReducedMotion()) return commit();
  if (typeof document.startViewTransition === "function") {
    const transition = document.startViewTransition(commit);
    const x = from?.x ?? window.innerWidth / 2;
    const y = from?.y ?? 0;
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    transition.ready
      .then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          { duration: REVEAL_MS, easing: "cubic-bezier(0.2, 0, 0, 1)", pseudoElement: "::view-transition-new(root)" },
        );
      })
      .catch(() => undefined);
    return;
  }
  const root = document.documentElement;
  root.classList.add("theme-fading");
  commit();
  window.setTimeout(() => root.classList.remove("theme-fading"), 260);
}

function subscribeSystem(onChange: () => void) {
  const mql = media();
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

/**
 * Light / dark / system theme on <html class="dark">. index.html applies the stored
 * choice before first paint, so there is no flash; this keeps it in sync afterwards.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(readTheme);
  const systemDark = useSyncExternalStore(subscribeSystem, () => media().matches);
  const resolvedTheme = theme === "system" ? (systemDark ? "dark" : "light") : theme;

  // Keeps <html> in step for changes without a click (the OS switching light/dark).
  useEffect(() => applyTheme(resolvedTheme), [resolvedTheme]);

  const setTheme = useCallback(
    (next: Theme, from?: { x: number; y: number }) => {
      localStorage.setItem(STORAGE_KEY, next);
      const nextResolved = next === "system" ? (media().matches ? "dark" : "light") : next;
      // Same look (e.g. "system" that resolves to the current theme): no animation.
      if (nextResolved === resolvedTheme) return setThemeState(next);
      switchWithMotion(() => {
        // The view transition snapshots the DOM right after this callback, so React and
        // the <html> class must both be updated synchronously here.
        flushSync(() => setThemeState(next));
        applyTheme(nextResolved);
      }, from);
    },
    [resolvedTheme],
  );

  const value = useMemo(() => ({ theme, resolvedTheme, setTheme }), [theme, resolvedTheme, setTheme]);
  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): ThemeState {
  const ctx = use(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
