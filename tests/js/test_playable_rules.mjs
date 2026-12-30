// Verdict rules (PLAN.md sections 2, 3 and 10).  Run with: node test_playable_rules.mjs
import assert from "node:assert/strict";

import {
  applyPrintingGuard,
  calibrationTable,
  evaluate,
  priceFor,
  resolveFinish,
  selectSound,
} from "../../examples/web_scanner/playable/rules.mjs";
import { DEFAULT_SETTINGS } from "../../examples/web_scanner/playable/settings.mjs";
import { NOW, facts, isoDaysAgo, noPlay, noPlayData, share, test, uuid } from "./playable_fixtures.mjs";

const usd = (value) => ({ usd: value, usdFoil: null, usdEtched: null });
const withSettings = (patch) => ({ ...structuredClone(DEFAULT_SETTINGS), ...patch });
const noRares = withSettings({
  keepRarities: { ...DEFAULT_SETTINGS.keepRarities, rare: false },
});

function run(card, { settings = DEFAULT_SETTINGS, ...ctx } = {}) {
  return evaluate(card, settings, { now: NOW, playShare: noPlay, ...ctx });
}

const CASES = [
  ["common $0.49 rank 9,999", facts({ prices: usd(0.49), edhrecRank: 9999 }), {}, "keep", "rank"],
  ["common $0.49 rank 10,000", facts({ prices: usd(0.49), edhrecRank: 10000 }), {}, "purge", "low-rank"],
  ["common $0.50 rank 30,000", facts({ prices: usd(0.5), edhrecRank: 30000 }), {}, "keep", "price"],
  ["rare $0.05 rank 30,000", facts({ rarity: "rare", prices: usd(0.05), edhrecRank: 30000 }), {}, "keep", "rarity"],
  ["same rare, rare switched off", facts({ rarity: "rare", prices: usd(0.05), edhrecRank: 30000 }), { settings: noRares }, "purge", "low-rank"],
  ["common, no rank, old", facts({ edhrecRank: null }), {}, "review", "unranked"],
  ["common, first printed 29 days ago", facts({ releasedAt: isoDaysAgo(29) }), {}, "review", "new-card"],
  ["common, first printed 31 days ago", facts({ releasedAt: isoDaysAgo(31) }), {}, "purge", "low-rank"],
  ["common reprint, set released 30 days ago", facts({ releasedAt: isoDaysAgo(30), isReprint: true }), {}, "purge", "low-rank"],
  ["common, no price, rank 25,000", facts({ prices: usd(null) }), {}, "review", "no-price"],
  ["common, no price, rank 500", facts({ prices: usd(null), edhrecRank: 500 }), {}, "keep", "rank"],
  ["basic land $0.10", facts({ typeLine: "Basic Land — Forest", edhrecRank: null }), {}, "purge", "basic"],
  ["basic land $4.00", facts({ typeLine: "Basic Land — Forest", edhrecRank: null, prices: usd(4) }), {}, "keep", "price"],
  ["lookup failed", null, {}, "review", "lookup-failed"],
  ["share exactly 100 basis points", facts(), { playShare: share(100) }, "keep", "tournament"],
  ["share 99 basis points", facts(), { playShare: share(99) }, "purge", "low-rank"],
  ["tournament data never loaded", facts(), { playShare: noPlayData }, "review", "no-tournament-data"],
  ["tournament data argument omitted", facts(), { playShare: undefined }, "review", "no-tournament-data"],
  ["tournament rule off", facts(), { playShare: noPlayData, settings: withSettings({ tournamentKeepPct: null }) }, "purge", "low-rank"],
  ["override keep on a would-be purge", facts(), { override: "keep" }, "keep", "override"],
  ["override purge on a valuable card", facts({ prices: usd(9) }), { override: "purge" }, "purge", "override"],
  ["lookup failed beats an override", null, { override: "purge" }, "review", "lookup-failed"],
  ["token", facts({ layout: "token", typeLine: "Token Creature — Bear" }), {}, "review", "not-a-card"],
  ["dungeon (normal layout)", facts({ typeLine: "Dungeon" }), {}, "review", "not-a-card"],
  ["valuable token", facts({ layout: "token", prices: usd(3) }), {}, "keep", "price"],
  ["legend, toggle off", facts({ typeLine: "Legendary Creature — Bear" }), {}, "purge", "low-rank"],
  ["legend, toggle on", facts({ typeLine: "Legendary Creature — Bear" }), { settings: withSettings({ reviewLegends: true }) }, "review", "legend"],
  ["basic set to keep", facts({ typeLine: "Basic Snow Land — Island", edhrecRank: null }), { settings: withSettings({ basicLands: "keep" }) }, "keep", "basic"],
  ["basic set to review", facts({ typeLine: "Basic Land — Island", edhrecRank: null }), { settings: withSettings({ basicLands: "review" }) }, "review", "basic"],
  ["basic with no price is not purged", facts({ typeLine: "Basic Land — Island", edhrecRank: null, prices: usd(null) }), {}, "review", "no-price"],
  ["price of zero is not a missing price", facts({ prices: usd(0) }), {}, "purge", "low-rank"],
  ["rank 1 with incomplete play data is kept", facts({ edhrecRank: 1 }), { playShare: noPlayData }, "keep", "rank"],
  ["share found in incomplete play data still keeps", facts(), { playShare: { ready: false, best: { format: "modern", bp: 500 } } }, "keep", "tournament"],
];

for (const [name, card, options, verdict, ruleId] of CASES) {
  test(name, () => {
    const result = run(card, options);
    assert.deepEqual([result.verdict, result.ruleId], [verdict, ruleId]);
    assert.ok(result.reason.length > 0);
    assert.equal(result.keepReasons.length > 0, verdict === "keep");
    if (verdict === "keep") assert.equal(result.keepReasons[0].ruleId, ruleId);
  });
}

test("foil mode uses the foil price and the $2 tier sound", () => {
  const settings = withSettings({ foilMode: true });
  const card = facts({ finishes: ["nonfoil", "foil"], prices: { usd: 0.2, usdFoil: 3, usdEtched: null } });
  const result = run(card, { settings });
  assert.deepEqual([result.verdict, result.ruleId, result.price, result.finish], ["keep", "price", 3, "foil"]);
  assert.equal(selectSound(card, result, settings), "pickup-mid");
});

test("finish is never swapped silently", () => {
  assert.equal(resolveFinish(facts({ finishes: ["foil"] }), false), "foil");
  assert.equal(resolveFinish(facts({ finishes: ["etched"] }), false), "etched");
  assert.equal(resolveFinish(facts({ finishes: ["nonfoil", "etched"] }), true), "etched");
  assert.equal(resolveFinish(facts({ finishes: ["nonfoil"] }), true), "foil");
  const card = facts({ prices: { usd: 0.1, usdFoil: null, usdEtched: null } });
  const result = run(card, { settings: withSettings({ foilMode: true }) });
  assert.deepEqual([result.verdict, result.ruleId, result.price], ["review", "no-price", null]);
});

test("all keep reasons are listed, main one first", () => {
  const result = run(facts({ rarity: "rare", prices: usd(3), edhrecRank: 4210 }));
  assert.equal(result.ruleId, "price");
  assert.deepEqual(result.keepReasons.map((r) => r.ruleId), ["price", "rarity", "rank"]);
  assert.deepEqual(result.keepReasons.map((r) => r.label), [
    "$3.00 (cutoff $0.50)", "Rare, always kept", "#4,210 (cutoff #10,000)",
  ]);
  assert.deepEqual(run(facts({ edhrecRank: 100 })).keepReasons.map((r) => r.ruleId), ["rank"]);
});

test("override lists itself first, then rules the card passes", () => {
  const result = run(facts({ edhrecRank: 10, prices: usd(1) }), { override: "keep" });
  assert.deepEqual(result.keepReasons.map((r) => r.ruleId), ["override", "price", "rank"]);
  assert.equal(result.reason, "Always keep");
});

test("reason text names values and format", () => {
  assert.equal(run(facts(), { playShare: share(3060, "standard") }).reason, "30.6% of Standard decks");
  assert.equal(
    run(facts({ prices: usd(0.12), edhrecRank: 24103 })).reason,
    "$0.12, EDHREC #24,103, no notable tournament play",
  );
  assert.equal(
    run(facts({ prices: usd(0.12), edhrecRank: 24103 }), { settings: withSettings({ tournamentKeepPct: null }) }).reason,
    "$0.12, EDHREC #24,103",
  );
});

test("broken thresholds never fall through to purge", () => {
  for (const patch of [
    { keepPrice: Number.NaN }, { keepPrice: undefined }, { keepPrice: "abc" },
    { purgeRank: Number.NaN }, { purgeRank: null }, { tournamentKeepPct: Number.NaN },
    { newCardDays: Number.NaN }, { keepRarities: undefined },
  ]) {
    const result = run(facts(), { settings: withSettings(patch) });
    assert.notEqual(result.verdict, "purge", JSON.stringify(patch));
  }
  assert.notEqual(run(facts(), { now: undefined }).verdict, "purge");
});

test("tier selection at, below and between boundaries", () => {
  const sound = (price) => {
    const card = facts({ prices: usd(price) });
    return selectSound(card, run(card), DEFAULT_SETTINGS);
  };
  assert.deepEqual(
    [0.1, 0.49, 0.5, 0.6, 1.99, 2, 3, 4.99, 5, 8, 19.99, 20, 25].map(sound),
    ["low-thud", "low-thud", "coin", "coin", "coin", "pickup-mid", "pickup-mid", "pickup-mid",
      "pickup-high", "pickup-high", "pickup-high", "jackpot", "jackpot"],
  );
});

test("review and purge keep their own sound whatever the price", () => {
  const card = facts({ prices: usd(30) });
  for (const [override, expected] of [["review", "double-beep"], ["purge", "low-thud"]]) {
    assert.equal(selectSound(card, run(card, { override }), DEFAULT_SETTINGS), expected);
  }
  const cheap = facts({ edhrecRank: 5 });
  assert.equal(selectSound(cheap, run(cheap), DEFAULT_SETTINGS), "soft-up");
});

test("Mana Pool price sources", () => {
  const card = { ...facts({ prices: usd(0.4) }), manaPool: usd(0.6) };
  const price = (source, c = card) => priceFor(c, "nonfoil", source);
  assert.deepEqual(price("scryfall"), { price: 0.4, source: "scryfall" });
  assert.deepEqual(price("manapool"), { price: 0.6, source: "manapool" });
  assert.deepEqual(price("lower"), { price: 0.4, source: "scryfall" });
  assert.deepEqual(price("higher"), { price: 0.6, source: "manapool" });
  assert.deepEqual(price("manapool", facts({ prices: usd(0.4) })), { price: 0.4, source: "scryfall" });
  assert.deepEqual(price("lower", { ...facts({ prices: usd(null) }), manaPool: usd(1) }), { price: 1, source: "manapool" });
});

test("wrong-printing guard", () => {
  const card = facts();
  const purge = run(card);
  const other = (patch) => facts({ cardId: uuid(9), set: "oth", collectorNumber: "77", ...patch });
  const guard = (printings, settings = DEFAULT_SETTINGS) => applyPrintingGuard(purge, card, settings, { printings });

  assert.equal(guard([card, other()]).verdict, "purge");
  const pricey = guard([other({ prices: usd(2) })]);
  assert.deepEqual([pricey.verdict, pricey.ruleId], ["review", "wrong-printing"]);
  assert.match(pricey.reason, /more valuable printing/);
  assert.equal(guard([other({ rarity: "mythic" })]).ruleId, "wrong-printing");
  // Different art, digital-only, or the scanned printing itself do not count.
  assert.equal(guard([other({ prices: usd(2), illustrationId: uuid(5) })]).verdict, "purge");
  assert.equal(guard([other({ prices: usd(2), digital: true })]).verdict, "purge");
  // Not checked yet, or the check failed: never a purge.
  assert.deepEqual([guard(undefined).verdict, guard(undefined).ruleId], ["review", "printings-unchecked"]);
  assert.equal(guard(null).ruleId, "printings-unchecked");
  assert.equal(guard(undefined, withSettings({ checkPrintings: false })).verdict, "purge");
  // Only automatic low-rank purges are guarded.
  const chosen = run(card, { override: "purge" });
  assert.equal(applyPrintingGuard(chosen, card, DEFAULT_SETTINGS, {}).verdict, "purge");
});

test("calibration table compares labels with each cutoff", () => {
  const labels = [
    { label: "keep", card: facts({ edhrecRank: 12000 }) },
    { label: "purge", card: facts({ edhrecRank: 18000 }) },
    { label: "purge", card: facts({ edhrecRank: 30000 }) },
  ];
  const table = calibrationTable(labels, DEFAULT_SETTINGS, [10000, 15000, 20000], { now: NOW, playShareFor: () => noPlay });
  assert.deepEqual(table.map((r) => [r.cutoff, r.agree, r.wrongPurge, r.wrongKeep, r.review]), [
    [10000, 2, 1, 0, 0],
    [15000, 3, 0, 0, 0],
    [20000, 2, 0, 1, 0],
  ]);
});
