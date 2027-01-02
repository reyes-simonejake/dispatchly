/**
 * Serves apps/web/dist with the headers and rewrites of vercel.json, so the built demo can be tested as it will be hosted.
 *   sh deploy/demo/build.sh && node deploy/demo/serve.mjs        # http://localhost:4180 (PORT changes it)
 * It refuses to start when index.html has an inline script the Content-Security-Policy would block.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const config = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
const dist = join(root, config.outputDirectory);
const port = Number(process.env.PORT ?? 4180);

const csp = config.headers.flatMap((h) => h.headers).find((h) => h.key === "Content-Security-Policy").value;
for (const [, script] of readFileSync(join(dist, "index.html"), "utf8").matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  const hash = `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  if (!csp.includes(hash)) throw new Error(`The inline script in index.html changed. Put ${hash} in script-src in vercel.json.`);
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" };
const matches = (source, path) => new RegExp(`^${source}$`).test(path);

createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  for (const rule of config.headers) if (matches(rule.source, path)) for (const { key, value } of rule.headers) res.setHeader(key, value);
  let file = join(dist, normalize(path));
  // A file that exists wins over a rewrite, as on Vercel.
  if (!existsSync(file) || statSync(file).isDirectory()) {
    const rewrite = config.rewrites.find((r) => matches(r.source, path));
    if (!rewrite) return void res.writeHead(404).end("Not found");
    file = join(dist, rewrite.destination);
  }
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
}).listen(port, "127.0.0.1", () => console.log(`demo on http://localhost:${port}`));
