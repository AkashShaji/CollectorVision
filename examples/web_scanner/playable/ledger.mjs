// The list of scanned cards and everything needed to judge them.  No DOM, no
// network: the app feeds it scans, card facts and play data, and it answers
// with verdicts.  Every change is passed to `persist`.
//
// Facts are stored, verdicts are not.  A record remembers the verdict the user
// heard, so a later change can be flagged: the physical card may already be in
// the wrong pile.

import { applyPrintingGuard, evaluate, resolveFinish } from "./rules.mjs?v=__BUILD_ID__";
import { bestShare, playDataProblem } from "./play-data.mjs?v=__BUILD_ID__";

export const FACTS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const HISTORY_LIMIT = 100;
const PENDING = Object.freeze({
  verdict: "pending", ruleId: "pending", reason: "Looking up…", keepReasons: [],
  price: null, priceSource: null, finish: null, share: null,
});
export const scanKey = (cardId, finish) => `${cardId}:${finish}`;

export class Ledger {
  constructor({ settings, saved = {}, persist = () => {}, now = Date.now } = {}) {
    this.settings = settings;
    this.persist = persist;
    this.now = now;
    this.scans = new Map((saved.scans ?? []).map((record) => [record.key, record]));
    this.cards = new Map((saved.cards ?? []).map((card) => [card.cardId, card]));
    this.printings = new Map((saved.printings ?? []).map((entry) => [entry.oracleId, entry]));
    this.overrides = new Map((saved.overrides ?? []).map((entry) => [entry.oracleId, entry.verdict]));
    this.labels = new Map((saved.labels ?? []).map((entry) => [entry.oracleId, entry]));
    this.playData = null;
    this.playProblem = "not loaded";
    this.manaPoolFor = () => undefined;
    this.failed = new Set();
    this.history = [];
    this.cache = new Map();
  }

  // ---- judging -----------------------------------------------------------

  setSettings(settings) {
    this.settings = settings;
    this.cache.clear();
  }

  setPlayData(data) {
    this.playData = data;
    this.playProblem = playDataProblem(data, this.now());
    this.cache.clear();
  }

  playShareFor(oracleId) {
    return { ready: this.playProblem === null, best: bestShare(this.playData, oracleId) };
  }

  /** Judge one card and finish.  settings defaults to the live ones. */
  judge(cardId, finish, settings = this.settings) {
    const facts = this.cards.get(cardId);
    if (!facts) return this.failed.has(cardId) ? evaluate(null, settings, { finish }) : PENDING;
    const withPrices = (card) => ({ ...card, manaPool: this.manaPoolFor(card.cardId) });
    const card = withPrices(facts);
    const result = evaluate(card, settings, {
      now: this.now(),
      override: this.overrides.get(card.oracleId) ?? null,
      playShare: this.playShareFor(card.oracleId),
      finish,
    });
    return applyPrintingGuard(result, card, settings, {
      printings: this.printings.get(card.oracleId)?.cards.map(withPrices),
    });
  }

  resultFor(record) {
    let result = this.cache.get(record.key);
    if (!result) {
      result = this.judge(record.cardId, record.finish);
      this.cache.set(record.key, result);
    }
    return result;
  }

  /** How many scanned cards (copies) would change verdict under other settings. */
  impact(settings) {
    const changes = new Map();
    let copies = 0;
    for (const record of this.scans.values()) {
      const before = this.resultFor(record).verdict;
      const after = this.judge(record.cardId, record.finish, settings).verdict;
      if (before === after) continue;
      copies += record.count;
      const label = `${before} → ${after}`;
      changes.set(label, (changes.get(label) ?? 0) + record.count);
    }
    return { copies, changes };
  }

  /** null, "moved" (verdict changed since it was heard) or "unheard". */
  flagFor(record) {
    const { verdict } = this.resultFor(record);
    if (verdict === "pending") return null;
    if (record.mixed || (record.announcedVerdict && record.announcedVerdict !== verdict)) return "moved";
    return record.unheard ? "unheard" : null;
  }

  // ---- scans -------------------------------------------------------------

  /** Count one copy.  Returns a history entry; entry.key follows the record. */
  addScan({ cardId, name = "", matchScore = null, finish = null }) {
    const foil = this.settings.foilMode;
    const facts = this.cards.get(cardId);
    const resolved = finish ?? (facts ? resolveFinish(facts, foil) : (foil ? "foil" : "nonfoil"));
    const key = scanKey(cardId, resolved);
    const record = this.scans.get(key) ?? {
      key, cardId, finish: resolved, name: facts?.name ?? name, count: 0,
      lastScannedAt: 0, announcedVerdict: null, matchScore,
      // The finish is a guess until the card's data says which ones exist.
      guessedFinish: !facts && finish === null,
    };
    record.count += 1;
    record.lastScannedAt = this.now();
    if (matchScore !== null) record.matchScore = matchScore;
    this.#saveScan(record);
    const entry = { key, undone: false };
    this.history.push(entry);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    return entry;
  }

  /** Remove the most recent copy.  Returns its record, or null. */
  undo() {
    const entry = this.history.pop();
    if (!entry) return null;
    entry.undone = true;
    const record = this.scans.get(entry.key);
    if (record) this.#changeCount(record, -1);
    return record ?? null;
  }

  /** Remove one copy of a specific row. */
  removeCopy(key) {
    const record = this.scans.get(key);
    if (!record) return;
    const index = this.history.findLastIndex((entry) => entry.key === key);
    if (index !== -1) this.history.splice(index, 1)[0].undone = true;
    this.#changeCount(record, -1);
  }

  announce(record, verdict) {
    const earlierCopies = record.count > 1 && record.announcedVerdict && record.announcedVerdict !== verdict;
    if (earlierCopies) record.mixed = true;
    record.announcedVerdict = verdict;
    delete record.unheard;
    this.#saveScan(record);
  }

  markUnheard(record) {
    record.unheard = true;
    this.#saveScan(record);
  }

  /** The user has put the card in the right pile. */
  acknowledge(key) {
    const record = this.scans.get(key);
    if (!record) return;
    record.announcedVerdict = this.resultFor(record).verdict;
    delete record.mixed;
    delete record.unheard;
    this.#saveScan(record);
  }

  /** Move copies of a row to another printing or finish. */
  reassign(key, { cardId, finish, copies = Infinity }) {
    const from = this.scans.get(key);
    const newKey = scanKey(cardId, finish);
    if (!from || newKey === key) return from ?? null;
    const moving = Math.min(copies, from.count);
    const target = this.scans.get(newKey) ?? {
      ...from, key: newKey, cardId, finish, count: 0, name: this.cards.get(cardId)?.name ?? from.name,
    };
    delete target.guessedFinish;
    if (target.count > 0 && (from.mixed || from.announcedVerdict !== target.announcedVerdict)) target.mixed = true;
    if (from.unheard) target.unheard = true;
    target.count += moving;
    target.lastScannedAt = Math.max(target.lastScannedAt, from.lastScannedAt);
    let left = moving;
    for (const entry of this.history.toReversed()) {
      if (left > 0 && entry.key === key) {
        entry.key = newKey;
        left -= 1;
      }
    }
    this.#saveScan(target);
    this.#changeCount(from, -moving);
    return target;
  }

  clearScans() {
    this.scans.clear();
    this.cache.clear();
    for (const entry of this.history) entry.undone = true;
    this.history = [];
    this.persist({ store: "scans", clear: true });
  }

  setOverride(oracleId, verdict) {
    if (verdict) {
      this.overrides.set(oracleId, verdict);
      this.persist({ store: "overrides", put: { oracleId, verdict } });
    } else {
      this.overrides.delete(oracleId);
      this.persist({ store: "overrides", delete: oracleId });
    }
    this.cache.clear();
  }

  setLabel(card, finish, label) {
    const entry = { oracleId: card.oracleId, label, finish, card, labelledAt: this.now() };
    this.labels.set(card.oracleId, entry);
    this.persist({ store: "labels", put: entry });
  }

  clearLabels() {
    this.labels.clear();
    this.persist({ store: "labels", clear: true });
  }

  // ---- card data ---------------------------------------------------------

  isFresh(entry) {
    return Boolean(entry) && this.now() - entry.fetchedAt < FACTS_MAX_AGE_MS;
  }

  applyFacts(facts) {
    this.cards.set(facts.cardId, facts);
    this.failed.delete(facts.cardId);
    this.persist({ store: "cards", put: facts });
    for (const record of [...this.scans.values()]) {
      if (record.cardId !== facts.cardId) continue;
      this.cache.delete(record.key);
      record.name = facts.name;
      if (record.guessedFinish) {
        const finish = resolveFinish(facts, record.finish !== "nonfoil");
        delete record.guessedFinish;
        if (finish !== record.finish) {
          this.reassign(record.key, { cardId: facts.cardId, finish });
          continue;
        }
      }
      this.#saveScan(record);
    }
  }

  /** A lookup failed.  Older facts, if any, stay in use. */
  markFailed(cardId) {
    this.failed.add(cardId);
    this.#forget(cardId);
  }

  applyPrintings(oracleId, cards) {
    const entry = { oracleId, cards, fetchedAt: this.now() };
    this.printings.set(oracleId, entry);
    this.persist({ store: "printings", put: entry });
    for (const record of this.scans.values()) {
      if (this.cards.get(record.cardId)?.oracleId === oracleId) this.cache.delete(record.key);
    }
  }

  #forget(cardId) {
    for (const record of this.scans.values()) if (record.cardId === cardId) this.cache.delete(record.key);
  }

  #changeCount(record, by) {
    record.count += by;
    if (record.count > 0) {
      this.#saveScan(record);
    } else {
      this.scans.delete(record.key);
      this.cache.delete(record.key);
      this.persist({ store: "scans", delete: record.key });
    }
  }

  #saveScan(record) {
    this.scans.set(record.key, record);
    this.persist({ store: "scans", put: record });
  }

  // ---- reading -----------------------------------------------------------

  /**
   * One pass over everything: totals per verdict and keep reason, and the rows
   * that match the filter, newest first.
   * filter: { verdict, reason, flagged }
   */
  summary(filter = {}) {
    const blank = () => ({ copies: 0, value: 0 });
    const totals = { all: blank(), flagged: blank(), verdicts: {}, reasons: {} };
    const rows = [];
    const add = (bucket, record, value) => {
      bucket.copies += record.count;
      bucket.value += value;
    };
    for (const record of this.scans.values()) {
      const result = this.resultFor(record);
      const value = (result.price ?? 0) * record.count;
      const flag = this.flagFor(record);
      add(totals.all, record, value);
      add((totals.verdicts[result.verdict] ??= blank()), record, value);
      for (const { ruleId } of result.keepReasons) add((totals.reasons[ruleId] ??= blank()), record, value);
      if (flag) add(totals.flagged, record, value);
      if (filter.verdict && result.verdict !== filter.verdict) continue;
      if (filter.reason && !result.keepReasons.some(({ ruleId }) => ruleId === filter.reason)) continue;
      if (filter.flagged && !flag) continue;
      rows.push(record);
    }
    rows.sort((a, b) => b.lastScannedAt - a.lastScannedAt);
    return { totals, rows };
  }
}

/** Old cv_scans entries -> scan records.  Prices are dropped and looked up again. */
export function migrateOldScans(raw, cleanId, now) {
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  const records = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    const cardId = cleanId(entry?.cardId);
    if (!cardId || !Number.isInteger(entry.count) || entry.count < 1) continue;
    const key = scanKey(cardId, "nonfoil");
    const existing = records.get(key);
    if (existing) {
      existing.count += entry.count;
      continue;
    }
    records.set(key, {
      key, cardId, finish: "nonfoil", guessedFinish: true, name: String(entry.name ?? ""),
      count: entry.count, lastScannedAt: now - records.size, announcedVerdict: null, matchScore: null,
    });
  }
  return [...records.values()].reverse();
}
