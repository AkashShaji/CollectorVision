import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS, loadSettings, parseSettingsJson, saveSettings, SETTINGS_KEY, validateSettings,
} from "../../examples/web_scanner/playable/settings.mjs";
import { test } from "./playable_fixtures.mjs";

const clone = () => structuredClone(DEFAULT_SETTINGS);
const memoryStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), map };
};

test("defaults validate and round-trip", () => {
  assert.deepEqual(validateSettings(clone()).errors, []);
  const storage = memoryStorage();
  const changed = { ...clone(), keepPrice: 1.25, tournamentKeepPct: null };
  assert.equal(saveSettings(changed, storage), true);
  assert.deepEqual(loadSettings(storage), changed);
});

test("defaults are frozen", () => {
  assert.throws(() => { DEFAULT_SETTINGS.sound.priceTiers.push({}); });
  assert.throws(() => { DEFAULT_SETTINGS.keepPrice = 1; });
});

test("invalid values are rejected", () => {
  const bad = {
    keepPrice: ["0.5", null, -1, Infinity, true],
    purgeRank: ["20000", 0, 1.5, null],
    basicLands: ["burn", null],
    newCardDays: [-1, "180"],
    reviewLegends: ["yes", 1],
    tournamentKeepPct: [0, 101, "1"],
    keepRarities: [null, [], { common: true }, { ...DEFAULT_SETTINGS.keepRarities, rare: "yes" }, { ...DEFAULT_SETTINGS.keepRarities, epic: true }],
    priceSource: ["ebay"],
    version: [0, 2, "1", undefined],
  };
  for (const [key, values] of Object.entries(bad)) {
    for (const value of values) {
      const { settings, errors } = validateSettings({ ...clone(), [key]: value });
      assert.equal(settings, null, `${key}=${JSON.stringify(value)}`);
      assert.ok(errors.some((e) => e.includes(key)), `${key}: ${errors}`);
    }
  }
});

test("sound settings are validated, sorted and de-duplicated", () => {
  const withTiers = (priceTiers) => validateSettings({ ...clone(), sound: { ...clone().sound, priceTiers } });
  const sorted = withTiers([{ min: 5, sound: "jackpot" }, { min: 1, sound: "coin" }]);
  assert.deepEqual(sorted.settings.sound.priceTiers.map((t) => t.min), [1, 5]);
  assert.equal(withTiers([{ min: 1, sound: "coin" }, { min: 1, sound: "jackpot" }]).settings, null);
  assert.equal(withTiers([{ min: Number.NaN, sound: "coin" }]).settings, null);
  assert.equal(withTiers([{ min: 1, sound: "../evil.wav" }]).settings, null);
  assert.equal(withTiers([{ min: 1, sound: "coin", extra: 1 }]).settings, null);
  assert.deepEqual(withTiers([]).errors, []);
});

test("import rejects unknown keys and broken JSON", () => {
  assert.equal(parseSettingsJson("{").settings, null);
  assert.equal(parseSettingsJson("[]").settings, null);
  assert.equal(parseSettingsJson(JSON.stringify({ ...clone(), surprise: 1 })).settings, null);
  assert.equal(parseSettingsJson('{"version":1,"__proto__":{"keepPrice":0}}').settings, null);
  assert.equal(parseSettingsJson(JSON.stringify(clone())).settings.keepPrice, 0.5);
  // JSON.stringify(NaN) is null: the exact failure that would have purged everything.
  assert.equal(parseSettingsJson(JSON.stringify({ ...clone(), keepPrice: Number.NaN })).settings, null);
});

test("missing keys take the default", () => {
  assert.deepEqual(parseSettingsJson('{"version":1,"keepPrice":2}').settings, { ...clone(), keepPrice: 2 });
});

test("corrupt or outdated saved settings fall back to defaults", () => {
  for (const raw of ["{nope", "null", '{"version":0}', '{"version":1,"purgeRank":"x"}', '"hi"']) {
    assert.deepEqual(loadSettings(memoryStorage({ [SETTINGS_KEY]: raw })), clone());
  }
  assert.deepEqual(loadSettings({ getItem() { throw new Error("blocked"); } }), clone());
});
