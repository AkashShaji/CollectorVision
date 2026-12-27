// Scryfall requests: one shared queue, spaced to Scryfall's published limits,
// with timeouts and retries.  Runs inside enricher.worker.mjs.
//
// Limits (https://scryfall.com/docs/api/rate-limits): 10 requests a second,
// but only 2 a second for /cards/search and /cards/collection.  A 429 locks the
// client out for 30 seconds, so the whole queue stops for that long.

import { isUuid, toCardFacts } from "./card-facts.mjs?v=__BUILD_ID__";

const API = "https://api.scryfall.com";
const SPACING_MS = 110;
const SLOW_SPACING_MS = 550;
const LOCKOUT_MS = 30000;
const TIMEOUT_MS = 8000;
const MAX_PRINTING_PAGES = 6;
export const COLLECTION_SIZE = 75;

class RequestError extends Error {
  constructor(message, retryable) {
    super(message);
    this.retryable = retryable;
  }
}

export class ScryfallClient {
  constructor({
    fetchImpl = (...args) => globalThis.fetch(...args),
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.sleep = sleep;
    this.queue = [];
    this.lastStart = -Infinity;
    this.lastSlowStart = -Infinity;
    this.blockedUntil = -Infinity;
    this.running = false;
  }

  /** One card, for the scan the user is waiting on. */
  async card(cardId, { attempts = 3 } = {}) {
    if (!isUuid(cardId)) throw new Error("not a Scryfall card id");
    const data = await this.#request(`/cards/${cardId}`, { priority: 2, attempts, waitOutLockout: false });
    const facts = toCardFacts(data, this.now());
    if (facts.cardId !== cardId) throw new Error("Scryfall returned a different card");
    return facts;
  }

  /** Up to 75 cards in one background request.  Returns { cards, missing }. */
  async collection(cardIds) {
    const ids = cardIds.filter(isUuid).slice(0, COLLECTION_SIZE);
    const data = await this.#request("/cards/collection", {
      slow: true, priority: 0, attempts: 3,
      init: {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ identifiers: ids.map((id) => ({ id })) }),
      },
    });
    const cards = [];
    for (const card of Array.isArray(data?.data) ? data.data : []) {
      try {
        cards.push(toCardFacts(card, this.now()));
      } catch {
        // Unusable data is reported as missing.
      }
    }
    const found = new Set(cards.map((card) => card.cardId));
    return { cards: cards.filter((card) => ids.includes(card.cardId)), missing: ids.filter((id) => !found.has(id)) };
  }

  /** Every paper printing of a card.  Throws unless the list is complete. */
  async printings(oracleId, { background = false } = {}) {
    if (!isUuid(oracleId)) throw new Error("not a Scryfall oracle id");
    const cards = [];
    for (let page = 1; page <= MAX_PRINTING_PAGES; page += 1) {
      const query = new URLSearchParams({
        q: `oracleid:${oracleId}`, unique: "prints", order: "released", include_extras: "true", page: String(page),
      });
      const data = await this.#request(`/cards/search?${query}`, {
        slow: true, priority: background ? 0 : 1, attempts: background ? 3 : 2, waitOutLockout: background,
      });
      if (!Array.isArray(data?.data)) throw new Error("Scryfall returned an unexpected printing list");
      for (const card of data.data) cards.push(toCardFacts(card, this.now()));
      if (!data.has_more) return cards.filter((card) => !card.digital);
    }
    throw new Error("too many printings to check");
  }

  async #request(path, { slow = false, priority, attempts, init, waitOutLockout = true }) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#enqueue({ path, slow, priority, init, waitOutLockout });
      } catch (error) {
        if (!error.retryable || attempt >= attempts) throw error;
        await this.sleep(400 * 2 ** (attempt - 1));
      }
    }
  }

  #enqueue(job) {
    return new Promise((resolve, reject) => {
      this.queue.push({ ...job, resolve, reject });
      this.#run();
    });
  }

  async #run() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length) {
      const now = this.now();
      if (now < this.blockedUntil) {
        // Someone is waiting on these; fail now so the card goes to review.
        for (const job of this.queue.filter((entry) => !entry.waitOutLockout)) {
          job.reject(new RequestError("Scryfall asked us to slow down", false));
        }
        this.queue = this.queue.filter((entry) => entry.waitOutLockout);
        if (this.queue.length) await this.sleep(Math.min(1000, this.blockedUntil - now));
        continue;
      }
      const readyAt = (job) => Math.max(
        this.lastStart + SPACING_MS, job.slow ? this.lastSlowStart + SLOW_SPACING_MS : -Infinity,
      );
      const ready = this.queue.filter((job) => readyAt(job) <= now);
      if (!ready.length) {
        await this.sleep(Math.max(1, Math.min(...this.queue.map(readyAt)) - now));
        continue;
      }
      const job = ready.reduce((best, entry) => (entry.priority > best.priority ? entry : best));
      this.queue.splice(this.queue.indexOf(job), 1);
      this.lastStart = now;
      if (job.slow) this.lastSlowStart = now;
      this.#send(job).then(job.resolve, job.reject);
    }
    this.running = false;
  }

  async #send({ path, init }) {
    let response;
    try {
      response = await this.fetchImpl(API + path, {
        headers: { Accept: "application/json" },
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new RequestError(`Scryfall could not be reached: ${error?.message ?? error}`, true);
    }
    if (response.status === 429) {
      const seconds = Number(response.headers.get("retry-after"));
      this.blockedUntil = this.now() + Math.max(LOCKOUT_MS, Number.isFinite(seconds) ? seconds * 1000 : 0);
      throw new RequestError("Scryfall asked us to slow down", true);
    }
    if (!response.ok) throw new RequestError(`Scryfall returned HTTP ${response.status}`, response.status >= 500);
    try {
      return await response.json();
    } catch (error) {
      throw new RequestError(`Scryfall sent an unreadable reply: ${error?.message ?? error}`, true);
    }
  }
}
