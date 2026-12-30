// Everything the user sees of the playable-card rules: the verdict banner, the
// scan list and the settings panel.  All text goes in as text nodes, never as
// HTML, because card names come from outside sources.

import { cardLinks } from "./card-facts.mjs?v=__BUILD_ID__";
import { buildCsv, buildText } from "./csv.mjs?v=__BUILD_ID__";
import { calibrationTable, formatRank, formatUsd, REASON_TAGS } from "./rules.mjs?v=__BUILD_ID__";
import {
  DEFAULT_SETTINGS, parseSettingsJson, RARITIES, SOUND_IDS, validateSettings, VERDICTS,
} from "./settings.mjs?v=__BUILD_ID__";

const PAGE_SIZE = 50;
const VERDICT_ICONS = { keep: "✓", review: "?", purge: "✕", pending: "…" };
const SOUND_NAMES = {
  coin: "Coin", "pickup-mid": "Pickup", "pickup-high": "Big pickup", jackpot: "Jackpot", "soft-up": "Soft rise",
  "double-beep": "Double beep", "low-thud": "Low thud", chime: "Chime", none: "Silent",
};
const PRICE_SOURCE_NAMES = {
  scryfall: "Scryfall", manapool: "Mana Pool", lower: "Lower of the two", higher: "Higher of the two",
};
const FIELD_NAMES = {
  keepPrice: "Keep price", purgeRank: "Purge rank", newCardDays: "New card days", tournamentKeepPct: "Tournament share",
};
const readable = (errors) => errors.map((text) => text.replace(/^\w+/, (key) => FIELD_NAMES[key] ?? key)).join(". ");
const CALIBRATION_CUTOFFS = [5000, 10000, 15000, 20000, 25000, 30000];

/** h("button", { class: "x", onclick }, "text", child) */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "value" || key === "checked" || key === "selected") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

const button = (label, onclick, props = {}) => h("button", { type: "button", class: "pill", onclick, ...props }, label);
const capitalize = (text) => text[0].toUpperCase() + text.slice(1);

function select(options, value, onchange, props = {}) {
  const el = h("select", { ...props, onchange: () => onchange(el.value) },
    options.map(([id, label]) => h("option", { value: id }, label)));
  el.value = value;
  return el;
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function createUi(app) {
  const byId = (id) => document.getElementById(id);
  const elements = {
    banner: byId("verdict-banner"), notices: byId("playable-notices"), filters: byId("playable-filters"),
    list: byId("scan-list"), more: byId("scan-list-more"), count: byId("scan-count"), total: byId("ledger-total"),
    menu: byId("count-dropdown"), settings: byId("playable-settings"),
  };
  const view = { filter: {}, shown: PAGE_SIZE, openKey: null };
  let renderQueued = false;

  function render() {
    if (renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      renderBanner();
      renderList();
      settingsPanel.refresh();
    });
  }

  // ---- shared pieces -----------------------------------------------------

  function reasonTags(result) {
    return h("p", { class: "tags" }, result.keepReasons.map(({ ruleId, label }, i) => h(
      "span", { class: i === 0 ? "tag tag--main" : "tag" }, h("b", {}, REASON_TAGS[ruleId]), ` ${label}`,
    )));
  }

  function factsLine(card, result) {
    if (!card) return "";
    const parts = [
      `${card.setName} (${card.set.toUpperCase()}) #${card.collectorNumber}`,
      capitalize(card.rarity),
      result.price === null ? "no price" : formatUsd(result.price),
      card.edhrecRank === null ? "unranked" : `EDHREC ${formatRank(card.edhrecRank)}`,
    ];
    if (result.finish !== "nonfoil") parts.unshift(result.finish.toUpperCase());
    if (!app.ledger.isFresh(card)) parts.push(`data from ${new Date(card.fetchedAt).toLocaleDateString()}`);
    return parts.join(" · ");
  }

  function linksLine(card) {
    if (!card) return null;
    return h("p", { class: "card-links" }, cardLinks(card).map(([site, href]) => h("a", {
      href, target: "_blank", rel: "noopener noreferrer", "aria-label": `${card.name} on ${site} (opens in a new tab)`,
    }, `${site} ↗`)));
  }

  /** Finish, printing and override controls.  copies: how many copies a change moves. */
  function cardControls(record, copies) {
    const card = app.ledger.cards.get(record.cardId);
    if (!card) return h("div", { class: "controls" }, button("Retry lookup", () => app.retry(record.key)));
    const finishes = [...new Set([...card.finishes, record.finish])];
    return h("div", { class: "controls" },
      h("label", {}, "Finish ", select(finishes.map((id) => [id, capitalize(id)]), record.finish,
        (finish) => app.reassign(record.key, { cardId: record.cardId, finish, copies }))),
      h("label", {}, "Always ", select(
        [["", "Follow rules"], ...VERDICTS.map((id) => [id, capitalize(id)])],
        app.ledger.overrides.get(card.oracleId) ?? "",
        (verdict) => app.setOverride(record.key, verdict || null),
      )),
      button("Wrong printing?", () => openPrintingPicker(record, copies)));
  }

  // ---- banner ------------------------------------------------------------

  function renderBanner() {
    const { banner, settings } = app;
    const foil = button(settings.foilMode ? "Foil mode ON" : "Foil mode off",
      () => app.updateSettings({ foilMode: !app.settings.foilMode }),
      { "aria-pressed": String(settings.foilMode), class: settings.foilMode ? "pill pill--on" : "pill" });
    const undo = button("Undo", () => app.undo());
    const record = banner.entry && !banner.entry.undone ? app.ledger.scans.get(banner.entry.key) : null;

    if (banner.calibrate) {
      const { card } = banner.calibrate;
      setBanner("idle", [
        h("p", { class: "verdict__name" }, card.name),
        h("p", { class: "verdict__facts" }, `${card.setName} (${card.set.toUpperCase()}). What would you do with it?`),
        h("div", { class: "verdict__actions" },
          button("I would keep it", () => app.label("keep"), { class: "pill pill--big" }),
          button("I would purge it", () => app.label("purge"), { class: "pill pill--big" })),
      ]);
      return;
    }
    if (!record) {
      setBanner("idle", [
        h("p", { class: "verdict__message" }, banner.message ?? "Scan a card to see its verdict"),
        app.calibrating ? null : h("div", { class: "verdict__actions" }, foil, undo),
      ]);
      return;
    }

    const card = app.ledger.cards.get(record.cardId);
    const result = app.ledger.resultFor(record);
    const verdict = banner.phase === "pending" ? "pending" : result.verdict;
    setBanner(verdict, [
      h("p", { class: "verdict__word" },
        h("span", { "aria-hidden": "true" }, VERDICT_ICONS[verdict]), " ",
        verdict === "pending" ? "CHECKING" : verdict.toUpperCase()),
      h("p", { class: "verdict__name" }, card?.name ?? (record.name || "Unknown card"),
        record.count > 1 ? h("span", { class: "count-badge" }, `${record.count}x`) : null),
      h("p", { class: "verdict__facts" }, factsLine(card, result)),
      linksLine(card),
      verdict === "keep" ? reasonTags(result)
        : verdict === "pending" ? null : h("p", { class: "verdict__reason" }, result.reason),
      h("div", { class: "verdict__actions" }, undo, button("+1 copy", () => app.addCopy(record.key)), foil),
      verdict === "pending" ? null : cardControls(record, 1),
    ]);
  }

  function setBanner(verdict, children) {
    elements.banner.dataset.verdict = verdict;
    elements.banner.replaceChildren(...children.filter(Boolean));
  }

  // ---- list --------------------------------------------------------------

  function renderList() {
    const { totals, rows } = app.ledger.summary(view.filter);
    elements.count.textContent = `${totals.all.copies} ${totals.all.copies === 1 ? "card" : "cards"}`;
    elements.total.textContent = formatUsd(totals.all.value);
    elements.notices.replaceChildren(...[
      app.status.storage,
      app.settings.tournamentKeepPct !== null && app.ledger.playProblem && app.status.playData !== "Loading…"
        ? app.status.playData : null,
      app.settings.priceSource !== "scryfall" && app.manaPool.problem ? app.status.manaPool : null,
    ].filter(Boolean).map((text) => h("p", { class: "notice" }, text)));
    renderFilters(totals);

    const visible = rows.slice(0, view.shown);
    elements.list.replaceChildren(...(visible.length ? visible.map(renderRow) : [
      h("li", { class: "scan-card" },
        h("p", { class: "scan-card__title" }, totals.all.copies ? "Nothing matches this filter" : "No cards yet"),
        h("p", { class: "scan-card__meta" }, totals.all.copies ? "Tap All to see every card." : "Confirmed scans will appear here.")),
    ]));
    elements.more.hidden = rows.length <= view.shown;
    elements.more.textContent = `Show more (${rows.length - visible.length} left)`;
    app.checkVisible(visible);
  }

  function renderFilters(totals) {
    const chip = (label, bucket, filter) => {
      const active = JSON.stringify(filter) === JSON.stringify(view.filter);
      return button(`${label} ${bucket.copies} · ${formatUsd(bucket.value)}`, () => {
        view.filter = active ? {} : filter;
        view.shown = PAGE_SIZE;
        render();
      }, { class: active ? "chip chip--on" : "chip", "aria-pressed": String(active) });
    };
    if (!totals.all.copies) {
      elements.filters.replaceChildren();
      return;
    }
    elements.filters.replaceChildren(
      chip("All", totals.all, {}),
      ...VERDICTS.filter((id) => totals.verdicts[id])
        .map((id) => chip(`${VERDICT_ICONS[id]} ${capitalize(id)}`, totals.verdicts[id], { verdict: id })),
      ...(totals.flagged.copies ? [chip("⚠ Check pile", totals.flagged, { flagged: true })] : []),
      ...Object.keys(REASON_TAGS).filter((id) => totals.reasons[id])
        .map((id) => chip(REASON_TAGS[id], totals.reasons[id], { reason: id })),
    );
  }

  function renderRow(record) {
    const card = app.ledger.cards.get(record.cardId);
    const result = app.ledger.resultFor(record);
    const flag = app.ledger.flagFor(record);
    const open = view.openKey === record.key;
    const heard = record.announcedVerdict?.toUpperCase();
    return h("li", { class: "scan-card", "data-verdict": result.verdict },
      h("div", { class: "scan-card__top" },
        h("div", {},
          h("p", { class: "scan-card__title" },
            h("span", { class: "scan-card__verdict" }, `${VERDICT_ICONS[result.verdict]} ${result.verdict.toUpperCase()}`),
            " ", card?.name ?? (record.name || "Unknown card")),
          h("p", { class: "scan-card__meta" }, factsLine(card, result) || result.reason),
          linksLine(card)),
        h("div", { class: "scan-card__right" },
          h("span", { class: "count-badge" }, `${record.count}x`),
          button(open ? "Close" : "Edit", () => {
            view.openKey = open ? null : record.key;
            render();
          }, { "aria-expanded": String(open), "aria-label": `${open ? "Close" : "Edit"} ${card?.name ?? record.name}` }))),
      result.verdict === "keep" ? reasonTags(result) : card ? h("p", { class: "scan-card__reason" }, result.reason) : null,
      flag ? h("p", { class: "notice" },
        flag === "unheard"
          ? "The answer came after the next card was scanned, so no sound played. "
          : record.mixed
            ? `Copies of this card got different verdicts. It is now ${result.verdict.toUpperCase()}. `
            : `You heard ${heard}. It is now ${result.verdict.toUpperCase()}. `,
        button("Pile is right", () => app.acknowledge(record.key))) : null,
      open ? h("div", {},
        h("div", { class: "verdict__actions" },
          button("+1", () => app.addCopy(record.key)),
          button("−1", () => app.removeCopy(record.key))),
        cardControls(record, Infinity)) : null);
  }

  elements.more.addEventListener("click", () => {
    view.shown += PAGE_SIZE * 2;
    render();
  });

  // ---- printing picker ---------------------------------------------------

  const picker = h("dialog", { class: "picker", "aria-label": "Choose the printing" });
  document.body.append(picker);

  async function openPrintingPicker(record, copies) {
    const close = button("Close", () => picker.close());
    picker.replaceChildren(h("h2", {}, "Which printing is it?"), h("p", { class: "capture-hint" }, "Loading printings…"), close);
    picker.showModal();
    try {
      const printings = await app.printingsOf(record.cardId);
      const rows = printings.map((card) => h("li", {}, button(
        `${card.setName} (${card.set.toUpperCase()}) #${card.collectorNumber} · ${capitalize(card.rarity)} · ${
          [["", card.prices.usd], ["foil ", card.prices.usdFoil], ["etched ", card.prices.usdEtched]]
            .filter(([, price]) => price !== null).map(([label, price]) => label + formatUsd(price)).join(", ") || "no price"}`,
        () => {
          picker.close();
          app.usePrinting(card);
          const finish = card.finishes.includes(record.finish) ? record.finish : card.finishes[0];
          app.reassign(record.key, { cardId: card.cardId, finish, copies });
        },
        { class: card.cardId === record.cardId ? "picker__row picker__row--current" : "picker__row", disabled: card.cardId === record.cardId },
      )));
      picker.replaceChildren(
        h("h2", {}, "Which printing is it?"),
        h("p", { class: "capture-hint" }, "Match the set code and collector number at the bottom of the card."),
        h("ul", { class: "picker__list" }, rows), close,
      );
    } catch (error) {
      picker.replaceChildren(h("h2", {}, "Printings could not be loaded"), h("p", { class: "capture-hint" }, error.message), close);
    }
  }

  // ---- count menu --------------------------------------------------------

  const closeMenu = () => {
    elements.menu.hidden = true;
    elements.count.setAttribute("aria-expanded", "false");
  };
  elements.count.addEventListener("click", (event) => {
    event.stopPropagation();
    elements.menu.hidden = !elements.menu.hidden;
    elements.count.setAttribute("aria-expanded", String(!elements.menu.hidden));
  });
  document.addEventListener("click", closeMenu);
  const allRows = () => app.ledger.summary().rows;
  byId("copy-list").addEventListener("click", () => navigator.clipboard.writeText(buildText(app.ledger, allRows())));
  byId("download-csv").addEventListener("click", () => {
    // The BOM makes Excel read accented names correctly.
    download("playable-scans.csv", `\ufeff${buildCsv(app.ledger, allRows())}`, "text/csv;charset=utf-8");
  });
  byId("clear-list").addEventListener("click", () => {
    const { copies } = app.ledger.summary().totals.all;
    if (copies && confirm(`Clear all ${copies} ${copies === 1 ? "card" : "cards"}? This cannot be undone.`)) app.clear();
  });

  const settingsPanel = createSettingsPanel(app, elements.settings);
  return { render };
}

// ---------------------------------------------------------------------------
// Settings panel
// ---------------------------------------------------------------------------

function createSettingsPanel(app, root) {
  const impact = h("p", { class: "impact", role: "status" });
  const error = h("p", { class: "notice", role: "alert", hidden: true });
  const playStatus = h("p", { class: "capture-hint" });
  const manaStatus = h("p", { class: "capture-hint" });
  const calibration = h("div");

  /** rebuild: redraw the panel, for changes that add, remove or reorder rows. */
  function commit(patch, { rebuild = false } = {}) {
    const errors = app.updateSettings(patch);
    error.hidden = errors.length === 0;
    error.textContent = readable(errors);
    impact.textContent = "";
    if (errors.length || rebuild) build();
  }

  /** How many scanned cards a value would change, before it is applied. */
  function preview(patch) {
    const { settings, errors } = validateSettings({ ...app.settings, ...patch });
    if (!settings) {
      impact.textContent = readable(errors);
      return;
    }
    const { copies, changes } = app.ledger.impact(settings);
    impact.textContent = copies
      ? `Would change ${copies} scanned ${copies === 1 ? "card" : "cards"}: ${[...changes].map(([label, n]) => `${n} ${label}`).join(", ")}`
      : "Would not change any scanned card";
  }

  const row = (label, ...controls) => h("label", { class: "field" }, h("span", {}, label), ...controls);

  function numberField(label, value, toPatch, props = {}) {
    const input = h("input", {
      type: "number", inputmode: "decimal", ...props, value: value ?? "",
      oninput: () => preview(toPatch(input.valueAsNumber)),
      onchange: () => commit(toPatch(input.valueAsNumber)),
    });
    return row(label, input);
  }

  function checkbox(label, checked, toPatch, options) {
    const input = h("input", { type: "checkbox", checked, onchange: () => commit(toPatch(input.checked), options) });
    return row(label, input);
  }

  function soundSelect(value, onchange, label) {
    const el = select(SOUND_IDS.map((id) => [id, SOUND_NAMES[id]]), value, onchange, { "aria-label": label });
    return h("span", { class: "sound-pick" }, el,
      button("▶", () => app.sounds.play(el.value, { preview: true }), { "aria-label": `Play ${label}` }));
  }

  function build() {
    const s = app.settings;
    const sound = (patch) => ({ sound: { ...app.settings.sound, ...patch } });
    const setTier = (index, patch) => commit(sound({
      priceTiers: app.settings.sound.priceTiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)),
    }), { rebuild: true });

    root.replaceChildren(...[
      h("header", { class: "panel-header" }, h("div", {}, h("p", { class: "section-kicker" }, "Keep, review, purge"), h("h2", {}, "Playable rules"))),
      error,
      numberField("Keep at this price or more ($)", s.keepPrice, (keepPrice) => ({ keepPrice }), { min: 0, step: 0.05 }),
      numberField("Purge at this EDHREC rank or worse", s.purgeRank, (purgeRank) => ({ purgeRank }), { min: 1, step: 500 }),
      h("fieldset", { class: "field-group" }, h("legend", {}, "Always keep"), RARITIES.map((rarity) => checkbox(
        capitalize(rarity), s.keepRarities[rarity],
        (on) => ({ keepRarities: { ...app.settings.keepRarities, [rarity]: on } }),
      ))),
      checkbox("Keep tournament cards", s.tournamentKeepPct !== null,
        (on) => ({ tournamentKeepPct: on ? DEFAULT_SETTINGS.tournamentKeepPct : null }), { rebuild: true }),
      s.tournamentKeepPct === null ? "" : numberField("Played in at least this % of decks in one format", s.tournamentKeepPct,
        (tournamentKeepPct) => ({ tournamentKeepPct }), { min: 0.01, max: 100, step: 0.25 }),
      playStatus,
      row("Basic lands", select(VERDICTS.map((id) => [id, capitalize(id)]), s.basicLands, (basicLands) => commit({ basicLands }))),
      numberField("Review new cards for this many days", s.newCardDays, (newCardDays) => ({ newCardDays }), { min: 0, step: 10 }),
      checkbox("Send legends to review instead of purge", s.reviewLegends, (reviewLegends) => ({ reviewLegends })),
      checkbox("Check for a more valuable printing before a purge", s.checkPrintings, (checkPrintings) => ({ checkPrintings })),
      row("Prices from", select(Object.entries(PRICE_SOURCE_NAMES), s.priceSource, (priceSource) => commit({ priceSource }))),
      manaStatus,
      impact,

      h("h3", {}, "Sounds"),
      checkbox("Play sounds", s.sound.enabled, (enabled) => sound({ enabled })),
      volumeField(s.sound.volume, (volume) => commit(sound({ volume }))),
      checkbox("Extra beep when a card is recognised", s.sound.confirmBeep, (confirmBeep) => sound({ confirmBeep })),
      h("p", { class: "capture-hint" }, "Kept cards play the highest price step they reach. Other cards play the sound for their verdict."),
      s.sound.priceTiers.map((tier, i) => {
        const min = h("input", {
          type: "number", min: 0, step: 0.5, value: tier.min, "aria-label": "Price step starts at",
          onchange: () => setTier(i, { min: min.valueAsNumber }),
        });
        return h("div", { class: "field" }, h("span", {}, "From $", min),
          soundSelect(tier.sound, (id) => setTier(i, { sound: id }), `sound from $${tier.min}`),
          button("✕", () => commit(sound({ priceTiers: app.settings.sound.priceTiers.filter((_, j) => j !== i) }), { rebuild: true }), { "aria-label": `Remove the $${tier.min} step` }));
      }),
      button("Add price step", () => {
        const tiers = app.settings.sound.priceTiers;
        commit(sound({ priceTiers: [...tiers, { min: tiers.length ? tiers.at(-1).min * 2 || 1 : 1, sound: "chime" }] }), { rebuild: true });
      }),
      VERDICTS.map((id) => h("div", { class: "field" }, h("span", {}, id === "keep" ? "Keep, below the first step" : capitalize(id)),
        soundSelect(s.sound.verdicts[id], (value) => commit(sound({ verdicts: { ...app.settings.sound.verdicts, [id]: value } })), `${id} sound`))),

      h("h3", {}, "Calibration"),
      calibration,

      h("h3", {}, "Back up settings"),
      h("div", { class: "verdict__actions" },
        button("Export", () => download("playable-settings.json", JSON.stringify(app.settings, null, 2), "application/json")),
        button("Import", importFile),
        button("Reset to defaults", () => {
          if (confirm("Reset all playable rules and sounds to their defaults?")) commit(structuredClone(DEFAULT_SETTINGS), { rebuild: true });
        })),
    ].flat());
    buildCalibration();
  }

  function volumeField(value, onchange) {
    const input = h("input", { type: "range", min: 0, max: 1, step: 0.05, value, onchange: () => onchange(input.valueAsNumber) });
    return row("Volume", input);
  }

  function importFile() {
    const input = h("input", {
      type: "file", accept: "application/json,.json",
      onchange: async () => {
        const file = input.files[0];
        if (!file) return;
        const { settings, errors } = file.size > 100000
          ? { settings: null, errors: ["the file is too large"] } : parseSettingsJson(await file.text());
        if (settings) {
          commit(settings, { rebuild: true });
        } else {
          error.hidden = false;
          error.textContent = `Import refused, nothing was changed: ${errors.join("; ")}`;
        }
      },
    });
    input.click();
  }

  function buildCalibration() {
    const labels = [...app.ledger.labels.values()];
    const cutoffs = [...new Set([...CALIBRATION_CUTOFFS, app.settings.purgeRank])].sort((a, b) => a - b);
    const table = labels.length ? h("table", { class: "calibration" },
      h("thead", {}, h("tr", {}, ["Rank cutoff", "Agrees", "Purges one you keep", "Keeps one you purge", "Review"].map((t) => h("th", {}, t)))),
      h("tbody", {}, calibrationTable(labels, app.settings, cutoffs, {
        now: Date.now(), playShareFor: (id) => app.ledger.playShareFor(id),
      }).map((r) => h("tr", { class: r.cutoff === app.settings.purgeRank ? "calibration__current" : null },
        [r.cutoff.toLocaleString("en-US"), `${Math.round((r.agree / r.total) * 100)}%`, r.wrongPurge, r.wrongKeep, r.review].map((v) => h("td", {}, String(v))))))) : "";
    calibration.replaceChildren(
      h("p", { class: "capture-hint" }, "Scan about 100 cheap cards and say what you would do with each. The verdict stays hidden, and these scans are not added to your list. The table then shows which rank cutoff matches you best."),
      h("div", { class: "verdict__actions" },
        button(app.calibrating ? "Stop calibrating" : "Start calibrating", () => app.setCalibrating(!app.calibrating),
          { class: app.calibrating ? "pill pill--on" : "pill" }),
        labels.length ? button(`Delete ${labels.length} labels`, () => {
          if (!confirm(`Delete ${labels.length} calibration labels?`)) return;
          app.ledger.clearLabels();
          buildCalibration();
        }) : ""),
      table,
    );
  }

  build();
  let calibrationState = "";
  return {
    refresh() {
      playStatus.textContent = app.settings.tournamentKeepPct === null ? "" : app.status.playData;
      manaStatus.textContent = app.status.manaPool ?? "";
      const state = `${app.calibrating} ${app.ledger.labels.size} ${app.status.playData}`;
      if (state !== calibrationState) {
        calibrationState = state;
        buildCalibration();
      }
    },
  };
}
