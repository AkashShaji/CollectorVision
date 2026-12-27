// Download tournament play data, check it, and write a trimmed copy.
//
//   node scripts/playable/fetch-play-data.mjs [--out FILE] [--fallback URL]
//
// The download is untrusted: it is size-limited, parsed and rebuilt from
// checked values only, and nothing in it is ever passed to a shell.  If it is
// bad or incomplete, the last good copy (from the live site) is kept.  With
// neither, no file is written and the app sends would-be purges to review.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  MAX_PLAY_DATA_BYTES, parsePlayData, PLAY_DATA_URL, playDataProblem,
} from "../../examples/web_scanner/playable/play-data.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({
  options: {
    out: { type: "string", default: path.join(ROOT, "examples/web_scanner/data/play-data.json") },
    fallback: { type: "string", default: "" },
  },
});

async function read(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_PLAY_DATA_BYTES) throw new Error("file is too large");
    chunks.push(chunk);
  }
  const data = parsePlayData(Buffer.concat(chunks).toString("utf8"));
  const problem = playDataProblem(data, Date.now());
  if (problem) throw new Error(problem);
  return data;
}

let written = false;
for (const [label, url] of [["CardScanner release", PLAY_DATA_URL], ["last good copy", values.fallback]]) {
  if (!url || written) continue;
  try {
    const data = await read(url);
    mkdirSync(path.dirname(values.out), { recursive: true });
    writeFileSync(values.out, JSON.stringify(data));
    console.log(`Tournament data: ${label}, dated ${data.asOf}`);
    written = true;
  } catch (error) {
    // Fixed text plus our own error messages; no content from the file.
    console.log(`Tournament data: ${label} not usable: ${error.message}`);
  }
}
if (!written) console.log("Tournament data: none. The app will send would-be purges to review.");
