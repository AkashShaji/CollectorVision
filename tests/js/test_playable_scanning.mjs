// Scan gate, Scryfall queue, ledger and CSV.
import assert from "node:assert/strict";

import { cleanCardId } from "../../examples/web_scanner/playable/card-facts.mjs";
import { buildCsv, csvCell } from "../../examples/web_scanner/playable/csv.mjs";
import { Ledger, migrateOldScans } from "../../examples/web_scanner/playable/ledger.mjs";
import { ScanGate } from "../../examples/web_scanner/playable/scan-gate.mjs";
import { ScryfallClient } from "../../examples/web_scanner/playable/scryfall-client.mjs";
import { selectSound } from "../../examples/web_scanner/playable/rules.mjs";
import { DEFAULT_SETTINGS } from "../../examples/web_scanner/playable/settings.mjs";
import { DAY, NOW, facts, scryfallCard, test, uuid } from "./playable_fixtures.mjs";

// ---- scan gate -------------------------------------------------------------

function gateRun({ frameMs = 100 } = {}) {
  let now = 0;
  const gate = new ScanGate({ now: () => now });
  const counted = [];
  const feed = (ms, frame) => {
    for (const end = now + ms; now < end; now += frameMs) {
      if (frame === null) gate.noCard();
      else if (frame === "?") gate.unsure();
      else {
        const [cardId, cardName = cardId] = [].concat(frame);
        const hit = gate.match({ cardId, cardName, score: 0.8 });
        if (hit) counted.push(hit.cardId);
      }
    }
  };
  return { feed, counted };
}

test("a card held in view for 10 seconds counts once", () => {
  const { feed, counted } = gateRun();
  feed(10000, "A");
  assert.deepEqual(counted, ["A"]);
});

test("a second copy after a gap counts twice", () => {
  const { feed, counted } = gateRun();
  feed(1000, "A");
  feed(500, null);
  feed(1000, "A");
  assert.deepEqual(counted, ["A", "A"]);
});

test("a one-frame dropout or a bad frame is not a gap", () => {
  const { feed, counted } = gateRun();
  for (let i = 0; i < 20; i += 1) {
    feed(500, "A");
    feed(100, null);
    feed(100, "?");
  }
  assert.deepEqual(counted, ["A"]);
});

test("a different card counts without a gap, and the first can come back", () => {
  const { feed, counted } = gateRun();
  feed(2000, "A");
  feed(2000, "B");
  feed(2000, "A");
  assert.deepEqual(counted, ["A", "B", "A"]);
});

test("flicker between two matches does not run up the count", () => {
  const { feed, counted } = gateRun();
  for (let i = 0; i < 20; i += 1) {
    feed(500, ["A1", "Alpha"]);
    feed(300, ["A2", "Alpha"]); // other printing, same name
  }
  assert.deepEqual(counted, ["A1"]);
  const other = gateRun();
  for (let i = 0; i < 20; i += 1) {
    other.feed(500, "A");
    other.feed(300, "B");
  }
  assert.deepEqual(other.counted, ["A", "B"]);
});

// ---- Scryfall client -------------------------------------------------------

function fakeScryfall(respond) {
  let now = 0;
  const calls = [];
  const client = new ScryfallClient({
    now: () => now,
    sleep: async (ms) => { now += ms; },
    fetchImpl: async (url) => {
      calls.push({ url, at: now });
      const { status = 200, body, headers = {} } = respond(url, calls.length);
      if (status === "offline") throw new TypeError("Failed to fetch");
      return { status, ok: status === 200, headers: new Headers(headers), json: async () => body };
    },
  });
  return { client, calls, time: () => now };
}
const cardFor = (url) => ({ body: scryfallCard({ id: url.split("/").at(-1) }) });

await test("requests are spaced at least 100 ms apart", async () => {
  const { client, calls } = fakeScryfall(cardFor);
  await Promise.all([1, 2, 3, 4, 5].map((n) => client.card(uuid(n))));
  assert.equal(calls.length, 5);
  for (let i = 1; i < calls.length; i += 1) assert.ok(calls[i].at - calls[i - 1].at >= 100);
});

await test("search requests are spaced at least 500 ms apart, and cards go first", async () => {
  const { client, calls } = fakeScryfall((url) => (url.includes("search")
    ? { body: { data: [scryfallCard()], has_more: false } } : cardFor(url)));
  await Promise.all([client.printings(uuid(1)), client.printings(uuid(2)), client.card(uuid(3))]);
  const searches = calls.filter((c) => c.url.includes("search"));
  assert.ok(searches[1].at - searches[0].at >= 500);
  assert.ok(calls.at(-1).url.includes("search"));
});

await test("network and server errors are retried with backoff, 404 is not", async () => {
  const flaky = fakeScryfall((url, n) => (n === 1 ? { status: "offline" } : n === 2 ? { status: 503 } : cardFor(url)));
  assert.equal((await flaky.client.card(uuid(1))).cardId, uuid(1));
  assert.equal(flaky.calls.length, 3);
  const gone = fakeScryfall(() => ({ status: 404 }));
  await assert.rejects(gone.client.card(uuid(1)), /404/);
  assert.equal(gone.calls.length, 1);
});

await test("a 429 stops the queue for at least 30 seconds", async () => {
  const { client, calls } = fakeScryfall((url, n) => (n === 1
    ? { status: 429, headers: { "retry-after": "5" } }
    : { body: { data: [scryfallCard({ id: uuid(1) })] } }));
  const waiting = assert.rejects(client.card(uuid(9)), /slow down/);
  await waiting; // the user is waiting, so this fails now and the card goes to review
  const { cards } = await client.collection([uuid(1)]);
  assert.equal(cards.length, 1);
  assert.ok(calls.at(-1).at - calls[0].at >= 30000);
});

await test("wrong or malformed cards are errors", async () => {
  await assert.rejects(fakeScryfall(() => ({ body: scryfallCard({ id: uuid(7) }) })).client.card(uuid(1)), /different card/);
  await assert.rejects(fakeScryfall(() => ({ body: {} })).client.card(uuid(1)));
  await assert.rejects(fakeScryfall(cardFor).client.card("../sets"), /not a Scryfall/);
});

await test("printing lists follow pages and must be complete", async () => {
  const pages = fakeScryfall((url) => ({
    body: { data: [scryfallCard({ id: uuid(url.includes("page=1") ? 1 : 2) }), scryfallCard({ id: uuid(3), digital: true })], has_more: url.includes("page=1") },
  }));
  assert.deepEqual((await pages.client.printings(uuid(5))).map((c) => c.cardId), [uuid(1), uuid(2)]);
  const endless = fakeScryfall(() => ({ body: { data: [scryfallCard()], has_more: true } }));
  await assert.rejects(endless.client.printings(uuid(5)), /too many/);
});

// ---- ledger ----------------------------------------------------------------

const playReady = (ledger) => { ledger.playProblem = null; };

function makeLedger({ settings = {}, saved } = {}) {
  let now = NOW;
  const writes = [];
  const ledger = new Ledger({
    settings: { ...structuredClone(DEFAULT_SETTINGS), checkPrintings: false, ...settings },
    saved, now: () => now, persist: (w) => writes.push(structuredClone(w)),
  });
  playReady(ledger);
  return { ledger, writes, tick: (ms) => { now += ms; } };
}

test("two copies count twice and both get a sound", () => {
  const { ledger } = makeLedger();
  ledger.applyFacts(facts({ cardId: uuid(1), prices: { usd: 3, usdFoil: null, usdEtched: null } }));
  const sounds = [];
  for (let i = 0; i < 2; i += 1) {
    const entry = ledger.addScan({ cardId: uuid(1) });
    const record = ledger.scans.get(entry.key);
    const result = ledger.resultFor(record);
    sounds.push(selectSound(ledger.cards.get(uuid(1)), result, ledger.settings));
    ledger.announce(record, result.verdict);
  }
  assert.deepEqual(sounds, ["pickup-mid", "pickup-mid"]);
  assert.equal([...ledger.scans.values()][0].count, 2);
});

test("pending until looked up, review after a failure, recovers on success", () => {
  const { ledger } = makeLedger();
  const { key } = ledger.addScan({ cardId: uuid(1), name: "Catalog Name" });
  const verdict = () => ledger.resultFor(ledger.scans.get(key)).verdict;
  assert.equal(verdict(), "pending");
  ledger.markFailed(uuid(1));
  assert.equal(verdict(), "review");
  ledger.applyFacts(facts({ cardId: uuid(1) }));
  assert.equal(verdict(), "purge");
});

test("a foil-only printing becomes a foil row once its data arrives", () => {
  const { ledger } = makeLedger();
  const entry = ledger.addScan({ cardId: uuid(1) });
  assert.equal(entry.key, `${uuid(1)}:nonfoil`);
  ledger.applyFacts(facts({ cardId: uuid(1), finishes: ["foil"], prices: { usd: null, usdFoil: 2, usdEtched: null } }));
  assert.equal(entry.key, `${uuid(1)}:foil`);
  assert.equal(ledger.scans.size, 1);
  assert.equal(ledger.resultFor(ledger.scans.get(entry.key)).price, 2);
});

test("undo removes the last copy and survives a finish change", () => {
  const { ledger } = makeLedger();
  ledger.applyFacts(facts({ cardId: uuid(1) }));
  ledger.addScan({ cardId: uuid(1) });
  const second = ledger.addScan({ cardId: uuid(1) });
  ledger.reassign(second.key, { cardId: uuid(1), finish: "foil", copies: 1 });
  assert.deepEqual([...ledger.scans.values()].map((r) => [r.finish, r.count]).sort(), [["foil", 1], ["nonfoil", 1]]);
  ledger.undo();
  assert.equal(second.undone, true);
  assert.deepEqual([...ledger.scans.values()].map((r) => [r.finish, r.count]), [["nonfoil", 1]]);
  ledger.undo();
  assert.equal(ledger.scans.size, 0);
  assert.equal(ledger.undo(), null);
});

test("a changed verdict is flagged until acknowledged", () => {
  const { ledger } = makeLedger();
  ledger.applyFacts(facts({ cardId: uuid(1) }));
  const { key } = ledger.addScan({ cardId: uuid(1) });
  const record = ledger.scans.get(key);
  ledger.announce(record, ledger.resultFor(record).verdict);
  assert.equal(ledger.flagFor(record), null);
  assert.equal(ledger.impact({ ...ledger.settings, purgeRank: 30000 }).changes.get("purge → keep"), 1);
  ledger.setSettings({ ...ledger.settings, purgeRank: 30000 });
  assert.equal(ledger.flagFor(record), "moved");
  assert.equal(ledger.summary({ flagged: true }).rows.length, 1);
  // Hearing the new verdict on a second copy does not hide the first copy.
  ledger.addScan({ cardId: uuid(1) });
  ledger.announce(record, "keep");
  assert.equal(ledger.flagFor(record), "moved");
  ledger.acknowledge(key);
  assert.equal(ledger.flagFor(record), null);
});

test("overrides follow the card across printings", () => {
  const { ledger } = makeLedger();
  for (const n of [1, 2]) {
    ledger.applyFacts(facts({ cardId: uuid(n) }));
    ledger.addScan({ cardId: uuid(n) });
  }
  ledger.setOverride(facts().oracleId, "keep");
  assert.equal(ledger.summary().totals.verdicts.keep.copies, 2);
  ledger.setOverride(facts().oracleId, null);
  assert.equal(ledger.summary().totals.verdicts.purge.copies, 2);
});

test("printing guard is a review until printings load", () => {
  const { ledger } = makeLedger({ settings: { checkPrintings: true } });
  const card = facts({ cardId: uuid(1) });
  ledger.applyFacts(card);
  const { key } = ledger.addScan({ cardId: uuid(1) });
  const rule = () => ledger.resultFor(ledger.scans.get(key)).ruleId;
  assert.equal(rule(), "printings-unchecked");
  ledger.applyPrintings(card.oracleId, [card]);
  assert.equal(rule(), "low-rank");
});

test("saved state reloads, and clearing persists", () => {
  const { ledger, writes } = makeLedger();
  ledger.applyFacts(facts({ cardId: uuid(1) }));
  ledger.addScan({ cardId: uuid(1) });
  const saved = {
    scans: [writes.findLast((w) => w.store === "scans").put],
    cards: [writes.findLast((w) => w.store === "cards").put],
  };
  const again = makeLedger({ saved }).ledger;
  assert.equal(again.summary().totals.all.copies, 1);
  again.clearScans();
  assert.equal(again.scans.size, 0);
  ledger.clearScans();
  assert.deepEqual(writes.at(-1), { store: "scans", clear: true });
});

test("facts go stale after 24 hours", () => {
  const { ledger, tick } = makeLedger();
  const card = facts();
  assert.equal(ledger.isFresh(card), true);
  tick(DAY);
  assert.equal(ledger.isFresh(card), false);
  assert.equal(ledger.isFresh(undefined), false);
});

test("old cv_scans data migrates, skipping junk", () => {
  const old = JSON.stringify([
    { cardId: uuid(1), name: "New", count: 2, priceUsd: "1.00" },
    { cardId: `${uuid(2)}_back`, name: "Old", count: 1 },
    { cardId: "nope", count: 1 }, { cardId: uuid(3), count: 0 }, null,
  ]);
  const records = migrateOldScans(old, cleanCardId, NOW);
  assert.deepEqual(records.map((r) => [r.name, r.count]), [["Old", 1], ["New", 2]]);
  assert.deepEqual(migrateOldScans("{", cleanCardId, NOW), []);
  const { ledger } = makeLedger({ saved: { scans: records } });
  assert.equal(ledger.summary().rows[0].name, "New");
});

test("5,000 rows summarise quickly", () => {
  const { ledger } = makeLedger();
  for (let i = 0; i < 5000; i += 1) {
    ledger.applyFacts(facts({ cardId: uuid(i), oracleId: uuid(i), edhrecRank: 1 + i * 6 }));
    // applyFacts scans all rows, so add rows afterwards to keep the test linear.
  }
  for (let i = 0; i < 5000; i += 1) ledger.addScan({ cardId: uuid(i) });
  ledger.summary();
  const start = performance.now();
  ledger.addScan({ cardId: uuid(1) });
  ledger.summary();
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 50, `${elapsed.toFixed(1)} ms`);
});

// ---- CSV -------------------------------------------------------------------

test("CSV cells cannot start a spreadsheet formula", () => {
  assert.equal(csvCell("+2 Mace"), `"'+2 Mace"`);
  for (const text of ["=1+1", "-1", "@x", "\t=1", "  =1"]) assert.match(csvCell(text), /^"'/);
  assert.equal(csvCell('Say "hi"'), '"Say ""hi"""');
  assert.equal(csvCell(0.5), '"0.5"');
  assert.equal(csvCell(null), '""');
});

test("CSV has a row per record with all keep reasons", () => {
  const { ledger } = makeLedger();
  ledger.applyFacts(facts({ cardId: uuid(1), name: "+2 Mace", rarity: "rare", edhrecRank: 5 }));
  ledger.addScan({ cardId: uuid(1) });
  const lines = buildCsv(ledger, ledger.summary().rows).split("\r\n");
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^"'\+2 Mace"/);
  assert.match(lines[1], /rarity: Rare, always kept; rank: #5/);
});
