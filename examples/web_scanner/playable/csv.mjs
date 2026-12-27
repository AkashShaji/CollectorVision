import { FORMAT_NAMES } from "./rules.mjs?v=__BUILD_ID__";

const HEADER = [
  "name", "set_code", "set_name", "collector_number", "finish", "count", "price_usd", "price_source",
  "edhrec_rank", "rarity", "verdict", "main_reason", "all_keep_reasons", "best_format", "best_format_share_pct",
  "scryfall_id",
];

/** Quote a value.  Text a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(value) {
  let text = String(value ?? "");
  if (typeof value === "string" && /^\s*[=+\-@]|^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function buildCsv(ledger, records) {
  const rows = [HEADER];
  for (const record of records) {
    const card = ledger.cards.get(record.cardId);
    const result = ledger.resultFor(record);
    rows.push([
      card?.name ?? record.name, card?.set ?? "", card?.setName ?? "", card?.collectorNumber ?? "",
      record.finish, record.count, result.price ?? "", result.priceSource ?? "",
      card?.edhrecRank ?? "", card?.rarity ?? "", result.verdict, `${result.ruleId}: ${result.reason}`,
      result.keepReasons.map(({ ruleId, label }) => `${ruleId}: ${label}`).join("; "),
      result.share ? FORMAT_NAMES[result.share.format] : "", result.share ? result.share.bp / 100 : "",
      record.cardId,
    ]);
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

export function buildText(ledger, records) {
  return records.map((record) => {
    const card = ledger.cards.get(record.cardId);
    const printing = card ? ` — ${card.setName} (${card.set.toUpperCase()}) #${card.collectorNumber}` : "";
    const finish = record.finish === "nonfoil" ? "" : ` [${record.finish}]`;
    return `${record.count}x ${card?.name ?? record.name}${printing}${finish}: ${ledger.resultFor(record).verdict}`;
  }).join("\n");
}
