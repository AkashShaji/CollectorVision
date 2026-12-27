// Runs every playable test file with plain Node.  Nothing to install.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";

let failed = 0;
for (const name of readdirSync(import.meta.dirname).filter((file) => /^test_playable_.*\.mjs$/.test(file)).sort()) {
  console.log(`\n# ${name}`);
  const { status } = spawnSync(process.execPath, [path.join(import.meta.dirname, name)], { stdio: "inherit" });
  if (status !== 0) failed += 1;
}
console.log(failed ? `\n${failed} test file(s) FAILED` : "\nAll playable tests passed");
process.exit(failed ? 1 : 0);
