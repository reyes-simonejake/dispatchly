#!/usr/bin/env node
/**
 * WCAG 2.x contrast check for the ink / paper / lime tokens in src/index.css (light and dark).
 * Composites the translucent glass surfaces over the worst-case point of the canvas wash
 * and prints one table. Exit code 1 if any pair is below its minimum
 * (4.5 text, 3 for UI parts and graphical marks).
 *
 *   node apps/web/scripts/contrast.mjs          # table
 *   node apps/web/scripts/contrast.mjs --md     # markdown table (for reports)
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../src/index.css", import.meta.url)), "utf8");
const block = (head) => {
  const i = css.indexOf(head);
  return css.slice(i, css.indexOf("\n}\n", i));
};
const parse = (b) => {
  const t = {};
  for (const m of b.matchAll(/--([\w-]+):\s*([^;]+);/g)) t[m[1]] = m[2].trim();
  return t;
};
const lightRaw = parse(block(":root,\n.theme-light {"));
const darkRaw = { ...lightRaw, ...parse(block(".dark,\n.theme-dark {")), ...parse(block(".dark {")) };

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgba = (s) => {
  const m = s.match(/rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)/);
  return m ? { c: [+m[1], +m[2], +m[3]], a: m[4] === undefined ? 1 : +m[4] } : null;
};
const over = (top, a, bottom) => top.map((v, i) => Math.round(v * a + bottom[i] * (1 - a)));
const lum = ([r, g, b]) => {
  const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const resolve = (raw) => {
  const get = (k) => {
    const v = raw[k];
    const m = v?.match(/^var\(--([\w-]+)\)$/);
    return m ? get(m[1]) : v;
  };
  return get;
};

function suite(mode, raw) {
  const get = resolve(raw);
  const px = (k) => {
    const v = get(k);
    if (!v?.startsWith("#")) throw new Error(`${k} is not a hex: ${v}`);
    return hex(v);
  };
  // Worst-case canvas point: the strongest wash blob over its base (darkest in light, lightest in dark).
  const base = px("background");
  const blobs = [...get("canvas-wash").matchAll(/rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/g)].map((m) => ({ c: [+m[1], +m[2], +m[3]], a: +m[4] }));
  const pts = [base, ...blobs.map((b) => over(b.c, b.a, base))];
  const canvas = pts.sort((p, q) => (mode === "light" ? lum(p) - lum(q) : lum(q) - lum(p)))[0];
  const glass = (k) => {
    const g = rgba(get(k));
    return over(g.c, g.a, canvas);
  };
  const surf = {
    card: px("card"),
    canvas,
    "glass (64%)": glass("glass-bg"),
    "glass-strong (86%)": glass("glass-bg-strong"),
    muted: px("muted"),
    "row-bg": px("row-bg"),
    "row-hover": px("row-hover"),
    "row-selected": px("row-selected"),
    "accent-soft (chip)": px("accent-soft"),
  };
  const rows = [];
  const add = (group, fg, bg, min, f, b) => rows.push({ mode, group, fg, bg, min, ratio: ratio(f, b) });
  const text = (fgTok, bgName, bgRGB, min = 4.5) => add("text", fgTok, bgName, min, px(fgTok), bgRGB);

  for (const [name, rgb] of Object.entries(surf)) text("foreground", name, rgb);
  for (const name of ["card", "canvas", "glass (64%)", "glass-strong (86%)", "muted", "row-bg", "row-hover", "row-selected"]) text("muted-foreground", name, surf[name]);
  text("accent-strong", "card", surf.card);
  text("accent-strong", "accent-soft (chip)", surf["accent-soft (chip)"]);
  text("primary-foreground", "primary (lime fill)", px("primary"));
  text("ink-foreground", "ink (fill)", px("ink"));
  text("secondary-foreground", "secondary (fill)", px("secondary"));
  text("sidebar-foreground", "sidebar", px("sidebar"));
  text("sidebar-primary-foreground", "sidebar-primary", px("sidebar-primary"));
  for (const i of [1, 2, 3]) text(`avatar-${i}-foreground`, `avatar-${i}`, px(`avatar-${i}`));
  // UI components and graphical marks (3:1).
  const ui = (fgTok, bgName, bgRGB) => add("ui", fgTok, bgName, 3, px(fgTok), bgRGB);
  ui("ring", "card", surf.card);
  ui("ring", "canvas", surf.canvas);
  // chart-1 is the lime fill: it is always paired with ink (chart-2) and a label, never alone.
  ui("chart-2", "card", surf.card);
  ui("chart-3", "card", surf.card);
  // Smoked panel (always the dark tokens) on this mode's canvas.
  const dk = resolve(darkRaw);
  const dpx = (k) => hex(dk(k));
  const sg = rgba(get("smoke-bg"));
  const smoke = over(sg.c, sg.a, canvas);
  add("smoke", "foreground (dark)", "smoke panel", 4.5, dpx("foreground"), smoke);
  add("smoke", "muted-foreground (dark)", "smoke panel", 4.5, dpx("muted-foreground"), smoke);
  add("smoke", "primary lime (dark)", "smoke panel", 3, dpx("primary"), smoke);
  return rows;
}

const all = [...suite("light", lightRaw), ...suite("dark", darkRaw)];
const fmt = (r) => r.ratio.toFixed(2);
if (process.argv.includes("--md")) {
  console.log("| Mode | Foreground | Background | Min | Ratio | Result |\n|---|---|---|---|---|---|");
  for (const r of all) console.log(`| ${r.mode} | ${r.fg} | ${r.bg} | ${r.min} | ${fmt(r)} | ${r.ratio >= r.min ? "pass" : "FAIL"} |`);
} else {
  for (const r of all) console.log(`${r.ratio >= r.min ? "ok  " : "FAIL"} ${r.mode.padEnd(5)} ${fmt(r).padStart(6)} (min ${r.min})  ${r.fg}  on  ${r.bg}`);
}
const fails = all.filter((r) => r.ratio < r.min);
console.error(`\n${all.length} pairs, ${fails.length} failing`);
process.exit(fails.length ? 1 : 0);
