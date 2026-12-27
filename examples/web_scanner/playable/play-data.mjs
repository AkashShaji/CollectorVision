// Tournament play data.  Used by the deploy step (to check and trim the
// download) and by the browser (to check what it loaded).
//
// The source, DarylNo/CardScanner, is a small third-party project, so the file
// is untrusted: its size, structure and every value are checked, and only the
// numbers the rule needs are kept.

import { isUuid } from "./card-facts.mjs?v=__BUILD_ID__";

export const PLAY_DATA_URL = "https://github.com/DarylNo/CardScanner/releases/download/play-data/play-data.json";
export const PLAY_FORMATS = Object.freeze(["standard", "pioneer", "modern", "legacy", "vintage", "pauper", "premodern"]);
export const MAX_PLAY_DATA_BYTES = 8 * 1024 * 1024;
// The file is rebuilt weekly.  Three missed updates and it no longer counts.
export const MAX_PLAY_DATA_AGE_DAYS = 21;
// Real files list 1,100 to 2,100 cards from 1,600 to 6,700 decks per format.
export const MIN_CARDS_PER_FORMAT = 500;
export const MIN_DECKS_PER_FORMAT = 200;
const MAX_CARDS_PER_FORMAT = 40000;
const DAY_MS = 24 * 60 * 60 * 1000;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function fail(message) {
  throw new Error(`Tournament data rejected: ${message}`);
}

/**
 * Check either the upstream file or our trimmed copy and return the trimmed
 * form: { version, kind, asOf, formats: { name: { decks, cards: { oracleId: bp } } } }.
 * A format that is absent is allowed here and reported by playDataProblem();
 * anything malformed rejects the whole file.
 */
export function parsePlayData(text) {
  if (typeof text !== "string" || text.length > MAX_PLAY_DATA_BYTES) fail("too large");
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    fail("not valid JSON");
  }
  if (!isObject(raw) || !isObject(raw.formats)) fail("unexpected structure");
  if (raw.version !== 1) fail("unknown version");
  const asOf = raw.asOf ?? raw.as_of;
  if (typeof asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !Number.isFinite(Date.parse(asOf))) fail("bad date");

  const formats = {};
  for (const name of PLAY_FORMATS) {
    if (!Object.hasOwn(raw.formats, name)) continue;
    const format = raw.formats[name];
    if (!isObject(format) || !isObject(format.cards)) fail(`bad ${name} section`);
    if (!Number.isInteger(format.decks) || format.decks < 0) fail(`bad ${name} deck count`);
    const entries = Object.entries(format.cards);
    if (entries.length > MAX_CARDS_PER_FORMAT) fail(`too many ${name} cards`);
    const cards = {};
    for (const [oracleId, value] of entries) {
      const bp = Array.isArray(value) ? value[0] : value;
      if (!isUuid(oracleId)) fail(`bad ${name} card id`);
      if (!Number.isInteger(bp) || bp < 0 || bp > 10000) fail(`bad ${name} share`);
      cards[oracleId] = bp;
    }
    formats[name] = { decks: format.decks, cards };
  }
  return { version: 1, kind: "playable-play-data", asOf, formats };
}

/** Why this data cannot support a purge, or null when it is complete and recent. */
export function playDataProblem(data, now) {
  if (!data) return "not loaded";
  const ageDays = (now - Date.parse(data.asOf)) / DAY_MS;
  if (!(ageDays <= MAX_PLAY_DATA_AGE_DAYS)) return `too old (${data.asOf})`;
  if (ageDays < -2) return `dated in the future (${data.asOf})`;
  for (const name of PLAY_FORMATS) {
    const format = data.formats[name];
    if (!format) return `missing ${name}`;
    if (format.decks < MIN_DECKS_PER_FORMAT) return `too few ${name} decks`;
    if (Object.keys(format.cards).length < MIN_CARDS_PER_FORMAT) return `too few ${name} cards`;
  }
  return null;
}

/** The card's highest share in any one format, or null. */
export function bestShare(data, oracleId) {
  let best = null;
  if (!data) return best;
  for (const name of PLAY_FORMATS) {
    const cards = data.formats[name]?.cards;
    const bp = cards && Object.hasOwn(cards, oracleId) ? cards[oracleId] : 0;
    if (bp > (best?.bp ?? 0)) best = { format: name, bp };
  }
  return best;
}
