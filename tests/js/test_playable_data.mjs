// Play data and Mana Pool files: untrusted input checks.
import assert from "node:assert/strict";

import {
  bestShare, MAX_PLAY_DATA_BYTES, parsePlayData, PLAY_FORMATS, playDataProblem,
} from "../../examples/web_scanner/playable/play-data.mjs";
import { ManaPoolPrices, shardManaPool } from "../../examples/web_scanner/playable/mana-pool.mjs";
import { DAY, NOW, test, uuid } from "./playable_fixtures.mjs";

const VIRTUES_RUIN = "fc070e97-73ac-4028-9432-ff2012f2e778";

function rawPlayData(patch = {}) {
  const formats = {};
  for (const name of PLAY_FORMATS) {
    const cards = {};
    for (let i = 0; i < 600; i += 1) cards[uuid(i)] = [i % 50, i];
    formats[name] = { decks: 2000, events: 10, cards };
  }
  formats.vintage.cards[VIRTUES_RUIN] = [129, 450];
  formats.legacy.cards[VIRTUES_RUIN] = [17, 691];
  return { version: 1, kind: "cardscanner-play-data", as_of: "2026-12-21", names: {}, formats, ...patch };
}
const parse = (value) => parsePlayData(JSON.stringify(value));

test("complete data is trimmed and usable", () => {
  const data = parse(rawPlayData());
  assert.equal(playDataProblem(data, NOW), null);
  assert.deepEqual(bestShare(data, VIRTUES_RUIN), { format: "vintage", bp: 129 });
  assert.equal(bestShare(data, uuid(99999)), null);
  assert.equal(bestShare(data, "constructor"), null);
  assert.deepEqual(Object.keys(data).sort(), ["asOf", "formats", "kind", "version"]);
  assert.deepEqual(parse(data), data, "the trimmed copy parses to itself");
});

test("each missing format makes the data unusable for purging", () => {
  for (const name of PLAY_FORMATS) {
    const raw = rawPlayData();
    delete raw.formats[name];
    assert.equal(playDataProblem(parse(raw), NOW), `missing ${name}`);
  }
});

test("thin, old and future data is not enough", () => {
  const thin = rawPlayData();
  thin.formats.pauper.cards = { [uuid(1)]: [5, 1] };
  assert.equal(playDataProblem(parse(thin), NOW), "too few pauper cards");
  const fewDecks = rawPlayData();
  fewDecks.formats.pioneer.decks = 10;
  assert.equal(playDataProblem(parse(fewDecks), NOW), "too few pioneer decks");
  const data = parse(rawPlayData());
  assert.equal(playDataProblem(data, Date.parse("2026-12-21") + 21 * DAY), null);
  assert.match(playDataProblem(data, Date.parse("2026-12-21") + 21 * DAY + 1), /too old/);
  assert.match(playDataProblem(data, NOW - 30 * DAY), /future/);
  assert.equal(playDataProblem(null, NOW), "not loaded");
  assert.match(playDataProblem(data, Number.NaN), /too old/);
});

test("malformed play data is rejected outright", () => {
  const broken = (edit) => {
    const raw = rawPlayData();
    edit(raw);
    return () => parse(raw);
  };
  for (const edit of [
    (r) => { r.version = 2; },
    (r) => { r.as_of = "$(rm -rf /)"; },
    (r) => { r.as_of = 20261221; },
    (r) => { r.formats = []; },
    (r) => { r.formats.modern = null; },
    (r) => { r.formats.modern.cards = []; },
    (r) => { r.formats.modern.decks = "many"; },
    (r) => { r.formats.modern.cards["<img src=x onerror=alert(1)>"] = [1, 1]; },
    (r) => { r.formats.modern.cards[uuid(1)] = ["100", 1]; },
    (r) => { r.formats.modern.cards[uuid(1)] = [10001, 1]; },
    (r) => { r.formats.modern.cards[uuid(1)] = [-1, 1]; },
    (r) => { r.formats.modern.cards[uuid(1)] = null; },
  ]) assert.throws(broken(edit), /rejected/, edit.toString());
  assert.throws(() => parsePlayData("{"), /JSON/);
  assert.throws(() => parsePlayData("x".repeat(MAX_PLAY_DATA_BYTES + 1)), /too large/);
});

const manaPoolItem = (patch) => ({
  scryfall_id: uuid(1), scryfall_ids: [uuid(1)], price_cents: 20, price_cents_lp_plus: 25,
  price_cents_foil: null, price_cents_lp_plus_foil: null, price_cents_etched: null, ...patch,
});
const manaPoolList = (...data) => ({ meta: { as_of: "2026-12-27T05:01:30.923Z" }, data });

test("Mana Pool list is sharded, preferring lightly played or better", () => {
  const { shards, asOf } = shardManaPool(manaPoolList(
    manaPoolItem(),
    manaPoolItem({ price_cents_lp_plus: 22, price_cents_foil: 300 }),
    manaPoolItem({ scryfall_id: uuid(0xab000000), scryfall_ids: [uuid(0xab000000)], price_cents_lp_plus: null }),
    manaPoolItem({ scryfall_id: "../x", scryfall_ids: [] }),
    manaPoolItem({ scryfall_id: uuid(3), scryfall_ids: [], price_cents: null, price_cents_lp_plus: null }),
  ));
  assert.equal(asOf, "2026-12-27T05:01:30.923Z");
  assert.deepEqual(shards, { "00": { [uuid(1)]: [22, 300, null] }, ab: { [uuid(0xab000000)]: [20, null, null] } });
  assert.throws(() => shardManaPool({ data: "x" }));
});

function fileServer(files) {
  return async (url) => {
    const name = url.split("/").at(-1);
    return { ok: name in files, status: name in files ? 200 : 404, json: async () => files[name] };
  };
}

await test("Mana Pool prices load by shard and report problems", async () => {
  const files = { "index.json": { asOf: new Date(NOW - DAY).toISOString() }, "00.json": { [uuid(1)]: [22, 300, null] } };
  const pool = new ManaPoolPrices({ fetchImpl: fileServer(files), now: () => NOW });
  assert.equal(await pool.open(), true);
  assert.equal(await pool.ensure([uuid(1), uuid(2)]), true);
  assert.deepEqual(pool.get(uuid(1)), { usd: 0.22, usdFoil: 3, usdEtched: null });
  assert.equal(pool.get(uuid(2)), undefined);
  await pool.ensure([uuid(0xff000000)]);
  assert.match(pool.problem, /could not be loaded/);
  assert.equal(pool.get(uuid(1)), undefined, "a failed file drops back to Scryfall everywhere");

  const missing = new ManaPoolPrices({ fetchImpl: fileServer({}), now: () => NOW });
  assert.equal(await missing.open(), false);
  const old = new ManaPoolPrices({ fetchImpl: fileServer(files), now: () => NOW + 30 * DAY });
  assert.equal(await old.open(), false);
});
