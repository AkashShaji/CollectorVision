# Playable card scanner

This fork adds keep / review / purge verdicts to the CollectorVision web
scanner. The rules live in `examples/web_scanner/playable/`.

**Safety rule:** missing or failed data never produces a purge. It produces a
review.

## Run it on this computer

Needs Node 22 or later. Nothing to install.

```bash
node scripts/playable/fetch-assets.mjs
node scripts/playable/fetch-play-data.mjs
node scripts/playable/serve.mjs
```

Open <http://localhost:8040>. A phone cannot use this address, because browsers
only allow the camera over HTTPS or on `localhost`. Use the deployed site there.

## Put it online

Do these in order. The first push must land before Actions is enabled, so that
upstream's asset refresh workflow never runs in your fork.

1. Fork `HanClinto/CollectorVision` on GitHub. Leave Actions disabled.
2. Add the fork as a remote and push this branch to its `main`:
   `git remote add origin https://github.com/YOU/CollectorVision.git`, then
   `git push origin playable-scanner:main`.
3. Optional but recommended: create a release with the tag `web-scanner-assets`
   and upload the pinned `web-scanner-assets.tar.zst`. The deploy tries your
   release first and upstream second. Both must match the pinned SHA-256, so
   your own copy only protects you from upstream removing the file.
4. In Settings > Pages, set the source to **GitHub Actions**.
5. Enable Actions, then run **Deploy Pages** from the Actions tab.

After merging from upstream, run `node tests/js/run_playable_tests.mjs`. It fails
if the refresh workflow came back, a new workflow appeared, an action is not
pinned, or a demo page is linked again.

## Using it

- **Two identical copies in a row** need a brief gap with no card in view, or
  press **+1 copy**. A card left in view is counted once.
- **Another printing of the same card** directly after the first also needs a
  gap. Without one it is taken for the same card.
- **Camera sideways or upside down:** press **↻ Rotate** on the camera picture.
  Each press is a quarter turn, and this browser remembers it.
- **Foil:** the camera cannot see foil. Turn on foil mode for a foil pile, or
  change the finish of one card in the banner.
- **If you scan the next card before the answer arrives**, the first card makes
  no sound, and its row says so.
- **Scryfall ↗** and **EDHREC ↗** on every scanned card open its pages in a new
  tab.
- **Check pile** lists cards whose verdict changed after you heard it.
- **iPhone:** the ring/silent switch may mute the sounds.
- Clearing the list keeps overrides and calibration labels.

## Updating the pinned bundle

1. Download the new `web-scanner-assets.tar.zst` and unpack it somewhere safe.
2. Compare `vendor/onnxruntime-web/*` with the same version of the
   `onnxruntime-web` package on npm. They must be identical.
3. Compare the model hashes with `collector_vision/data/model_registry.json`.
4. Put the new `size` and `sha256` in `assets.bundle.json`.

The current pin was checked this way on 2026-12-27.

## What is still trusted

- **The card catalog is live.** The scanner reads it from HanClinto's
  CollectorVisionCatalog site on each start. It is data, not code, and names are
  shown as plain text, but a bad catalog could misidentify cards. `?catalog=v1`
  uses the older catalog in the pinned bundle instead.
- **Tournament data** comes from DarylNo/CardScanner. It is size-limited, checked
  and trimmed. All seven formats, at least 500 cards and 200 decks in each, and
  an age of at most 21 days are required before it can support a purge.
- **Shared storage:** every site under the same `username.github.io` can read
  this app's saved data. Use a custom domain if that matters.

## Mana Pool prices

Mana Pool's terms forbid automated download, storage or distribution of its
content without written consent, so nothing here publishes its prices. With
consent, `node scripts/playable/build-manapool.mjs --i-have-permission` makes
local files that only the local server uses. Prices older than 7 days are
ignored, and Scryfall is used instead.
