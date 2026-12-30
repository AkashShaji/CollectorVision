// Scryfall card response -> CardFacts, the only card shape the rules read.
//
// Anything a rule depends on must be present and well formed, otherwise this
// throws and the card is treated as a failed lookup (review).  Price, rank and
// illustration may legitimately be missing and become null.

import { RARITIES } from "./settings.mjs?v=__BUILD_ID__";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FINISHES = ["nonfoil", "foil", "etched"];

export const isUuid = (value) => typeof value === "string" && UUID.test(value);

/** Catalog id -> Scryfall id, or null.  The v1 catalog marks back faces with "_back". */
export function cleanCardId(value) {
  const id = String(value ?? "").replace(/_back$/, "");
  return isUuid(id) ? id : null;
}

function parsePrice(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

/** Web pages about a card.  EDHREC's own router turns a name into the right page, also for two-sided cards. */
export function cardLinks(card) {
  return [
    ["Scryfall", `https://scryfall.com/card/${encodeURIComponent(card.set)}/${encodeURIComponent(card.collectorNumber)}`],
    ["EDHREC", `https://edhrec.com/route/?cc=${encodeURIComponent(card.name)}`],
  ];
}

export function toCardFacts(card, fetchedAt) {
  const need = (ok, field) => {
    if (!ok) throw new Error(`Scryfall card data has no usable ${field}`);
  };
  need(card && card.object === "card" && isUuid(card.id), "id");
  const face = card.card_faces?.[0] ?? {};
  const oracleId = card.oracle_id ?? face.oracle_id;
  const typeLine = card.type_line ?? face.type_line;
  const illustrationId = card.illustration_id ?? face.illustration_id;
  need(isUuid(oracleId), "oracle_id");
  need(typeof card.name === "string" && card.name !== "", "name");
  need(typeof typeLine === "string" && typeLine !== "", "type_line");
  need(typeof card.layout === "string" && card.layout !== "", "layout");
  need(RARITIES.includes(card.rarity), "rarity");
  need(typeof card.reprint === "boolean", "reprint");
  need(/^\d{4}-\d{2}-\d{2}$/.test(card.released_at) && Number.isFinite(Date.parse(card.released_at)), "released_at");
  need(Array.isArray(card.finishes) && card.finishes.length > 0
    && card.finishes.every((finish) => FINISHES.includes(finish)), "finishes");

  return {
    cardId: card.id,
    oracleId,
    illustrationId: isUuid(illustrationId) ? illustrationId : null,
    name: card.name,
    set: String(card.set ?? ""),
    setName: String(card.set_name ?? ""),
    collectorNumber: String(card.collector_number ?? ""),
    rarity: card.rarity,
    typeLine,
    layout: card.layout,
    finishes: [...card.finishes],
    edhrecRank: Number.isInteger(card.edhrec_rank) && card.edhrec_rank > 0 ? card.edhrec_rank : null,
    prices: {
      usd: parsePrice(card.prices?.usd),
      usdFoil: parsePrice(card.prices?.usd_foil),
      usdEtched: parsePrice(card.prices?.usd_etched),
    },
    releasedAt: card.released_at,
    isReprint: card.reprint,
    digital: card.digital === true,
    fetchedAt,
  };
}
