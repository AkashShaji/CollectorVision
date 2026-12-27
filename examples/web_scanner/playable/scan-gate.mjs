// Decides when a stream of per-frame matches becomes one counted scan.
// Replaces upstream's ScanBucket, whose 3.5 second cooldown counted a card
// again and again while it lay under the camera.
//
// A counted card is "held" and is not counted again until either
//   - several frames in a row show no card, or
//   - a different card has been counted since, and this one has been out of
//     sight for a moment.
// A match with the same name as the card just counted is treated as the same
// piece of cardboard: recognition can flicker between two printings.
//
// So two identical copies in a row need a brief gap between them.

const WINDOW = 5;
export const NO_CARD_FRAMES = 3;
export const NO_CARD_MS = 250;
export const OUT_OF_SIGHT_MS = 1500;

export class ScanGate {
  constructor({ getMinMatches = () => 2, now = Date.now } = {}) {
    this.getMinMatches = getMinMatches;
    this.now = now;
    this.records = [];
    this.held = new Map(); // cardId -> last time it was seen
    this.current = null;   // the last counted record
    this.emptyFrames = 0;
    this.emptySince = null;
  }

  /** A frame with no card in it. */
  noCard() {
    const now = this.now();
    this.#remember(null);
    this.emptySince ??= now;
    this.emptyFrames += 1;
    if (this.emptyFrames >= NO_CARD_FRAMES && now - this.emptySince >= NO_CARD_MS) {
      this.held.clear();
      this.current = null;
    }
  }

  /** A card is in view but was not identified. */
  unsure() {
    this.#cardInView();
    this.#remember(null);
  }

  /** An identified frame.  Returns the best record when this completes a scan. */
  match(record) {
    const now = this.now();
    this.#cardInView();

    const sameName = this.current && record.cardName && record.cardName === this.current.cardName;
    if (this.current && (record.cardId === this.current.cardId || sameName)) {
      this.held.set(record.cardId, now);
      this.#remember(null);
      return null;
    }
    if (this.held.has(record.cardId)) {
      const outOfSight = now - this.held.get(record.cardId) >= OUT_OF_SIGHT_MS;
      if (!outOfSight) {
        this.held.set(record.cardId, now);
        this.#remember(null);
        return null;
      }
      this.held.delete(record.cardId);
    }

    this.#remember(record);
    const matches = this.records.filter((entry) => entry?.cardId === record.cardId);
    if (matches.length < this.getMinMatches()) return null;
    const confirmed = matches.reduce((best, entry) => (entry.score > best.score ? entry : best));
    this.held.set(record.cardId, now);
    this.current = confirmed;
    this.records = [];
    return confirmed;
  }

  #cardInView() {
    this.emptyFrames = 0;
    this.emptySince = null;
  }

  #remember(record) {
    this.records.push(record);
    if (this.records.length > WINDOW) this.records.shift();
  }
}
