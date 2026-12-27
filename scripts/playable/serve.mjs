// Local web server for the scanner.  Only this computer can reach it.
//
//   node scripts/playable/serve.mjs [--port 8040] [--root examples/web_scanner]

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: process.env.PORT ?? "8040" },
    root: { type: "string", default: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../examples/web_scanner") },
  },
});
const root = path.resolve(values.root);
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".wav": "audio/wav",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8",
};

if (!existsSync(path.join(root, "assets", "manifest.json"))) {
  console.error("The scanner models are missing. Run this first: node scripts/playable/fetch-assets.mjs");
  process.exit(1);
}

createServer((request, response) => {
  let file;
  try {
    file = path.join(root, decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    if (file.endsWith(path.sep)) file = path.join(file, "index.html");
  } catch {
    response.writeHead(400).end();
    return;
  }
  const inside = file.startsWith(root + path.sep);
  if (!inside || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    return;
  }
  response.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "Content-Length": statSync(file).size,
    "Cache-Control": "no-cache",
    // Lets the recogniser use several threads.
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
  });
  createReadStream(file).pipe(response);
}).listen(Number(values.port), "127.0.0.1", () => console.log(`Scanner: http://localhost:${values.port}`));
