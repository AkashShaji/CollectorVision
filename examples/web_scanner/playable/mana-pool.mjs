// Mana Pool prices, read from small local files split by card id prefix.
//
// The files are made on your own computer by scripts/playable/build-manapool.mjs
// and are never deployed: Mana Pool's terms do not allow redistributing its
// content without written consent.  Without them every price is Scryfall's.

import { isUuid } from "./card-facts.mjs?v=__BUILD_ID__";

export const MAX_MANA_POOL_AGE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const dollars = (cents) => (Number.isInteger(cents) && cents >= 0 ? cents / 100 : null);
const lower = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b));

/** Mana Pool's price list -> { asOf, shards: { "00": { cardId: [nonfoil, foil, etched] } } } in cents. */
export function shardManaPool(raw) {
  if (!Array.isArray(raw?.data) || !Number.isFinite(Date.parse(raw?.meta?.as_of))) {
    throw new Error("Mana Pool price list has an unexpected structure");
  }
  const cents = (item, suffix) => {
    const value = item[`price_cents_lp_plus${suffix}`] ?? item[`price_cents${suffix}`];
    return Number.isInteger(value) && value > 0 ? value : null;
  };
  const shards = {};
  for (const item of raw.data) {
    const prices = [cents(item, ""), cents(item, "_foil"), cents(item, "_etched")];
    if (prices.every((price) => price === null)) continue;
    for (const id of new Set([item.scryfall_id, ...(item.scryfall_ids ?? [])])) {
      if (!isUuid(id)) continue;
      const shard = (shards[id.slice(0, 2)] ??= {});
      shard[id] = shard[id] ? shard[id].map((price, i) => lower(price, prices[i])) : prices;
    }
  }
  return { asOf: new Date(raw.meta.as_of).toISOString(), shards };
}

export class ManaPoolPrices {
  constructor({ fetchImpl, baseUrl = "./data/manapool", now = Date.now }) {
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
    this.now = now;
    this.shards = new Map();
    this.asOf = null;
    this.problem = "not loaded";
  }

  /** Returns true when recent prices are available. */
  async open() {
    try {
      const index = await this.#json("index.json");
      const age = this.now() - Date.parse(index.asOf);
      if (!Number.isFinite(age)) throw new Error("bad date");
      this.asOf = index.asOf;
      this.problem = age > MAX_MANA_POOL_AGE_DAYS * DAY_MS ? `older than ${MAX_MANA_POOL_AGE_DAYS} days` : null;
    } catch {
      this.problem = "no local price files";
    }
    return this.problem === null;
  }

  /** Load what is needed for these cards.  Returns true when anything new arrived. */
  async ensure(cardIds) {
    if (this.problem) return false;
    const wanted = [...new Set(cardIds.map((id) => id.slice(0, 2)))]
      .filter((prefix) => /^[0-9a-f]{2}$/.test(prefix) && !this.shards.has(prefix));
    await Promise.all(wanted.map(async (prefix) => {
      try {
        this.shards.set(prefix, await this.#json(`${prefix}.json`));
      } catch {
        this.problem = "a price file could not be loaded";
      }
    }));
    return wanted.length > 0;
  }

  get(cardId) {
    const shard = this.problem ? null : this.shards.get(cardId.slice(0, 2));
    if (!shard || !Object.hasOwn(shard, cardId) || !Array.isArray(shard[cardId])) return undefined;
    const [usd, usdFoil, usdEtched] = shard[cardId];
    return { usd: dollars(usd), usdFoil: dollars(usdFoil), usdEtched: dollars(usdEtched) };
  }

  async #json(name) {
    const response = await this.fetchImpl(`${this.baseUrl}/${name}`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
}
