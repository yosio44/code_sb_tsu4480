/**
 * Read/write helpers for this tool's own "combined ledger" CSV format,
 * i.e. the file produced by `buildLedgerCsv` / the "全データCSVをダウンロード"
 * button / `tools/kakeibo/cli.js combine`.
 *
 * Unlike a raw MoneyForward ME export, this format also carries the
 * person mark (負担者 column), so re-importing this single file restores
 * both the transaction ledger and the marks in one step.
 */
import { parseCsvRows } from "./csv.js";
import { PERSON_LABELS_JA, PERSON_LABEL_TO_KEY } from "./aggregate.js";
import { REVIEW_STATUS, REVIEW_STATUS_LABELS, normalizeReviewStatus } from "./reviewCandidates.js";

/** Columns written by every version of this export, including files from before review status existed. */
export const LEDGER_BASE_HEADER = [
  "ID",
  "日付",
  "内容",
  "金額（円）",
  "保有金融機関",
  "大項目",
  "中項目",
  "メモ",
  "振替",
  "計算対象",
  "元ファイル",
  "負担者",
];

/**
 * Optional columns appended after the base header.
 * 確認ステータス / 確認メモ travel with each transaction.
 * 行種別 is empty for a transaction and "見直し" for a virtual review row
 * (a frequent-group status, or a "regular income is missing" row) that has
 * no MoneyForward transaction of its own.
 */
export const LEDGER_REVIEW_COLUMNS = ["確認ステータス", "確認メモ", "行種別"];

export const LEDGER_REVIEW_KIND = "見直し";

/** Header written by the current exporter. Older files may omit the review columns. */
export const LEDGER_HEADER = [...LEDGER_BASE_HEADER, ...LEDGER_REVIEW_COLUMNS];

/**
 * True for this tool's ledger export. The original 12-column header and the
 * current header (review columns added at the end, in order) both match.
 * A raw MoneyForward export does not.
 */
export function isLedgerCsvHeader(headerRow) {
  if (!Array.isArray(headerRow) || headerRow.length < LEDGER_BASE_HEADER.length) return false;
  if (!LEDGER_BASE_HEADER.every((col, i) => headerRow[i] === col)) return false;
  const extra = headerRow.slice(LEDGER_BASE_HEADER.length);
  if (extra.length > LEDGER_REVIEW_COLUMNS.length) return false;
  return extra.every((col, i) => col === LEDGER_REVIEW_COLUMNS[i]);
}

function csvEscape(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function reviewCells(record) {
  if (!record) return ["", "", ""];
  const status = record.status && record.status !== REVIEW_STATUS.UNCHECKED ? REVIEW_STATUS_LABELS[record.status] || "" : "";
  const memo = record.memo || "";
  if (!status && !memo) return ["", "", ""];
  return [status, memo, ""];
}

function reviewHasContent(record) {
  if (!record) return false;
  const status = record.status && record.status !== REVIEW_STATUS.UNCHECKED ? record.status : "";
  return Boolean(status || record.memo);
}

/**
 * @param {object[]} transactions
 * @param {Record<string, string>} marks - transaction id -> person key
 * @param {Record<string, {status?: string, memo?: string}>} [reviews]
 *   transaction id or virtual review key -> confirmation status and memo
 * @returns {string} CSV text (UTF-8 with BOM, CRLF line endings, ready to download/save)
 */
export function buildLedgerCsv(transactions, marks = {}, reviews = {}) {
  const lines = [LEDGER_HEADER.map(csvEscape).join(",")];
  const txIds = new Set();
  for (const tx of transactions) {
    txIds.add(tx.id);
    const mark = marks[tx.id];
    const markLabel = mark ? PERSON_LABELS_JA[mark] || "" : "";
    const [status, memo] = reviewCells(reviews[tx.id]);
    lines.push(
      [
        tx.id,
        tx.date,
        tx.content,
        tx.amount,
        tx.institution,
        tx.majorCategory,
        tx.minorCategory,
        tx.memo,
        tx.isTransfer ? "1" : "0",
        tx.isCalcTarget ? "1" : "0",
        tx.sourceLabel,
        markLabel,
        status,
        memo,
        "",
      ]
        .map(csvEscape)
        .join(",")
    );
  }

  const extraKeys = Object.keys(reviews)
    .filter((key) => !txIds.has(key) && reviewHasContent(reviews[key]))
    .sort();
  for (const key of extraKeys) {
    const record = reviews[key];
    const status =
      record.status && record.status !== REVIEW_STATUS.UNCHECKED ? REVIEW_STATUS_LABELS[record.status] || "" : "";
    const monthMatch = String(key).match(/\d{4}-\d{2}/);
    const date = monthMatch ? `${monthMatch[0]}-01` : "1970-01-01";
    lines.push(
      [key, date, "", 0, "", "", "", "", "0", "0", "", "", status, record.memo || "", LEDGER_REVIEW_KIND]
        .map(csvEscape)
        .join(",")
    );
  }

  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

function cell(row, index) {
  if (index < 0) return "";
  return row[index] ?? "";
}

/**
 * Parse a previously exported ledger CSV back into transactions + marks +
 * review status. Columns are looked up by name. A file exported before
 * review columns existed still parses; its `reviews` map is empty.
 * Rows with 行種別 = 見直し are status records, not transactions.
 *
 * @param {string} csvText
 * @param {string} [sourceLabelFallback]
 * @returns {{ transactions: object[], marks: Record<string, string>, reviews: Record<string, {status: string, memo: string}> }}
 */
export function parseLedgerCsv(csvText, sourceLabelFallback = "") {
  const rows = parseCsvRows(csvText.replace(/^\uFEFF/, ""));
  if (rows.length === 0) {
    return { transactions: [], marks: {}, reviews: {} };
  }

  const [header, ...body] = rows;
  const idx = (name) => header.indexOf(name);
  const statusIdx = idx("確認ステータス");
  const reviewMemoIdx = idx("確認メモ");
  const kindIdx = idx("行種別");

  const transactions = [];
  const marks = {};
  const reviews = {};

  const readReview = (id, row) => {
    const status = normalizeReviewStatus(cell(row, statusIdx));
    const memo = cell(row, reviewMemoIdx);
    if (!status && !memo) return;
    reviews[id] = { status: status || REVIEW_STATUS.UNCHECKED, memo };
  };

  for (const row of body) {
    const id = cell(row, idx("ID"));
    const date = cell(row, idx("日付"));
    if (!id || !date) continue;

    const kind = cell(row, kindIdx).trim();
    if (kind === LEDGER_REVIEW_KIND) {
      readReview(id, row);
      continue;
    }

    transactions.push({
      id,
      date,
      month: date.slice(0, 7),
      content: cell(row, idx("内容")),
      amount: Number(cell(row, idx("金額（円）"))),
      institution: cell(row, idx("保有金融機関")),
      majorCategory: cell(row, idx("大項目")),
      minorCategory: cell(row, idx("中項目")),
      memo: cell(row, idx("メモ")),
      isTransfer: cell(row, idx("振替")) === "1",
      isCalcTarget: cell(row, idx("計算対象")) === "1",
      sourceLabel: cell(row, idx("元ファイル")) || sourceLabelFallback,
    });

    const personKey = PERSON_LABEL_TO_KEY[cell(row, idx("負担者")).trim()];
    if (personKey) marks[id] = personKey;
    readReview(id, row);
  }

  return { transactions, marks, reviews };
}
