#!/usr/bin/env node
/**
 * WCAG 2.x contrast check for the design tokens in src/index.css (light and dark).
 * Reads the hex tokens from the two token blocks, composites the translucent chrome
 * surfaces over the canvas, and prints one table.
 * Exit code 1 if any pair is below its minimum (4.5 text, 3 large text / UI / marks).
 *
 *   node apps/web/scripts/contrast.mjs            # table
 *   node apps/web/scripts/contrast.mjs --md       # markdown table (for reports)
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
const darkRaw = { ...lightRaw, ...parse(block(".dark,\n.theme-dark {")) };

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

function resolve(raw) {
  const get = (k) => {
    let v = raw[k];
    const m = v?.match(/^var\(--([\w-]+)\)$/);
    return m ? get(m[1]) : v;
  };
  return get;
}

function suite(mode, raw) {
  const get = resolve(raw);
  const px = (k) => {
    const v = get(k);
    if (v.startsWith("#")) return hex(v);
    throw new Error(`${k} is not a hex: ${v}`);
  };
  // Canvas is a flat colour; glass chrome is composited over it.
  const canvasWorst = px("background");
  const glass = (k, under = canvasWorst) => {
    const g = rgba(get(k));
    return over(g.c, g.a, under);
  };
  const surf = {
    card: px("card"),
    canvas: canvasWorst,
    "glass (72%)": glass("glass-bg"),
    "glass-strong (92%)": glass("glass-bg-strong"),
    popover: glass("popover"),
    muted: px("muted"),
    "row-bg": px("row-bg"),
    "row-hover": px("row-hover"),
    "row-selected": px("row-selected"),
    "accent-soft": px("accent-soft"),
  };
  const rows = [];
  const add = (group, fg, bg, min, fgRGB, bgRGB) => rows.push({ mode, group, fg, bg, min, ratio: ratio(fgRGB, bgRGB) });
  const ui = (fgTok, bgTok, bgRGB, min = 3) => add("ui", fgTok, bgTok, min, px(fgTok), bgRGB);
  const text = (fgTok, bgTok, bgRGB, min = 4.5) => add("text", fgTok, bgTok, min, px(fgTok), bgRGB);

  for (const [name, rgb] of Object.entries(surf)) {
    text("foreground", name, rgb);
    text("ink-muted", name, rgb);
  }
  for (const name of ["card", "glass-strong (92%)", "muted", "row-bg"]) text("ink-subtle", name, surf[name]);
  for (const name of ["card", "glass-strong (92%)", "accent-soft", "row-selected"]) text("accent-strong", name, surf[name]);
  // Gradient fills: the text colour is checked at every gradient endpoint (the worst point of a linear gradient).
  for (const e of ["primary-hi", "primary-mid", "primary-lo"]) text("primary-foreground", `${e} (gradient stop)`, px(e));
  for (const e of ["ink", "ink-hi", "ink-lo"]) text("ink-foreground", `${e} (gradient stop)`, px(e));
  for (const e of ["secondary", "secondary-hi", "secondary-lo"]) text("secondary-foreground", `${e} (gradient stop)`, px(e));
  // Hover-state primary fill (the brighter gradient stops).
  for (const [i, h] of [...get("primary-gradient-hover").matchAll(/#[0-9a-f]{6}/gi)].entries()) add("text", "primary-foreground", `primary hover stop ${i + 1}`, 4.5, px("primary-foreground"), hex(h[0]));
  // Translucent hover and press washes over a card, and the featured tint (primary-50 / its dark counterpart).
  for (const w of ["hover-wash", "press-wash"]) {
    const g = rgba(get(w));
    const under = over(g.c, g.a, surf.card);
    text("foreground", `${w} on card`, under);
    text("ink-muted", `${w} on card`, under);
    text("accent-strong", `${w} on card`, under);
  }
  for (const t of ["foreground", "ink-muted", "accent-strong"]) text(t, "primary-50 (featured tint)", px("primary-50"));
  text("ink-muted", "secondary-soft", px("secondary-soft"));
  text("primary-foreground", "primary-lo (button pressed)", px("primary-lo"));
  // Hover and selected washes: body text and primary text on the wash colours.
  text("accent-strong", "row-hover", surf["row-hover"]);
  text("secondary-strong", "canvas", surf.canvas);
  text("secondary-strong", "glass-strong (92%)", surf["glass-strong (92%)"]);
  text("status-progress", "row-selected", surf["row-selected"]);
  text("ring-outer", "card", surf.card, 3);
  text("ring-outer", "canvas", surf.canvas, 3);
  text("foreground", "secondary-soft", px("secondary-soft"));
  text("secondary-strong", "card", surf.card);
  text("secondary-strong", "secondary-soft", px("secondary-soft"));
  text("destructive-foreground", "destructive (fill)", px("destructive"));
  text("destructive", "card", surf.card);
  text("destructive", "destructive-soft", px("destructive-soft"));
  text("sidebar-foreground", "sidebar", px("sidebar"));
  for (const s of ["late", "risk", "done", "progress", "neutral"]) {
    text(`status-${s}`, `status-${s}-soft (chip)`, px(`status-${s}-soft`));
    text(`status-${s}`, "card", surf.card);
    text(`status-${s}`, "glass-strong (92%)", surf["glass-strong (92%)"]);
    add("ui", `status-${s}-dot`, "card", 3, px(`status-${s}-dot`), surf.card);
  }
  for (const i of [1, 2, 3]) text(`avatar-${i}-foreground`, `avatar-${i}`, px(`avatar-${i}`));
  // UI components and graphical marks (3:1).
  ui("ring", "card", surf.card);
  ui("ring", "canvas", surf.canvas);
  ui("secondary-strong", "canvas", surf.canvas);
  ui("primary", "card", surf.card);
  ui("primary", "canvas", surf.canvas);
  ui("ink", "canvas", surf.canvas);
  for (let i = 1; i <= 5; i++) ui(`chart-${i}`, "card", surf.card);
  ui("chart-muted", "card", surf.card);
  ui("secondary-strong", "card", surf.card);
  ui("status-neutral-dot", "card", surf.card);
  // Smoked panel (always dark tokens) on the page canvas of this mode.
  const dk = resolve(darkRaw);
  const dpx = (k) => hex(dk(k));
  const smokeG = rgba(get("smoke-bg") ?? "");
  const smoke = smokeG ? over(smokeG.c, smokeG.a, canvasWorst) : null;
  if (smoke) {
    add("smoke", "foreground (dark)", "smoke panel", 4.5, dpx("foreground"), smoke);
    add("smoke", "ink-muted (dark)", "smoke panel", 4.5, dpx("ink-muted"), smoke);
    add("smoke", "status-late (dark)", "smoke panel", 4.5, dpx("status-late"), smoke);
    add("smoke", "primary (dark)", "smoke panel", 3, dpx("primary"), smoke);
    add("smoke", "foreground (light)", "smoke-active row", 4.5, hex(lightRaw.foreground), hex(lightRaw["smoke-active"]));
    add("smoke", "ink-muted (light)", "smoke-active row", 4.5, hex(lightRaw["ink-muted"]), hex(lightRaw["smoke-active"]));
  }
  return rows;
}

const all = [...suite("light", lightRaw), ...suite("dark", darkRaw)];
const md = process.argv.includes("--md");
const fmt = (r) => r.ratio.toFixed(2);
if (md) {
  console.log("| Mode | Foreground | Background | Min | Ratio | Result |\n|---|---|---|---|---|---|");
  for (const r of all) console.log(`| ${r.mode} | ${r.fg} | ${r.bg} | ${r.min} | ${fmt(r)} | ${r.ratio >= r.min ? "pass" : "FAIL"} |`);
} else {
  for (const r of all) console.log(`${r.ratio >= r.min ? "ok  " : "FAIL"} ${r.mode.padEnd(5)} ${fmt(r).padStart(6)} (min ${r.min})  ${r.fg}  on  ${r.bg}`);
}
const fails = all.filter((r) => r.ratio < r.min);
console.error(`\n${all.length} pairs, ${fails.length} failing`);
process.exit(fails.length ? 1 : 0);
