# CollectorVision Web Scanner

Static, browser-only card scanner used by the GitHub Pages demo.

## Runtime

The scanner captures camera frames, detects and dewarps a card, embeds the
crop, and searches a packed float16 catalog in a worker. WASM is the safe
default inference backend. WebGPU is opt-in and disabled where known runtime
bugs make its output unreliable.

Catalog v2 is the default:

- `BrowserCatalogV2.forGame("mtg")` follows the live Catalog v2 feed.
- Combined records and packed embeddings are cached in IndexedDB.
- Card names are available immediately; Scryfall supplies current prices after
  confirmation.

Append `?catalog=v1` to use the prepared static catalog bundle. This is the
compatibility path, not the default.

After a scan is confirmed, the playable-card rules in [`playable/`](./playable)
look the card up and show keep, review or purge. See
[`docs/playable-scanner.md`](../../docs/playable-scanner.md).

The standalone [`catalog_v2_example.html`](./catalog_v2_example.html) loads any
published game catalog and displays its first record.

## Generated assets

`assets/`, `vendor/` and `data/` are generated and ignored by Git. The prepared
bundle is a GitHub release asset pinned by SHA-256 in `assets.bundle.json`.
Pages refuses a bundle that does not match the pin.

## Local development

From the repository root, with Node 22 or later:

```bash
node scripts/playable/fetch-assets.mjs
node scripts/playable/fetch-play-data.mjs
node scripts/playable/serve.mjs
```

Then open <http://localhost:8040>. Only this computer can reach that server.

`./scripts/run_web_scanner_local.sh` still rebuilds the bundle from the models
with Python and `uv`.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the runtime and deployment
boundaries.

## Embeddable applet

The experimental applet reuses the scanner worker without the full demo UI:

- [`lib/collectorvision-scanner-applet.mjs`](./lib/collectorvision-scanner-applet.mjs)
- [`applet_example.html`](./applet_example.html)

```js
import { createCollectorVisionScannerApplet } from "./lib/collectorvision-scanner-applet.mjs";

const scanner = await createCollectorVisionScannerApplet({
  target: "#collectorvision",
  matchThreshold: 0.5,
  consecutiveMatches: 2,
  scanIntervalMs: 900,
  groupBySecondaryId: true,
  overlay: true,
  onCardDetected(card) {
    console.log(card.cardId, card.secondaryId, card.score);
  },
});
```

The applet expects the standard `assets/`, `vendor/`, and
`scanner.worker.mjs` layout on the same origin.

## Diagnostics

Use **Run Bundled Sample** in Settings to exercise the inference path without a
camera. Model benchmarks are available at:

- WASM: `model_benchmark.html?backend=wasm&download=md`
- WebGPU: `model_benchmark.html?backend=webgpu&download=md`
