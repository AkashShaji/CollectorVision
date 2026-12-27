// Connects scans to verdicts: looks cards up, judges them, plays the result
// and keeps everything saved.  app.js only calls createPlayable() and passes
// on confirmed scans.

import { cleanCardId } from "./card-facts.mjs?v=__BUILD_ID__";
import { Ledger, migrateOldScans } from "./ledger.mjs?v=__BUILD_ID__";
import { ManaPoolPrices } from "./mana-pool.mjs?v=__BUILD_ID__";
import { MAX_PLAY_DATA_BYTES, parsePlayData } from "./play-data.mjs?v=__BUILD_ID__";
import { selectSound } from "./rules.mjs?v=__BUILD_ID__";
import { loadSettings, saveSettings, validateSettings } from "./settings.mjs?v=__BUILD_ID__";
import { SoundPlayer } from "./sounds.mjs?v=__BUILD_ID__";
import { Store } from "./store.mjs?v=__BUILD_ID__";
import { createUi } from "./ui.mjs?v=__BUILD_ID__";

const OLD_SCANS_KEY = "cv_scans";
const OLD_SCANS_BACKUP_KEY = "cv_scans_backup";
const COLLECTION_SIZE = 75;
const RETRY_MS = 60000;
const UNUSED_CARD_DAYS = 30;

class Lookup {
  constructor() {
    this.worker = new Worker(new URL("../enricher.worker.mjs?v=__BUILD_ID__", import.meta.url), { type: "module" });
    this.waiting = new Map();
    this.nextId = 1;
    this.worker.addEventListener("message", ({ data }) => {
      const request = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.ok) request?.resolve(data.value);
      else request?.reject(new Error(data.message));
    });
    this.worker.addEventListener("error", (event) => {
      for (const request of this.waiting.values()) request.reject(new Error(event.message || "lookup worker failed"));
      this.waiting.clear();
    });
  }

  ask(type, payload) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, type, ...payload });
    });
  }
}

export async function createPlayable({ log = console } = {}) {
  const app = new Playable(log);
  await app.start();
  return app;
}

class Playable {
  constructor(log) {
    this.log = log;
    this.inFlight = new Map();
    this.printingsTried = new Set();
    this.unknownToScryfall = new Set();
    this.scanNumber = 0;
    this.calibrating = false;
    this.status = { storage: null, playData: "Loading…", manaPool: null };
    // What the banner shows: { entry, phase: "pending" | "result" } or
    // { calibrate: { card, finish } } or { message }.
    this.banner = { message: "Scan a card to see its verdict" };
  }

  async start() {
    this.store = await Store.open((error) => {
      this.log.warn("saving failed", error?.message ?? String(error));
      this.status.storage = "Scans are not being saved in this browser. Export a CSV before closing the page.";
      this.ui?.render();
    });
    const saved = await this.store.loadAll();
    this.ledger = new Ledger({ settings: loadSettings(), saved, persist: (operation) => this.store.write(operation) });
    await this.#migrate();
    this.#dropUnusedCards();
    this.manaPool = new ManaPoolPrices({ fetchImpl: (...args) => fetch(...args) });
    this.ledger.manaPoolFor = (cardId) => this.manaPool.get(cardId);
    this.sounds = new SoundPlayer(() => this.ledger.settings.sound);
    this.lookup = new Lookup();
    this.ui = createUi(this);
    this.ui.render();

    // Any tap works, including the one that starts the camera.  Phones only
    // allow sound from the finished tap (click), not from pointerdown.
    for (const type of ["click", "keydown"]) {
      document.addEventListener(type, () => this.sounds.unlock(), { capture: true });
    }
    window.addEventListener("online", () => this.retryFailed());
    setInterval(() => this.retryFailed(), RETRY_MS);

    this.#loadPlayData();
    this.#loadManaPool();
    this.#refreshOldCards();
  }

  get settings() {
    return this.ledger.settings;
  }

  // ---- scanning ----------------------------------------------------------

  /** Called by app.js for every counted scan. */
  async onConfirmed({ cardId: rawId, cardName, score }) {
    const cardId = cleanCardId(rawId);
    if (!cardId) {
      this.log.warn("ignoring a match with an unusable card id");
      return;
    }
    if (this.settings.sound.confirmBeep) this.sounds.play("confirm-beep");
    if (this.calibrating) {
      await this.#calibrateCard(cardId, cardName);
      return;
    }
    const entry = this.ledger.addScan({ cardId, name: cardName ?? "", matchScore: score ?? null });
    await this.#decide(entry, cardId);
  }

  /** +1 button: one more copy of a row, with its sound. */
  async addCopy(key) {
    const record = this.ledger.scans.get(key);
    if (!record) return;
    await this.#decide(this.ledger.addScan({ cardId: record.cardId, finish: record.finish }), record.cardId);
  }

  async #decide(entry, cardId) {
    const number = ++this.scanNumber;
    this.banner = { entry, phase: "pending" };
    this.ui.render();
    await this.ensureFacts(cardId);
    await this.#ensurePrintings(this.ledger.scans.get(entry.key));
    const record = this.ledger.scans.get(entry.key);
    if (entry.undone || !record) return;
    if (number !== this.scanNumber) {
      // The next card is already on the table.  A sound now would be taken for
      // that one, so leave a note on this row instead.
      this.ledger.markUnheard(record);
      this.ui.render();
      return;
    }
    this.#announce(entry, record);
  }

  #announce(entry, record) {
    const result = this.ledger.resultFor(record);
    this.banner = { entry, phase: "result" };
    this.sounds.play(selectSound(this.ledger.cards.get(record.cardId), result, this.settings));
    this.ledger.announce(record, result.verdict);
    this.ui.render();
  }

  /** Re-announce after the user changed something about the card in the banner. */
  async #reconsider(key) {
    const { entry } = this.banner;
    if (!entry || entry.undone || entry.key !== key) {
      this.ui.render();
      return;
    }
    await this.#decide(entry, this.ledger.scans.get(key).cardId);
  }

  undo() {
    const record = this.ledger.undo();
    this.scanNumber += 1; // drop any answer still on its way
    this.sounds.stop();
    this.banner = { message: record ? `Removed one ${record.name || "card"}` : "Nothing to undo" };
    this.ui.render();
  }

  removeCopy(key) {
    this.ledger.removeCopy(key);
    if (this.banner.entry?.undone) this.banner = { message: "Scan a card to see its verdict" };
    this.ui.render();
  }

  clear() {
    this.ledger.clearScans();
    this.scanNumber += 1;
    this.banner = { message: "List cleared" };
    this.ui.render();
  }

  acknowledge(key) {
    this.ledger.acknowledge(key);
    this.ui.render();
  }

  setOverride(key, verdict) {
    const card = this.ledger.cards.get(this.ledger.scans.get(key)?.cardId);
    if (!card) return;
    this.ledger.setOverride(card.oracleId, verdict);
    this.#reconsider(key);
  }

  /** Change finish or printing.  From the banner this moves one copy, from the list all of them. */
  reassign(key, { cardId, finish, copies }) {
    const target = this.ledger.reassign(key, { cardId, finish, copies });
    if (target) this.#reconsider(target.key);
  }

  // ---- lookups -----------------------------------------------------------

  /** Make sure recent data is loaded.  On failure older data stays in use. */
  async ensureFacts(cardId) {
    if (this.ledger.isFresh(this.ledger.cards.get(cardId))) return;
    if (!this.inFlight.has(cardId)) {
      this.inFlight.set(cardId, this.lookup.ask("card", { cardId })
        .then(async (facts) => {
          await this.#loadManaPoolFor([cardId]);
          this.ledger.applyFacts(facts);
        })
        .catch((error) => {
          this.log.warn("card lookup failed", cardId, error.message);
          this.ledger.markFailed(cardId);
        })
        .finally(() => this.inFlight.delete(cardId)));
    }
    await this.inFlight.get(cardId);
  }

  async retry(key) {
    const record = this.ledger.scans.get(key);
    if (!record) return;
    const entry = this.banner.entry?.key === key ? this.banner.entry : null;
    if (entry) {
      await this.#decide(entry, record.cardId);
    } else {
      await this.ensureFacts(record.cardId);
      await this.#ensurePrintings(record);
      this.ui.render();
    }
  }

  async #ensurePrintings(record) {
    if (!record) return;
    const { verdict, ruleId } = this.ledger.resultFor(record);
    if (ruleId !== "printings-unchecked" && ruleId !== "low-rank" && ruleId !== "wrong-printing") return;
    if (verdict !== "review" && !this.settings.checkPrintings) return;
    const { oracleId } = this.ledger.cards.get(record.cardId);
    if (this.ledger.isFresh(this.ledger.printings.get(oracleId))) return;
    try {
      this.ledger.applyPrintings(oracleId, await this.lookup.ask("printings", { oracleId }));
    } catch (error) {
      this.log.warn("printing check failed", oracleId, error.message);
    }
  }

  /** All printings, for the picker. */
  async printingsOf(cardId) {
    await this.ensureFacts(cardId);
    const card = this.ledger.cards.get(cardId);
    if (!card) throw new Error("Card data could not be loaded");
    if (!this.ledger.isFresh(this.ledger.printings.get(card.oracleId))) {
      this.ledger.applyPrintings(card.oracleId, await this.lookup.ask("printings", { oracleId: card.oracleId }));
    }
    return this.ledger.printings.get(card.oracleId).cards;
  }

  /** Give the ledger facts for a printing picked from the list. */
  usePrinting(card) {
    this.ledger.applyFacts(card);
  }

  /** Check printings for rows on screen, once each, without hurrying. */
  async checkVisible(records) {
    for (const record of records) {
      const card = this.ledger.cards.get(record.cardId);
      if (!card || this.printingsTried.has(card.oracleId)) continue;
      if (this.ledger.resultFor(record).ruleId !== "printings-unchecked") continue;
      this.printingsTried.add(card.oracleId);
      this.lookup.ask("printings", { oracleId: card.oracleId, background: true })
        .then((cards) => {
          this.ledger.applyPrintings(card.oracleId, cards);
          this.ui.render();
        })
        .catch((error) => this.log.warn("printing check failed", card.oracleId, error.message));
    }
  }

  async retryFailed() {
    const wanted = new Set([...this.ledger.scans.values()].map(({ cardId }) => cardId));
    const ids = [...this.ledger.failed].filter((id) => wanted.has(id) && !this.inFlight.has(id) && !this.unknownToScryfall.has(id));
    if (ids.length && navigator.onLine !== false) await this.#fetchMany(ids);
  }

  /** Prices older than a day, and rows moved over from the old list. */
  async #refreshOldCards() {
    const ids = new Set();
    for (const { cardId } of this.ledger.scans.values()) {
      if (!this.ledger.isFresh(this.ledger.cards.get(cardId))) ids.add(cardId);
    }
    if (ids.size) await this.#fetchMany([...ids]);
  }

  async #fetchMany(ids) {
    for (let i = 0; i < ids.length; i += COLLECTION_SIZE) {
      const batch = ids.slice(i, i + COLLECTION_SIZE);
      try {
        const { cards, missing } = await this.lookup.ask("collection", { cardIds: batch });
        await this.#loadManaPoolFor(batch);
        for (const card of cards) this.ledger.applyFacts(card);
        for (const id of missing) {
          this.ledger.markFailed(id);
          this.unknownToScryfall.add(id); // no use asking again every minute
        }
      } catch (error) {
        this.log.warn("background price refresh failed", error.message);
        for (const id of batch) this.ledger.markFailed(id);
        this.ui.render();
        return;
      }
      this.ui.render();
    }
  }

  // ---- data files --------------------------------------------------------

  async #loadPlayData() {
    let data = null;
    try {
      const response = await fetch("./data/play-data.json", { cache: "no-cache" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (Number(response.headers.get("content-length")) > MAX_PLAY_DATA_BYTES) throw new Error("file too large");
      data = parsePlayData(await response.text());
      this.store.write({ store: "meta", put: { key: "play-data", value: data } });
    } catch (error) {
      this.log.warn("tournament data not loaded", error.message);
      data = await this.store.getMeta("play-data");
    }
    this.ledger.setPlayData(data);
    const problem = this.ledger.playProblem;
    this.status.playData = problem
      ? `Tournament data ${problem}. Cards that would be purged go to review instead.`
      : `Tournament data from ${data.asOf}.`;
    this.ui.render();
  }

  async #loadManaPool() {
    if (this.settings.priceSource === "scryfall") {
      this.status.manaPool = null;
    } else {
      if (!this.manaPool.asOf) await this.manaPool.open();
      await this.#loadManaPoolFor([...this.ledger.scans.values()].map(({ cardId }) => cardId));
      this.status.manaPool = this.manaPool.problem
        ? `Mana Pool: ${this.manaPool.problem}. Using Scryfall prices.`
        : `Mana Pool prices from ${this.manaPool.asOf.slice(0, 10)}. Cards it does not list use Scryfall.`;
    }
    this.ledger.cache.clear();
    this.ui.render();
  }

  async #loadManaPoolFor(cardIds) {
    if (this.settings.priceSource === "scryfall") return;
    if (await this.manaPool.ensure(cardIds)) this.ledger.cache.clear();
  }

  // ---- settings ----------------------------------------------------------

  /** Returns a list of problems; empty when the change was applied. */
  updateSettings(patch) {
    const { settings, errors } = validateSettings({ ...this.settings, ...patch });
    if (!settings) return errors;
    const sourceChanged = settings.priceSource !== this.settings.priceSource;
    this.ledger.setSettings(settings);
    if (!saveSettings(settings)) this.status.storage = "Settings are not being saved in this browser.";
    if (sourceChanged) this.#loadManaPool();
    this.ui.render();
    return [];
  }

  // ---- calibration -------------------------------------------------------

  setCalibrating(on) {
    this.calibrating = on;
    this.scanNumber += 1;
    this.banner = { message: on ? "Calibration: scan a cheap card" : "Scan a card to see its verdict" };
    this.ui.render();
  }

  async #calibrateCard(cardId, name) {
    const number = ++this.scanNumber;
    this.banner = { message: `Calibration: looking up ${name || "card"}…` };
    this.ui.render();
    await this.ensureFacts(cardId);
    if (number !== this.scanNumber) return;
    const card = this.ledger.cards.get(cardId);
    const result = card ? this.ledger.judge(cardId) : null;
    if (!card) this.banner = { message: "Calibration: lookup failed, scan it again" };
    else if (result.price === null) this.banner = { message: `Calibration: ${card.name} has no price, skip it` };
    else if (result.price >= this.settings.keepPrice) this.banner = { message: `Calibration: ${card.name} is worth $${this.settings.keepPrice.toFixed(2)} or more, skip it` };
    else this.banner = { calibrate: { card, finish: result.finish } };
    // Neutral on purpose: the sound must not give the verdict away.
    this.sounds.play("chime");
    this.ui.render();
  }

  label(verdict) {
    const { card, finish } = this.banner.calibrate ?? {};
    if (!card) return;
    this.ledger.setLabel(card, finish, verdict);
    this.banner = { message: `Labelled ${card.name}. Scan the next card (${this.ledger.labels.size} done)` };
    this.ui.render();
  }

  // ---- startup helpers ---------------------------------------------------

  async #migrate() {
    let raw = null;
    try {
      raw = localStorage.getItem(OLD_SCANS_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    const records = migrateOldScans(raw, cleanCardId, Date.now());
    const writes = [];
    for (const record of records) {
      if (this.ledger.scans.has(record.key)) continue;
      this.ledger.scans.set(record.key, record);
      writes.push(this.store.write({ store: "scans", put: record }));
    }
    if (!(await Promise.all(writes)).every(Boolean)) return; // keep the original and try again next time
    localStorage.setItem(OLD_SCANS_BACKUP_KEY, raw);
    localStorage.removeItem(OLD_SCANS_KEY);
    this.log.info(`moved ${records.length} saved rows to the new list`);
  }

  #dropUnusedCards() {
    const cutoff = Date.now() - UNUSED_CARD_DAYS * 24 * 60 * 60 * 1000;
    const usedCards = new Set([...this.ledger.scans.values()].map(({ cardId }) => cardId));
    const usedOracles = new Set([...usedCards].map((id) => this.ledger.cards.get(id)?.oracleId));
    for (const [id, card] of this.ledger.cards) {
      if (card.fetchedAt < cutoff && !usedCards.has(id)) {
        this.ledger.cards.delete(id);
        this.store.write({ store: "cards", delete: id });
      }
    }
    for (const [id, entry] of this.ledger.printings) {
      if (entry.fetchedAt < cutoff && !usedOracles.has(id)) {
        this.ledger.printings.delete(id);
        this.store.write({ store: "printings", delete: id });
      }
    }
  }
}
