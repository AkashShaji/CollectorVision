// Make local Mana Pool price files for your own use on this computer.
//
//   node scripts/playable/build-manapool.mjs [--input singles.json]
//
// Mana Pool's terms (https://manapool.com/terms) forbid automated download,
// storage or distribution of its content without its written consent.  Get that
// consent before running this.  The output is ignored by Git and is never
// included in the deployed site.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { shardManaPool } from "../../examples/web_scanner/playable/mana-pool.mjs";

const URL_SINGLES = "https://manapool.com/api/v1/prices/singles";
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../examples/web_scanner/data/manapool");
const { values } = parseArgs({ options: { input: { type: "string" }, "i-have-permission": { type: "boolean", default: false } } });

if (!values.input && !values["i-have-permission"]) {
  console.error("Mana Pool's terms require its written consent for automated downloads.");
  console.error("With that consent, run again with --i-have-permission, or pass a file you have with --input.");
  process.exit(1);
}
const raw = values.input
  ? JSON.parse(readFileSync(values.input, "utf8"))
  : await fetch(URL_SINGLES).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))));

const { asOf, shards } = shardManaPool(raw);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (let i = 0; i < 256; i += 1) {
  const prefix = i.toString(16).padStart(2, "0");
  writeFileSync(path.join(OUT, `${prefix}.json`), JSON.stringify(shards[prefix] ?? {}));
}
writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ asOf }));
console.log(`Wrote prices dated ${asOf} to ${OUT}`);
