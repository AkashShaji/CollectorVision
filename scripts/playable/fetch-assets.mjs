// Download the scanner bundle (models, ONNX Runtime, v1 catalog), check it
// against the SHA-256 pinned in assets.bundle.json, and unpack it.
//
//   node scripts/playable/fetch-assets.mjs [--out examples/web_scanner]
//
// Your own release is tried first, then upstream.  Both must match the pin, so
// it does not matter who hosts the file: a changed bundle is refused.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WEB = path.join(ROOT, "examples/web_scanner");
const { values } = parseArgs({ options: { out: { type: "string", default: WEB } } });
const pin = JSON.parse(readFileSync(path.join(WEB, "assets.bundle.json"), "utf8"));
if (!/^[0-9a-f]{64}$/.test(pin.sha256) || !Number.isInteger(pin.size)) throw new Error("assets.bundle.json has no valid pin");

const own = process.env.GITHUB_REPOSITORY;
const repositories = [...new Set([own, pin.upstream_repository])].filter((name) => /^[\w.-]+\/[\w.-]+$/.test(name ?? ""));

async function download() {
  for (const repository of repositories) {
    const url = `https://github.com/${repository}/releases/download/${pin.release}/${pin.file}`;
    const response = await fetch(url);
    if (!response.ok) {
      console.log(`${repository}: HTTP ${response.status}`);
      continue;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > pin.size) break;
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (size === pin.size && hash === pin.sha256) {
      console.log(`${repository}: bundle matches the pinned SHA-256`);
      return bytes;
    }
    console.log(`${repository}: REFUSED, the bundle does not match the pinned SHA-256`);
  }
  throw new Error("no source has the pinned bundle");
}

const bytes = await download();
const temp = mkdtempSync(path.join(tmpdir(), "scanner-assets-"));
try {
  const archive = path.join(temp, "bundle.tar.zst");
  writeFileSync(archive, bytes);
  const out = path.resolve(values.out);
  mkdirSync(out, { recursive: true });
  for (const name of ["assets", "vendor", "bundle-metadata.json"]) rmSync(path.join(out, name), { recursive: true, force: true });
  // Windows' own tar reads zstd; the one in Git for Windows does not.
  const windowsTar = path.join(process.env.SystemRoot ?? "", "System32", "tar.exe");
  const [tar, flags] = process.platform === "win32" && existsSync(windowsTar) ? [windowsTar, ["-xf"]] : ["tar", ["--zstd", "-xf"]];
  execFileSync(tar, [...flags, archive, "-C", out, "assets", "vendor", "bundle-metadata.json"], { stdio: "inherit" });
  console.log(`Unpacked to ${out}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
