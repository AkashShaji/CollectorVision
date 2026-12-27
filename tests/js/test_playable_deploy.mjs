// Guards on the deploy setup, so an upstream merge cannot quietly undo them.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { test } from "./playable_fixtures.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (name) => readFileSync(path.join(ROOT, name), "utf8").replaceAll("\r\n", "\n");
const WORKFLOWS = ".github/workflows";
const workflows = readdirSync(path.join(ROOT, WORKFLOWS)).map((name) => [name, read(`${WORKFLOWS}/${name}`)]);

test("the asset refresh workflow stays deleted", () => {
  assert.equal(existsSync(path.join(ROOT, WORKFLOWS, "refresh-web-scanner-assets.yml")), false);
  assert.deepEqual(workflows.map(([name]) => name).sort(), ["ci.yml", "deploy-pages.yml"],
    "a new workflow appeared: read it before allowing it here");
});

test("every action is pinned to a commit", () => {
  for (const [name, text] of workflows) {
    for (const [, action] of text.matchAll(/uses:\s*(\S+)/g)) assert.match(action, /@[0-9a-f]{40}$/, `${name}: ${action}`);
  }
});

test("only the publish job has write access", () => {
  for (const [name, text] of workflows) {
    const writes = [...text.matchAll(/^\s*([\w-]+): write$/gm)].map(([, scope]) => scope).sort();
    assert.deepEqual(writes, name === "deploy-pages.yml" ? ["id-token", "pages"] : [], name);
  }
  const publish = read(`${WORKFLOWS}/deploy-pages.yml`).split("\n  deploy:\n")[1];
  assert.ok(publish.includes("pages: write") && !/^\s*-?\s*run:/m.test(publish));
});

test("the scanner bundle is pinned", () => {
  const pin = JSON.parse(read("examples/web_scanner/assets.bundle.json"));
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  assert.ok(Number.isInteger(pin.size));
});

test("the page inserts no outside text as HTML and links no demo pages", () => {
  const files = ["app.js", ...readdirSync(path.join(ROOT, "examples/web_scanner/playable")).map((name) => `playable/${name}`)];
  for (const file of files) {
    const text = read(`examples/web_scanner/${file}`);
    assert.doesNotMatch(text, /insertAdjacentHTML|outerHTML|document\.write/, file);
    for (const [, value] of text.matchAll(/innerHTML\s*=\s*(`[^`]*`|"[^"]*")/g)) {
      for (const [, expression] of value.matchAll(/\$\{([^}]*)\}/g)) {
        assert.ok(["new Date().toLocaleTimeString()", "level.toUpperCase()", "step.label"].includes(expression), `${file}: ${expression}`);
      }
    }
    assert.equal((text.match(/innerHTML/g) ?? []).length, file === "app.js" ? 3 : 0, `${file}: new innerHTML use`);
  }
  assert.doesNotMatch(read("examples/web_scanner/index.html"), /model_benchmark|screen_capture|catalog_v2_example/);
});

test("the local server is not reachable from the network", () => {
  assert.match(read("scripts/run_web_scanner_local.sh"), /http\.server "\$PORT" --bind 127\.0\.0\.1/);
  assert.match(read("scripts/playable/serve.mjs"), /"127\.0\.0\.1"/);
});
