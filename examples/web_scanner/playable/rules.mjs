// The keep / review / purge rules.  Pure: no DOM, storage, network or clock.
//
// The one rule that matters most: missing or failed data must never produce a
// purge.  A purge is only returned at the very end, and only when every number
// it rests on was actually compared.

const DAY_MS = 24 * 60 * 60 * 1000;
const PRICE_FIELD = { nonfoil: "usd", foil: "usdFoil", etched: "usdEtched" };
const NON_CARD_LAYOUTS = new Set([
  "token", "double_faced_token", "emblem", "art_series", "planar", "scheme", "vanguard",
]);
const NON_CARD_TYPE = /^(Token|Emblem|Card|Dungeon|Plane|Phenomenon|Ongoing Scheme|Scheme|Vanguard|Stickers)\b/;

export const REASON_TAGS = Object.freeze({
  price: "PRICE",
  rarity: "RARITY",
  rank: "EDHREC",
  tournament: "TOURNEY",
  override: "YOUR PICK",
  basic: "BASIC",
});

export const FORMAT_NAMES = Object.freeze({
  standard: "Standard",
  pioneer: "Pioneer",
  modern: "Modern",
  legacy: "Legacy",
  vintage: "Vintage",
  pauper: "Pauper",
  premodern: "Premodern",
});

export const formatUsd = (value) => `$${value.toFixed(2)}`;
export const formatRank = (rank) => `#${rank.toLocaleString("en-US")}`;
export const formatShare = (bp) => `${(bp / 100).toFixed(bp % 10 === 0 ? 1 : 2)}%`;
const capitalize = (text) => text[0].toUpperCase() + text.slice(1);

/**
 * Which finish a scan is priced as.  The camera cannot see foil, so this comes
 * from foil mode, except that a printing with no nonfoil version must be foil.
 * In foil mode a printing with no foil version still resolves to "foil", which
 * has no price, so it goes to review instead of borrowing the nonfoil price.
 */
export function resolveFinish(card, foil) {
  const has = (finish) => card.finishes.includes(finish);
  if (!foil && has("nonfoil")) return "nonfoil";
  if (!has("foil") && has("etched")) return "etched";
  return "foil";
}

/** { price: number|null, source } for one finish.  card.manaPool is optional. */
export function priceFor(card, finish, priceSource = "scryfall") {
  const field = PRICE_FIELD[finish];
  const scryfall = { price: card.prices[field] ?? null, source: "scryfall" };
  const manapool = { price: card.manaPool?.[field] ?? null, source: "manapool" };
  if (priceSource === "scryfall" || manapool.price === null) return scryfall;
  if (priceSource === "manapool" || scryfall.price === null) return manapool;
  const manaPoolWins = priceSource === "lower"
    ? manapool.price < scryfall.price
    : manapool.price > scryfall.price;
  return manaPoolWins ? manapool : scryfall;
}

export function isBasicLand(card) {
  return /\bBasic\b/.test(card.typeLine) && /\bLand\b/.test(card.typeLine);
}

/**
 * @param card      CardFacts, or null when the lookup failed
 * @param settings  validated settings
 * @param ctx       { now, override, playShare, finish }
 *   now        milliseconds
 *   override   "keep" | "review" | "purge" | null for this oracle_id
 *   playShare  { ready, best: { format, bp } | null }.  ready is false unless
 *              complete, recent tournament data is loaded.
 *   finish     price this finish instead of the one foil mode implies
 */
export function evaluate(card, settings, { now, override = null, playShare, finish } = {}) {
  if (!card) {
    return {
      verdict: "review", ruleId: "lookup-failed", reason: "Card data could not be loaded",
      keepReasons: [], price: null, priceSource: null, finish: finish ?? null, share: null,
    };
  }

  const usedFinish = finish ?? resolveFinish(card, settings.foilMode);
  const { price, source } = priceFor(card, usedFinish, settings.priceSource);
  const rank = card.edhrecRank;
  const share = playShare?.best ?? null;
  const tournamentOn = settings.tournamentKeepPct !== null;
  const tournamentBp = tournamentOn ? Math.round(settings.tournamentKeepPct * 100) : null;
  const priceText = price === null
    ? "No price"
    : `${formatUsd(price)}${source === "manapool" ? " Mana Pool" : ""}`;

  const passed = [];
  if (price !== null && price >= settings.keepPrice) {
    passed.push({ ruleId: "price", label: `${priceText} (cutoff ${formatUsd(settings.keepPrice)})` });
  }
  if (settings.keepRarities?.[card.rarity] === true) {
    passed.push({ ruleId: "rarity", label: `${capitalize(card.rarity)}, always kept` });
  }
  if (rank !== null && rank < settings.purgeRank) {
    passed.push({ ruleId: "rank", label: `${formatRank(rank)} (cutoff ${formatRank(settings.purgeRank)})` });
  }
  if (tournamentOn && share && share.bp >= tournamentBp) {
    passed.push({ ruleId: "tournament", label: `${formatShare(share.bp)} of ${FORMAT_NAMES[share.format]} decks` });
  }

  const base = { price, priceSource: price === null ? null : source, finish: usedFinish, share };
  const keep = (main) => ({
    ...base, verdict: "keep", ruleId: main.ruleId, reason: main.label,
    keepReasons: [main, ...passed.filter((entry) => entry.ruleId !== main.ruleId)],
  });
  const other = (verdict, ruleId, reason) => ({ ...base, verdict, ruleId, reason, keepReasons: [] });
  const has = (ruleId) => passed.find((entry) => entry.ruleId === ruleId);

  if (override === "keep") return keep({ ruleId: "override", label: "Always keep" });
  if (override) return other(override, "override", `Always ${override}`);

  if (has("price")) return keep(has("price"));

  if (NON_CARD_LAYOUTS.has(card.layout) || NON_CARD_TYPE.test(card.typeLine)) {
    return other("review", "not-a-card", "Token, emblem or other extra");
  }
  if (has("rarity")) return keep(has("rarity"));

  if (isBasicLand(card)) {
    const label = `Basic lands set to ${settings.basicLands}`;
    if (settings.basicLands === "keep") return keep({ ruleId: "basic", label });
    if (settings.basicLands === "review") return other("review", "basic", label);
    // Safety rule: a basic with no price could be a valuable one.
    if (price === null) return other("review", "no-price", `No price for ${usedFinish}`);
    if (Number.isFinite(settings.keepPrice) && price < settings.keepPrice) return other("purge", "basic", label);
    return other("review", "unverified", "The rules could not be checked");
  }

  if (has("rank")) return keep(has("rank"));
  if (has("tournament")) return keep(has("tournament"));

  const ageMs = now - Date.parse(card.releasedAt);
  if (!card.isReprint && ageMs < settings.newCardDays * DAY_MS) {
    return other("review", "new-card", `New card, released ${card.releasedAt}`);
  }
  if (rank === null) return other("review", "unranked", "No EDHREC rank");
  if (price === null) return other("review", "no-price", `No price for ${usedFinish}`);
  if (settings.reviewLegends && /\bLegendary\b/.test(card.typeLine)) {
    return other("review", "legend", "Legendary, set to review");
  }
  if (tournamentOn && playShare?.ready !== true) {
    return other("review", "no-tournament-data", "Tournament data is not available");
  }

  // Number.isFinite first: null would compare as 0 and prove anything.
  const thresholds = [settings.keepPrice, settings.purgeRank, settings.newCardDays, ...(tournamentOn ? [tournamentBp] : [])];
  const proven = thresholds.every(Number.isFinite)
    && price < settings.keepPrice
    && settings.keepRarities?.[card.rarity] === false
    && rank >= settings.purgeRank
    && (card.isReprint || ageMs >= settings.newCardDays * DAY_MS)
    && (!tournamentOn || !share || share.bp < tournamentBp);
  if (!proven) return other("review", "unverified", "The rules could not be checked");

  const parts = [priceText, `EDHREC ${formatRank(rank)}`];
  if (tournamentOn) parts.push("no notable tournament play");
  return other("purge", "low-rank", parts.join(", "));
}

/**
 * Turn a low-rank purge into a review when the scanner may have picked the
 * wrong printing: another printing with the same art would be kept on price or
 * rarity.  printings is a list of CardFacts, or null/undefined when they have
 * not been loaded, which is also a review.
 */
export function applyPrintingGuard(result, card, settings, { printings } = {}) {
  if (result.verdict !== "purge" || result.ruleId !== "low-rank" || !settings.checkPrintings) return result;
  const review = (ruleId, reason) => ({ ...result, verdict: "review", ruleId, reason });
  if (!Array.isArray(printings)) {
    return review("printings-unchecked", "Other printings have not been checked");
  }
  for (const other of printings) {
    if (other.cardId === card.cardId || other.digital) continue;
    if (card.illustrationId && other.illustrationId && other.illustrationId !== card.illustrationId) continue;
    const { price } = priceFor(other, resolveFinish(other, result.finish !== "nonfoil"), settings.priceSource);
    const valuable = price !== null && price >= settings.keepPrice;
    if (valuable || settings.keepRarities[other.rarity]) {
      const detail = valuable ? formatUsd(price) : other.rarity;
      return review(
        "wrong-printing",
        `Could be a more valuable printing: ${other.set.toUpperCase()} #${other.collectorNumber}, ${detail}`,
      );
    }
  }
  return result;
}

/**
 * Result sound.  Price tiers only apply to cards you keep: a review always
 * needs attention, and a card that belongs in the purge pile must never sound
 * like a keeper (possible when a tier starts below the keep price, or with an
 * "always purge" override).
 */
export function selectSound(card, result, settings) {
  if (result.verdict === "keep" && result.price !== null) {
    const tier = settings.sound.priceTiers.filter(({ min }) => result.price >= min)
      .reduce((best, entry) => (!best || entry.min > best.min ? entry : best), null);
    if (tier) return tier.sound;
  }
  return settings.sound.verdicts[result.verdict];
}

/**
 * How well each rank cutoff matches hand-made keep/purge labels.
 * labels: [{ label: "keep"|"purge", card: CardFacts, finish? }]
 */
export function calibrationTable(labels, settings, cutoffs, { now, playShareFor }) {
  return cutoffs.map((cutoff) => {
    const row = { cutoff, total: labels.length, agree: 0, wrongPurge: 0, wrongKeep: 0, review: 0 };
    for (const { label, card, finish } of labels) {
      const { verdict } = evaluate(card, { ...settings, purgeRank: cutoff }, {
        now, finish, playShare: playShareFor(card.oracleId),
      });
      if (verdict === "review") row.review += 1;
      else if (verdict === label) row.agree += 1;
      else if (verdict === "purge") row.wrongPurge += 1;
      else row.wrongKeep += 1;
    }
    return row;
  });
}
