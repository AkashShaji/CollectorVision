// Shared builders for the playable-scanner tests. No network, no DOM.
export const DAY = 24 * 60 * 60 * 1000;
export const NOW = Date.parse("2026-12-27T12:00:00Z");

const CARD_ID = "11111111-1111-4111-8111-111111111111";
const ORACLE_ID = "22222222-2222-4222-8222-222222222222";

export function uuid(n) {
  return `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
}

export function isoDaysAgo(days) {
  return new Date(NOW - days * DAY).toISOString().slice(0, 10);
}

/** CardFacts for an old, unremarkable common. */
export function facts(overrides = {}) {
  return {
    cardId: CARD_ID,
    oracleId: ORACLE_ID,
    illustrationId: "33333333-3333-4333-8333-333333333333",
    name: "Test Card",
    set: "tst",
    setName: "Test Set",
    collectorNumber: "1",
    rarity: "common",
    typeLine: "Creature — Bear",
    layout: "normal",
    finishes: ["nonfoil"],
    edhrecRank: 25000,
    prices: { usd: 0.1, usdFoil: null, usdEtched: null },
    releasedAt: "2010-01-01",
    isReprint: false,
    digital: false,
    fetchedAt: NOW,
    ...overrides,
  };
}

/** A Scryfall API card object with only the fields the app reads. */
export function scryfallCard(overrides = {}) {
  return {
    object: "card",
    id: CARD_ID,
    oracle_id: ORACLE_ID,
    illustration_id: "33333333-3333-4333-8333-333333333333",
    name: "Test Card",
    set: "tst",
    set_name: "Test Set",
    collector_number: "1",
    rarity: "common",
    type_line: "Creature — Bear",
    layout: "normal",
    finishes: ["nonfoil"],
    edhrec_rank: 25000,
    prices: { usd: "0.10", usd_foil: null, usd_etched: null },
    released_at: "2010-01-01",
    reprint: false,
    digital: false,
    ...overrides,
  };
}

export const noPlay = { ready: true, best: null };
export const share = (bp, format = "vintage") => ({ ready: true, best: { format, bp } });
export const noPlayData = { ready: false, best: null };

export function test(name, fn) {
  const done = () => console.log(`ok   ${name}`);
  const fail = (error) => {
    console.error(`FAIL ${name}`);
    console.error(error);
    process.exitCode = 1;
  };
  try {
    const result = fn();
    return result?.then ? result.then(done, fail) : done();
  } catch (error) {
    return fail(error);
  }
}
