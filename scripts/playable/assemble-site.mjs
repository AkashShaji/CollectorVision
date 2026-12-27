// Copy exactly the files the scanner needs into a folder for GitHub Pages and
// stamp the build id and repository into them.
//
//   node scripts/playable/assemble-site.mjs --out DIR --build-id ID --repository OWNER/NAME
//
// This is an allowlist.  Upstream's demo pages are left out, including one that
// runs code saved in the browser and loads scripts from a CDN.  So are local
// Mana Pool prices, which may not be redistributed.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WEB = path.join(ROOT, "examples/web_scanner");
const REQUIRED = [
  "index.html", "app.js", "style.css", "build.json", "coi-serviceworker.js",
  "scanner.worker.mjs", "enricher.worker.mjs", "lib/collectorvision-catalog-v2.mjs",
  "sounds/scan.wav", "sounds/pickup_mid.wav", "sounds/pickup_high.wav",
  "playable", "assets", "vendor",
];
const OPTIONAL = ["data/play-data.json"];
const STAMPED = /\.(html|js|mjs|json)$/;

const { values } = parseArgs({
  options: { out: { type: "string" }, "build-id": { type: "string" }, repository: { type: "string" } },
});
const { out, "build-id": buildId, repository } = values;
if (!out || !/^[\w.-]{1,40}$/.test(buildId ?? "") || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? "")) {
  throw new Error("--out, --build-id and --repository OWNER/NAME are required");
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of [...REQUIRED, ...OPTIONAL]) {
  const source = path.join(WEB, name);
  if (!existsSync(source)) {
    if (OPTIONAL.includes(name)) continue;
    throw new Error(`missing ${name}; run fetch-assets.mjs first`);
  }
  cpSync(source, path.join(out, name), { recursive: true });
}
cpSync(path.join(ROOT, "LICENSE"), path.join(out, "LICENSE.txt"));

for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
  const file = path.join(entry.parentPath, entry.name);
  const top = path.relative(out, file).split(path.sep)[0];
  if (!entry.isFile() || !STAMPED.test(entry.name) || ["assets", "vendor", "data"].includes(top)) continue;
  const text = readFileSync(file, "utf8").replaceAll("__BUILD_ID__", buildId).replaceAll("__GITHUB_REPO__", repository);
  writeFileSync(file, text);
}
console.log(`Site ready in ${path.resolve(out)}`);
