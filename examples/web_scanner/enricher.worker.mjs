// enricher.worker.mjs
// Handles Scryfall card metadata lookups on a dedicated background thread.
// This keeps price fetches completely decoupled from the scan pipeline.
//
// Message protocol
// ----------------
// main → worker:   { id, type: 'card', cardId }
//                  { id, type: 'collection', cardIds }
//                  { id, type: 'printings', oracleId, background }
// worker → main:   { id, ok: true, value }
//                  { id, ok: false, message }
//
// Queueing, rate limits and retries live in playable/scryfall-client.mjs.

import { ScryfallClient } from "./playable/scryfall-client.mjs?v=__BUILD_ID__";

const client = new ScryfallClient();
const handlers = {
  card: ({ cardId }) => client.card(cardId),
  collection: ({ cardIds }) => client.collection(cardIds),
  printings: ({ oracleId, background }) => client.printings(oracleId, { background }),
};

self.onmessage = async ({ data }) => {
  const handler = handlers[data?.type];
  if (!handler) return;
  try {
    self.postMessage({ id: data.id, ok: true, value: await handler(data) });
  } catch (error) {
    self.postMessage({ id: data.id, ok: false, message: error?.message ?? String(error) });
  }
};
