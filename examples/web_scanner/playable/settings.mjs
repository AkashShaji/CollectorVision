// Settings for the playable-card rules: defaults, validation, load and save.
//
// Validation is strict on purpose.  Every purge decision is a comparison
// against one of these numbers, and a comparison with NaN or undefined is
// always false, so a bad value must be rejected here rather than reach
// evaluate().

export const SETTINGS_KEY = "playable_settings";
export const SETTINGS_VERSION = 1;

export const RARITIES = Object.freeze(["common", "uncommon", "rare", "mythic", "special", "bonus"]);
export const VERDICTS = Object.freeze(["keep", "review", "purge"]);
export const PRICE_SOURCES = Object.freeze(["scryfall", "manapool", "lower", "higher"]);
export const SOUND_IDS = Object.freeze([
  "coin", "pickup-mid", "pickup-high", "jackpot", "soft-up", "double-beep", "low-thud", "chime", "none",
]);
const MAX_TIERS = 12;

export const DEFAULT_SETTINGS = deepFreeze({
  version: SETTINGS_VERSION,
  keepPrice: 0.50,          // USD
  purgeRank: 15000,         // this rank and worse is purged
  keepRarities: { common: false, uncommon: false, rare: true, mythic: true, special: false, bonus: false },
  basicLands: "purge",      // keep | review | purge
  newCardDays: 180,
  reviewLegends: false,
  tournamentKeepPct: 1,     // percent of decks; null turns the rule off
  checkPrintings: true,     // look for a more valuable printing before a purge
  priceSource: "scryfall",  // scryfall | manapool | lower | higher
  foilMode: false,          // sticky: every scan is treated as foil
  sound: {
    enabled: true,
    volume: 0.8,
    confirmBeep: false,     // upstream scan.wav; off so it does not mask the result
    priceTiers: [           // highest matching tier plays
      { min: 0.50, sound: "coin" },
      { min: 2, sound: "pickup-mid" },
      { min: 5, sound: "pickup-high" },
      { min: 20, sound: "jackpot" },
    ],
    verdicts: { keep: "soft-up", review: "double-beep", purge: "low-thud" },
  },
});

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isBoolean = (v) => typeof v === "boolean";
const numberIn = (min, max) => (v) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const integerIn = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;
const oneOf = (list) => (v) => list.includes(v);

const TOP_LEVEL = {
  version: [(v) => v === SETTINGS_VERSION, `must be ${SETTINGS_VERSION}`],
  keepPrice: [numberIn(0, 100000), "must be a dollar amount of 0 or more"],
  purgeRank: [integerIn(1, 10000000), "must be a whole number of 1 or more"],
  basicLands: [oneOf(VERDICTS), "must be keep, review or purge"],
  newCardDays: [integerIn(0, 3650), "must be a whole number of days from 0 to 3650"],
  reviewLegends: [isBoolean, "must be true or false"],
  tournamentKeepPct: [(v) => v === null || (numberIn(0.01, 100)(v)), "must be 0.01 to 100, or null for off"],
  checkPrintings: [isBoolean, "must be true or false"],
  priceSource: [oneOf(PRICE_SOURCES), "is not a known price source"],
  foilMode: [isBoolean, "must be true or false"],
};

function checkKeys(value, allowed, path, errors) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${path}${key} is not a known setting`);
  }
}

/**
 * Check a settings object.  Missing keys take the default; wrong types, values
 * out of range and unknown keys are errors.
 * Returns { settings, errors }; settings is null when there are any errors.
 */
export function validateSettings(input) {
  const errors = [];
  if (!isPlainObject(input)) return { settings: null, errors: ["settings must be an object"] };
  const out = structuredClone(DEFAULT_SETTINGS);
  checkKeys(input, Object.keys(DEFAULT_SETTINGS), "", errors);
  if (!Object.hasOwn(input, "version")) errors.push("version is missing");

  for (const [key, [check, message]] of Object.entries(TOP_LEVEL)) {
    if (!Object.hasOwn(input, key)) continue;
    if (check(input[key])) out[key] = input[key];
    else errors.push(`${key} ${message}`);
  }

  if (Object.hasOwn(input, "keepRarities")) {
    const value = input.keepRarities;
    if (!isPlainObject(value)) {
      errors.push("keepRarities must be an object");
    } else {
      checkKeys(value, RARITIES, "keepRarities.", errors);
      for (const rarity of RARITIES) {
        if (!isBoolean(value[rarity])) errors.push(`keepRarities.${rarity} must be true or false`);
        else out.keepRarities[rarity] = value[rarity];
      }
    }
  }

  if (Object.hasOwn(input, "sound")) validateSound(input.sound, out.sound, errors);
  return { settings: errors.length ? null : out, errors };
}

function validateSound(value, out, errors) {
  if (!isPlainObject(value)) {
    errors.push("sound must be an object");
    return;
  }
  checkKeys(value, Object.keys(DEFAULT_SETTINGS.sound), "sound.", errors);
  for (const key of ["enabled", "confirmBeep"]) {
    if (!Object.hasOwn(value, key)) continue;
    if (isBoolean(value[key])) out[key] = value[key];
    else errors.push(`sound.${key} must be true or false`);
  }
  if (Object.hasOwn(value, "volume")) {
    if (numberIn(0, 1)(value.volume)) out.volume = value.volume;
    else errors.push("sound.volume must be from 0 to 1");
  }
  if (Object.hasOwn(value, "verdicts")) {
    if (!isPlainObject(value.verdicts)) {
      errors.push("sound.verdicts must be an object");
    } else {
      checkKeys(value.verdicts, VERDICTS, "sound.verdicts.", errors);
      for (const verdict of VERDICTS) {
        if (!SOUND_IDS.includes(value.verdicts[verdict])) errors.push(`sound.verdicts.${verdict} is not a known sound`);
        else out.verdicts[verdict] = value.verdicts[verdict];
      }
    }
  }
  if (Object.hasOwn(value, "priceTiers")) {
    const tiers = value.priceTiers;
    if (!Array.isArray(tiers) || tiers.length > MAX_TIERS) {
      errors.push(`sound.priceTiers must be a list of at most ${MAX_TIERS}`);
      return;
    }
    const seen = new Set();
    for (const tier of tiers) {
      if (!isPlainObject(tier) || !numberIn(0, 100000)(tier.min) || !SOUND_IDS.includes(tier.sound)
        || Object.keys(tier).length !== 2) {
        errors.push("each price tier needs a price of 0 or more and a known sound");
      } else if (seen.has(tier.min)) {
        errors.push(`two price tiers start at $${tier.min}`);
      } else {
        seen.add(tier.min);
      }
    }
    if (!errors.length) {
      out.priceTiers = tiers.map(({ min, sound }) => ({ min, sound })).sort((a, b) => a.min - b.min);
    }
  }
}

export function parseSettingsJson(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { settings: null, errors: ["the file is not valid JSON"] };
  }
  return validateSettings(value);
}

/** Saved settings, or the defaults when they are absent, corrupt or outdated. */
export function loadSettings(storage = globalThis.localStorage) {
  try {
    const raw = storage.getItem(SETTINGS_KEY);
    if (raw) {
      const { settings } = parseSettingsJson(raw);
      if (settings) return settings;
      console.warn("Saved playable-card settings were not valid; using defaults.");
    }
  } catch {
    // Storage blocked: use defaults.
  }
  return structuredClone(DEFAULT_SETTINGS);
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}
