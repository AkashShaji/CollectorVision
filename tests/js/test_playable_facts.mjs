import assert from "node:assert/strict";

import { cardLinks, cleanCardId, toCardFacts } from "../../examples/web_scanner/playable/card-facts.mjs";
import { NOW, facts, scryfallCard, test, uuid } from "./playable_fixtures.mjs";

test("Scryfall card maps to CardFacts", () => {
  assert.deepEqual(toCardFacts(scryfallCard(), NOW), facts());
});

test("missing, zero and junk prices stay distinct", () => {
  const price = (usd) => toCardFacts(scryfallCard({ prices: { usd } }), NOW).prices.usd;
  assert.equal(price(null), null);
  assert.equal(price(undefined), null);
  assert.equal(price(""), null);
  assert.equal(price("abc"), null);
  assert.equal(price("-1"), null);
  assert.equal(price("0.00"), 0);
  assert.equal(price("12.34"), 12.34);
  assert.equal(toCardFacts(scryfallCard({ prices: null }), NOW).prices.usd, null);
});

test("rank must be a positive integer", () => {
  const rank = (edhrec_rank) => toCardFacts(scryfallCard({ edhrec_rank }), NOW).edhrecRank;
  assert.deepEqual([undefined, null, 0, -3, "12", 1.5, 12].map(rank), [null, null, null, null, null, null, 12]);
});

test("reversible cards read oracle data from the first face", () => {
  const result = toCardFacts(scryfallCard({
    layout: "reversible_card", oracle_id: undefined, type_line: undefined, illustration_id: undefined,
    card_faces: [{ oracle_id: uuid(1), type_line: "Legendary Creature — Merfolk Wizard", illustration_id: uuid(2) }],
  }), NOW);
  assert.deepEqual([result.oracleId, result.typeLine, result.illustrationId],
    [uuid(1), "Legendary Creature — Merfolk Wizard", uuid(2)]);
});

test("a card missing something the rules need is an error, not a guess", () => {
  for (const patch of [
    { id: "x" }, { oracle_id: null }, { name: "" }, { rarity: "epic" }, { rarity: undefined },
    { type_line: undefined }, { layout: undefined }, { released_at: "soon" }, { reprint: undefined },
    { finishes: [] }, { finishes: ["glossy"] },
  ]) {
    assert.throws(() => toCardFacts(scryfallCard(patch), NOW), /Scryfall/, JSON.stringify(patch));
  }
  assert.throws(() => toCardFacts({ object: "error" }, NOW));
  assert.throws(() => toCardFacts(null, NOW));
});

test("catalog ids are cleaned and checked before use in a URL", () => {
  assert.equal(cleanCardId(uuid(1)), uuid(1));
  assert.equal(cleanCardId(`${uuid(1)}_back`), uuid(1));
  assert.equal(cleanCardId("../sets"), null);
  assert.equal(cleanCardId(null), null);
});

test("card links are escaped and stay on Scryfall and EDHREC", () => {
  const links = (overrides) => Object.fromEntries(cardLinks(facts(overrides)));
  assert.deepEqual(links({ name: "Fire // Ice", set: "dmr", collectorNumber: "215★" }), {
    Scryfall: "https://scryfall.com/card/dmr/215%E2%98%85",
    EDHREC: "https://edhrec.com/route/?cc=Fire%20%2F%2F%20Ice",
  });
  const odd = links({ name: "A&b=c#d", set: "../x", collectorNumber: "?y" });
  assert.equal(odd.EDHREC, "https://edhrec.com/route/?cc=A%26b%3Dc%23d");
  assert.equal(odd.Scryfall, "https://scryfall.com/card/..%2Fx/%3Fy");
});
