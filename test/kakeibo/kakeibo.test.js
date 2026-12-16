import { test } from "node:test";
import assert from "node:assert/strict";

import { parseCsvRows } from "../../src/kakeibo/csv.js";
import { parseMoneyForwardCsv } from "../../src/kakeibo/parseMoneyForwardCsv.js";
import { combineTransactions } from "../../src/kakeibo/combineTransactions.js";
import {
  summarizeByMonthAndPerson,
  isExpenseEligible,
  isIncomeEligible,
  PERSON_ME,
  PERSON_SPOUSE,
  PERSON_SHARED,
  PERSON_EXCLUDED,
} from "../../src/kakeibo/aggregate.js";
import { buildLedgerCsv, parseLedgerCsv, isLedgerCsvHeader, LEDGER_BASE_HEADER } from "../../src/kakeibo/ledgerCsv.js";
import { applyMemoOverrides } from "../../src/kakeibo/memoOverrides.js";
import {
  summarizeMonthlyFlows,
  compareYearOverYear,
  burdenShare,
  evaluateBudgets,
  savingsRate,
  BUDGET_WARN_RATIO,
} from "../../src/kakeibo/dashboard.js";
import {
  buildReview,
  buildDiscussCsv,
  collectDiscussItems,
  REASON,
  HINT,
  REVIEW_STATUS,
} from "../../src/kakeibo/reviewCandidates.js";

const HEADER =
  '"計算対象","日付","内容","金額（円）","保有金融機関","大項目","中項目","メモ","振替","ID"';

function sampleCsv(rows) {
  return [HEADER, ...rows].join("\n");
}

test("parseCsvRows handles quoted fields with embedded commas and quotes", () => {
  const text = '"a","b, with comma","c ""quoted"" word"\n"1","2","3"';
  const rows = parseCsvRows(text);
  assert.deepEqual(rows, [
    ["a", "b, with comma", 'c "quoted" word'],
    ["1", "2", "3"],
  ]);
});

test("parseMoneyForwardCsv maps columns, dates and amounts", () => {
  const csv = sampleCsv([
    '"1","2026/01/31","スーパーで買い物","-1234","太郎_カードA","食費","食料品","","0","id-1"',
    '"1","2026/01/05","給与","300000","太郎_銀行A","収入","給与","","0","id-2"',
    '"0","2026/01/10","口座間振替","-50000","太郎_銀行A","収入","振り替え","","1","id-3"',
  ]);

  const txs = parseMoneyForwardCsv(csv, "test-file.csv");
  assert.equal(txs.length, 3);

  const [first, second, third] = txs;
  assert.equal(first.date, "2026-01-31");
  assert.equal(first.month, "2026-01");
  assert.equal(first.amount, -1234);
  assert.equal(first.isTransfer, false);
  assert.equal(first.isCalcTarget, true);
  assert.equal(first.sourceLabel, "test-file.csv");

  assert.equal(second.amount, 300000);
  assert.equal(second.majorCategory, "収入");

  assert.equal(third.isCalcTarget, false);
  assert.equal(third.isTransfer, true);
});

test("parseMoneyForwardCsv captures the memo column and the id (kept for internal use, not display)", () => {
  const csv = sampleCsv([
    '"1","2026/01/31","スーパーで買い物","-1234","太郎_カードA","食費","食料品","来客用のお菓子","0","id-1"',
  ]);
  const [tx] = parseMoneyForwardCsv(csv);
  assert.equal(tx.memo, "来客用のお菓子");
  assert.equal(tx.id, "id-1");
});

test("parseMoneyForwardCsv is tolerant of column reordering", () => {
  const reordered =
    '"ID","日付","金額（円）","内容","振替","計算対象","保有金融機関","大項目","中項目","メモ"\n' +
    '"id-9","2026/02/01","-500","コンビニ","0","1","太郎_カードA","食費","食料品",""';
  const [tx] = parseMoneyForwardCsv(reordered);
  assert.equal(tx.id, "id-9");
  assert.equal(tx.amount, -500);
  assert.equal(tx.content, "コンビニ");
});

test("combineTransactions dedupes by id and sorts by date", () => {
  const jan = parseMoneyForwardCsv(
    sampleCsv([
      '"1","2026/01/20","B","-200","太郎_カードA","食費","食料品","","0","id-b"',
      '"1","2026/01/01","A","-100","太郎_カードA","食費","食料品","","0","id-a"',
    ])
  );
  const feb = parseMoneyForwardCsv(
    sampleCsv([
      // id-b re-appears (simulating an overlapping re-export) and must be dropped.
      '"1","2026/01/20","B","-200","太郎_カードA","食費","食料品","","0","id-b"',
      '"1","2026/02/01","C","-300","太郎_カードA","食費","食料品","","0","id-c"',
    ])
  );

  const { transactions, duplicateCount } = combineTransactions([jan, feb]);
  assert.equal(duplicateCount, 1);
  assert.deepEqual(
    transactions.map((t) => t.id),
    ["id-a", "id-b", "id-c"]
  );
});

test("isExpenseEligible excludes income, transfers and calc-excluded rows", () => {
  const [expense, income, transfer, excluded] = parseMoneyForwardCsv(
    sampleCsv([
      '"1","2026/01/01","支出","-1000","太郎_カードA","食費","食料品","","0","id-1"',
      '"1","2026/01/01","収入","1000","太郎_カードA","収入","給与","","0","id-2"',
      '"1","2026/01/01","振替","-1000","太郎_カードA","収入","振り替え","","1","id-3"',
      '"0","2026/01/01","対象外","-1000","太郎_カードA","食費","食料品","","0","id-4"',
    ])
  );
  assert.equal(isExpenseEligible(expense), true);
  assert.equal(isExpenseEligible(income), false);
  assert.equal(isExpenseEligible(transfer), false);
  assert.equal(isExpenseEligible(excluded), false);
});

test("summarizeByMonthAndPerson aggregates marked expenses per month", () => {
  const txs = parseMoneyForwardCsv(
    sampleCsv([
      '"1","2026/01/10","私の食費","-1000","太郎_カードA","食費","食料品","","0","id-1"',
      '"1","2026/01/20","妻の食費","-2000","花子_カードB","食費","食料品","","0","id-2"',
      '"1","2026/01/25","家賃","-80000","太郎_銀行A","住宅","家賃","","0","id-3"',
      '"1","2026/02/05","私の趣味","-3000","太郎_カードA","趣味・娯楽","","","0","id-4"',
      '"1","2026/02/06","未マークの支出","-500","太郎_カードA","日用品","","","0","id-5"',
      '"1","2026/02/07","給与","250000","太郎_銀行A","収入","給与","","0","id-6"',
    ])
  );

  const marks = {
    "id-1": PERSON_ME,
    "id-2": PERSON_SPOUSE,
    "id-3": PERSON_SHARED,
    "id-4": PERSON_ME,
    // id-5 intentionally left unmarked
  };

  const summary = summarizeByMonthAndPerson(txs, marks);

  assert.deepEqual(summary.months, ["2026-01", "2026-02"]);
  assert.equal(summary.byMonth["2026-01"][PERSON_ME], 1000);
  assert.equal(summary.byMonth["2026-01"][PERSON_SPOUSE], 2000);
  assert.equal(summary.byMonth["2026-01"][PERSON_SHARED], 80000);
  assert.equal(summary.byMonth["2026-02"][PERSON_ME], 3000);

  assert.equal(summary.totals[PERSON_ME], 4000);
  assert.equal(summary.totals[PERSON_SPOUSE], 2000);
  assert.equal(summary.totals[PERSON_SHARED], 80000);

  assert.equal(summary.unmarked.count, 1);
  assert.equal(summary.unmarked.amount, 500);
  assert.equal(summary.unmarked.byMonth["2026-02"], 500);

  // income row (id-6) is excluded from expense aggregation.
  assert.equal(summary.excludedCount, 1);
});

test("summarizeByMonthAndPerson drops 除外-marked expenses from all totals", () => {
  const txs = parseMoneyForwardCsv(
    sampleCsv([
      '"1","2026/01/10","私の食費","-1000","太郎_カードA","食費","食料品","","0","id-1"',
      '"1","2026/01/15","現金引き出し(振替判定されず)","-30000","太郎_銀行A","現金・カード","その他","","0","id-2"',
      '"1","2026/02/01","私の趣味","-500","太郎_カードA","趣味・娯楽","","","0","id-3"',
    ])
  );

  const marks = {
    "id-1": PERSON_ME,
    "id-2": PERSON_EXCLUDED,
    "id-3": PERSON_EXCLUDED,
  };

  const summary = summarizeByMonthAndPerson(txs, marks);

  // The excluded transaction's amount must not show up anywhere in totals.
  assert.equal(summary.totals[PERSON_ME], 1000);
  assert.equal(summary.totals[PERSON_SPOUSE], 0);
  assert.equal(summary.totals[PERSON_SHARED], 0);
  assert.equal(summary.unmarked.count, 0);

  assert.equal(summary.excludedByMark.count, 2);
  assert.equal(summary.excludedByMark.amount, 30500);

  // 2026-02 has only an excluded transaction, but the month must still
  // appear (with zeros) rather than disappearing from the summary.
  assert.deepEqual(summary.months, ["2026-01", "2026-02"]);
  assert.deepEqual(summary.byMonth["2026-02"], { [PERSON_ME]: 0, [PERSON_SPOUSE]: 0, [PERSON_SHARED]: 0 });
});

test("buildLedgerCsv + parseLedgerCsv round-trips transactions, marks, memo and id", () => {
  const txs = parseMoneyForwardCsv(
    sampleCsv([
      '"1","2026/01/10","私の食費","-1000","太郎_カードA","食費","食料品","元々のメモ","0","id-1"',
      '"1","2026/01/20","妻の食費","-2000","花子_カードB","食費","食料品","","0","id-2"',
      '"1","2026/01/25","口座振替","-500","太郎_銀行A","収入","振り替え","","1","id-3"',
    ])
  );
  const marks = { "id-1": PERSON_ME, "id-2": PERSON_SPOUSE, "id-3": PERSON_EXCLUDED };

  // Simulate a memo edit made inside the tool before exporting.
  txs[1].memo = "スーパーでまとめ買い（編集済み）";

  const csv = buildLedgerCsv(txs, marks);
  assert.ok(isLedgerCsvHeader(parseCsvRows(csv.replace(/^\uFEFF/, ""))[0]));
  assert.ok(csv.includes('"夫"'), "ledger CSV should export the current 夫 label");

  const { transactions: restored, marks: restoredMarks } = parseLedgerCsv(csv);
  assert.equal(restored.length, 3);
  assert.deepEqual(
    restored.map((t) => t.id),
    ["id-1", "id-2", "id-3"]
  );
  assert.equal(restored[0].amount, -1000);
  assert.equal(restored[0].date, "2026-01-10");
  assert.equal(restored[0].month, "2026-01");
  assert.equal(restored[2].isTransfer, true);

  // The id column survives the round-trip even though it's never rendered
  // as a visible ledger table column in the UI.
  assert.equal(restored[0].id, "id-1");
  // The original memo and the edited memo both round-trip correctly.
  assert.equal(restored[0].memo, "元々のメモ");
  assert.equal(restored[1].memo, "スーパーでまとめ買い（編集済み）");

  assert.deepEqual(restoredMarks, { "id-1": PERSON_ME, "id-2": PERSON_SPOUSE, "id-3": PERSON_EXCLUDED });
});

test("parseLedgerCsv accepts legacy 私 label as PERSON_ME", () => {
  const txs = parseMoneyForwardCsv(
    sampleCsv(['"1","2026/01/10","食費","-1000","太郎_カードA","食費","食料品","","0","id-1"'])
  );
  const csv = buildLedgerCsv(txs, { "id-1": PERSON_ME }).replace('"夫"', '"私"');
  const { marks } = parseLedgerCsv(csv);
  assert.deepEqual(marks, { "id-1": PERSON_ME });
});

test("isLedgerCsvHeader rejects a raw MoneyForward header", () => {
  const [rawHeader] = parseCsvRows(HEADER);
  assert.equal(isLedgerCsvHeader(rawHeader), false);
});

test("applyMemoOverrides restores edited memos on top of freshly parsed transactions", () => {
  const txs = parseMoneyForwardCsv(
    sampleCsv([
      '"1","2026/01/10","私の食費","-1000","太郎_カードA","食費","食料品","元のメモ","0","id-1"',
      '"1","2026/01/20","妻の食費","-2000","花子_カードB","食費","食料品","","0","id-2"',
    ])
  );

  const overrides = {
    "id-1": "編集済みメモ",
    "id-2": "", // an explicit, deliberate clear must also be respected
    "id-999": "存在しない明細への上書きは無視される",
  };

  const result = applyMemoOverrides(txs, overrides);

  assert.equal(result, txs); // mutates and returns the same array
  assert.equal(txs[0].memo, "編集済みメモ");
  assert.equal(txs[1].memo, "");
});

test("applyMemoOverrides is a no-op when there are no overrides", () => {
  const txs = parseMoneyForwardCsv(
    sampleCsv(['"1","2026/01/10","私の食費","-1000","太郎_カードA","食費","食料品","元のメモ","0","id-1"'])
  );
  applyMemoOverrides(txs, {});
  assert.equal(txs[0].memo, "元のメモ");
});

function tx(partial) {
  const date = partial.date;
  return {
    id: partial.id,
    date,
    month: date.slice(0, 7),
    content: partial.content ?? "明細",
    amount: partial.amount,
    institution: partial.institution ?? "太郎_カードA",
    majorCategory: partial.majorCategory ?? "食費",
    minorCategory: partial.minorCategory ?? "食料品",
    memo: partial.memo ?? "",
    isTransfer: partial.isTransfer ?? false,
    isCalcTarget: partial.isCalcTarget ?? true,
    sourceLabel: "fixture",
  };
}

function idsOf(rows) {
  return rows.map((row) => row.id);
}

test("isIncomeEligible counts calc-target inflows and drops transfers", () => {
  const income = tx({ id: "in", date: "2026-01-01", amount: 1000, content: "給与" });
  const expense = tx({ id: "out", date: "2026-01-01", amount: -1000 });
  const transfer = tx({ id: "tr", date: "2026-01-01", amount: 5000, isTransfer: true, content: "振替" });
  const notTarget = tx({ id: "skip", date: "2026-01-01", amount: 5000, isCalcTarget: false });
  assert.equal(isIncomeEligible(income), true);
  assert.equal(isIncomeEligible(expense), false);
  assert.equal(isIncomeEligible(transfer), false);
  assert.equal(isIncomeEligible(notTarget), false);
});

test("summarizeMonthlyFlows totals income, expense, balance, and savings rate", () => {
  const txs = [
    tx({ id: "me", date: "2026-01-02", amount: -1000, content: "スーパー" }),
    tx({ id: "sp", date: "2026-01-03", amount: -4000, content: "ドラッグストア" }),
    tx({ id: "in", date: "2026-01-04", amount: 10000, content: "給与", majorCategory: "収入", minorCategory: "給与" }),
    tx({ id: "move-in", date: "2026-01-05", amount: 30000, content: "振替入金", isTransfer: true }),
    tx({ id: "skip", date: "2026-01-06", amount: 8000, content: "対象外入金", isCalcTarget: false }),
  ];
  const marks = { me: PERSON_ME, sp: PERSON_SPOUSE, in: PERSON_ME, "move-in": PERSON_ME };

  const all = summarizeMonthlyFlows(txs, marks, "all");
  assert.equal(all.byMonth["2026-01"].expense, 5000);
  assert.equal(all.byMonth["2026-01"].income, 10000);
  assert.equal(all.byMonth["2026-01"].balance, 5000);
  assert.equal(all.byMonth["2026-01"].savingsRate, 0.5);

  const meOnly = summarizeMonthlyFlows(txs, marks, PERSON_ME);
  assert.equal(meOnly.byMonth["2026-01"].expense, 1000);
  assert.equal(meOnly.byMonth["2026-01"].income, 10000);

  const noIncome = summarizeMonthlyFlows(
    [tx({ id: "only", date: "2026-02-01", amount: -1000 })],
    { only: PERSON_ME }
  );
  assert.equal(noIncome.byMonth["2026-02"].income, 0);
  assert.equal(noIncome.byMonth["2026-02"].savingsRate, null);
  assert.equal(savingsRate(0, 1000), null);
  assert.equal(savingsRate(100, 150), -0.5);
});

test("manual 除外 drops the row from both income and expense totals", () => {
  const txs = [
    tx({ id: "in", date: "2026-01-20", amount: 30000, content: "口座へ移動", majorCategory: "収入", minorCategory: "振込" }),
    tx({ id: "out", date: "2026-01-21", amount: -30000, content: "口座から移動", majorCategory: "現金・カード", minorCategory: "その他" }),
    tx({ id: "food", date: "2026-01-22", amount: -1000, content: "スーパー" }),
  ];
  const before = summarizeMonthlyFlows(txs, { in: PERSON_ME, out: PERSON_ME, food: PERSON_ME });
  assert.equal(before.byMonth["2026-01"].income, 30000);
  assert.equal(before.byMonth["2026-01"].expense, 31000);

  const after = summarizeMonthlyFlows(txs, { in: PERSON_EXCLUDED, out: PERSON_EXCLUDED, food: PERSON_ME });
  assert.equal(after.byMonth["2026-01"].income, 0);
  assert.equal(after.byMonth["2026-01"].expense, 1000);
  assert.equal(after.byMonth["2026-01"].balance, -1000);
});

test("year-over-year distinguishes a missing prior year from a 0 yen prior year", () => {
  const txs = [
    tx({ id: "e2025", date: "2025-03-10", amount: -1000, content: "スーパー" }),
    tx({ id: "e2026", date: "2026-03-10", amount: -1500, content: "スーパー" }),
    tx({ id: "i2026", date: "2026-03-25", amount: 500, content: "フリマ", majorCategory: "収入", minorCategory: "臨時" }),
    tx({ id: "e2025b", date: "2025-01-10", amount: -100, content: "スーパー" }),
    tx({ id: "e2026b", date: "2026-01-10", amount: -150, content: "スーパー" }),
  ];
  const summary = summarizeMonthlyFlows(txs, {});

  const income = compareYearOverYear(summary.byMonth, "2026-03", "income");
  assert.equal(income.hasPrior, true);
  assert.equal(income.priorAmount, 0);
  assert.equal(income.currentAmount, 500);
  assert.equal(income.delta, 500);
  assert.equal(income.rate, null);
  assert.equal(income.rateLabel, "前年は0円");
  assert.equal(income.comparisonLabel, null);

  const missing = compareYearOverYear(summary.byMonth, "2025-03", "expense");
  assert.equal(missing.hasPrior, false);
  assert.equal(missing.priorAmount, null);
  assert.equal(missing.rate, null);
  assert.equal(missing.delta, null);
  assert.equal(missing.comparisonLabel, "比較なし");
  assert.equal(missing.rateLabel, "比較なし");

  const expense = compareYearOverYear(summary.byMonth, "2026-01", "expense");
  assert.equal(expense.hasPrior, true);
  assert.equal(expense.priorAmount, 100);
  assert.equal(expense.currentAmount, 150);
  assert.equal(expense.delta, 50);
  assert.equal(expense.rate, 0.5);
  assert.equal(expense.rateLabel, null);

  const balance = compareYearOverYear(
    {
      "2025-04": { income: 100, expense: 100, balance: 0 },
      "2026-04": { income: 100, expense: 50, balance: 50 },
    },
    "2026-04",
    "balance"
  );
  assert.equal(balance.hasPrior, true);
  assert.equal(balance.priorAmount, 0);
  assert.equal(balance.rate, null);
  assert.equal(balance.rateLabel, "前年は0円");
  assert.equal(balance.delta, 50);
});

test("burdenShare reports 夫/妻/共通 ratios and the half-split of 共通", () => {
  const txs = [
    tx({ id: "me", date: "2026-01-02", amount: -100 }),
    tx({ id: "sp", date: "2026-01-03", amount: -300 }),
    tx({ id: "sh", date: "2026-01-04", amount: -600, content: "家賃", majorCategory: "住宅", minorCategory: "家賃" }),
    tx({ id: "ex", date: "2026-01-05", amount: -500, content: "引き出し" }),
    tx({ id: "un", date: "2026-01-06", amount: -50 }),
    tx({ id: "in-me", date: "2026-01-25", amount: 600, content: "給与夫", majorCategory: "収入", minorCategory: "給与" }),
    tx({ id: "in-sp", date: "2026-01-25", amount: 400, content: "給与妻", majorCategory: "収入", minorCategory: "給与" }),
  ];
  const marks = {
    me: PERSON_ME,
    sp: PERSON_SPOUSE,
    sh: PERSON_SHARED,
    ex: PERSON_EXCLUDED,
    "in-me": PERSON_ME,
    "in-sp": PERSON_SPOUSE,
  };
  const share = burdenShare(txs, marks, "2026-01");
  assert.equal(share.expense.total, 1000);
  assert.equal(share.expense.ratio[PERSON_ME], 0.1);
  assert.equal(share.expense.ratio[PERSON_SPOUSE], 0.3);
  assert.equal(share.expense.ratio[PERSON_SHARED], 0.6);
  assert.equal(share.expense.splitHalfRatio[PERSON_ME], 0.4);
  assert.equal(share.expense.splitHalfRatio[PERSON_SPOUSE], 0.6);
  assert.equal(share.unmarkedExpense, 50);
  assert.equal(share.income.ratio[PERSON_ME], 0.6);
  assert.equal(share.income.ratio[PERSON_SPOUSE], 0.4);
  assert.equal(share.income.amounts[PERSON_SHARED], 0);
});

test("evaluateBudgets flags 80% and over, and ignores a 0 yen budget", () => {
  assert.equal(BUDGET_WARN_RATIO, 0.8);
  const txs = [
    tx({ id: "food", date: "2026-01-02", amount: -8000, content: "スーパー", majorCategory: "食費", minorCategory: "食料品" }),
    tx({ id: "trip", date: "2026-01-03", amount: -10000, content: "旅行", majorCategory: "趣味・娯楽", minorCategory: "旅行" }),
    tx({ id: "drop", date: "2026-01-04", amount: -9000, content: "引き出し", majorCategory: "現金・カード", minorCategory: "その他" }),
  ];
  const marks = { food: PERSON_ME, trip: PERSON_SPOUSE, drop: PERSON_EXCLUDED };
  const rows = evaluateBudgets(txs, marks, "2026-01", {
    categories: { 食費: 10000, "趣味・娯楽": 10000, 住居: 0, 空: "" },
    persons: { [PERSON_ME]: 10000, [PERSON_SPOUSE]: 5000 },
  });
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
  assert.equal(byKey["食費"].level, "warn");
  assert.equal(byKey["食費"].ratio, 0.8);
  assert.equal(byKey["趣味・娯楽"].level, "over");
  assert.equal(byKey["住居"], undefined);
  assert.equal(byKey[PERSON_ME].level, "warn");
  assert.equal(byKey[PERSON_ME].amount, 8000);
  assert.equal(byKey[PERSON_SPOUSE].level, "over");
  assert.equal(byKey[PERSON_SPOUSE].amount, 10000);

  const under = evaluateBudgets(
    [tx({ id: "small", date: "2026-01-01", amount: -7999, majorCategory: "食費" })],
    { small: PERSON_ME },
    "2026-01",
    { categories: { 食費: 10000 }, persons: {} }
  );
  assert.equal(under[0].level, "ok");
});

test("recurring rent is left off the review list, including when the monthly total is high", () => {
  const txs = [];
  const marks = {};
  for (const month of ["2025-10", "2025-11", "2025-12", "2026-01"]) {
    const id = `rent-${month}`;
    txs.push(
      tx({
        id,
        date: `${month}-05`,
        content: "サンプルマンション",
        amount: -90000,
        majorCategory: "住宅",
        minorCategory: "家賃",
      })
    );
    marks[id] = PERSON_SHARED;
  }
  txs.push(
    tx({
      id: "appliance",
      date: "2026-01-15",
      content: "家電量販店",
      amount: -18000,
      majorCategory: "日用品",
      minorCategory: "家電",
    })
  );
  marks.appliance = PERSON_ME;

  const review = buildReview(txs, marks, "2026-01");
  const sharedLarge = idsOf(review.expenses[PERSON_SHARED].large);
  assert.equal(sharedLarge.includes("rent-2026-01"), false);
  assert.equal(review.expenses[PERSON_SHARED].frequent.length, 0);
  assert.deepEqual(idsOf(review.expenses[PERSON_ME].large), ["appliance"]);
});

test("frequent small spending stays even when the monthly amount is stable", () => {
  const txs = [];
  const marks = {};
  for (const month of ["2025-10", "2025-11", "2025-12", "2026-01"]) {
    for (let n = 1; n <= 6; n += 1) {
      const day = String(n).padStart(2, "0");
      const meId = `me-${month}-${n}`;
      const spId = `sp-${month}-${n}`;
      txs.push(
        tx({
          id: meId,
          date: `${month}-${day}`,
          content: "コンビニ見本",
          amount: -500,
          majorCategory: "食費",
          minorCategory: "コンビニ",
          institution: "太郎_カードA",
        })
      );
      txs.push(
        tx({
          id: spId,
          date: `${month}-${day}`,
          content: "ドラッグストア見本",
          amount: -400,
          majorCategory: "日用品",
          minorCategory: "ドラッグストア",
          institution: "花子_カードB",
        })
      );
      marks[meId] = PERSON_ME;
      marks[spId] = PERSON_SPOUSE;
    }
  }

  const review = buildReview(txs, marks, "2026-01");
  const meGroup = review.expenses[PERSON_ME].frequent[0];
  const spGroup = review.expenses[PERSON_SPOUSE].frequent[0];
  assert.equal(review.expenses[PERSON_ME].frequent.length, 1);
  assert.equal(review.expenses[PERSON_SPOUSE].frequent.length, 1);
  assert.equal(meGroup.content, "コンビニ見本");
  assert.equal(meGroup.count, 6);
  assert.equal(meGroup.total, 3000);
  assert.equal(meGroup.average, 500);
  assert.equal(meGroup.prev.count, 6);
  assert.equal(meGroup.prev.total, 3000);
  assert.equal(spGroup.content, "ドラッグストア見本");
  assert.equal(spGroup.count, 6);
  assert.equal(spGroup.total, 2400);
  assert.equal(review.expenses[PERSON_ME].large.length, 0);
  assert.equal(review.expenses[PERSON_SPOUSE].large.length, 0);

  const quiet = buildReview(txs, marks, "2026-01", {
    frequentCountThreshold: 100,
    frequentAmountThreshold: 999999,
  });
  assert.equal(quiet.expenses[PERSON_ME].frequent.length, 0);
  assert.equal(quiet.expenses[PERSON_SPOUSE].frequent.length, 0);
});

test("category rollup catches frequent visits split across stores", () => {
  const txs = [];
  const marks = {};
  for (const [store, count] of [
    ["見本ドラッグA", 3],
    ["見本ドラッグB", 3],
  ]) {
    for (let n = 1; n <= count; n += 1) {
      const id = `${store}-${n}`;
      txs.push(
        tx({
          id,
          date: `2026-01-${String(n).padStart(2, "0")}`,
          content: store,
          amount: -400,
          majorCategory: "日用品",
          minorCategory: "ドラッグストア",
        })
      );
      marks[id] = PERSON_SPOUSE;
    }
  }
  const review = buildReview(txs, marks, "2026-01");
  assert.equal(review.expenses[PERSON_SPOUSE].frequent.length, 1);
  assert.equal(review.expenses[PERSON_SPOUSE].frequent[0].content, "日用品/ドラッグストア（カテゴリ）");
  assert.equal(review.expenses[PERSON_SPOUSE].frequent[0].count, 6);
  assert.equal(review.expenses[PERSON_SPOUSE].frequent[0].total, 2400);
});

test("expense candidates cover large, median, first store, spike, duplicate, and new subscription", () => {
  const history = [
    tx({ id: "h1", date: "2025-11-01", content: "スーパーA", amount: -1000 }),
    tx({ id: "h2", date: "2025-11-02", content: "スーパーB", amount: -1100 }),
    tx({ id: "h3", date: "2025-11-03", content: "スーパーC", amount: -900 }),
  ];
  const medianHit = tx({ id: "median-hit", date: "2026-01-04", content: "スーパーD", amount: -3500 });
  const medianMiss = tx({ id: "median-miss", date: "2026-01-05", content: "スーパーE", amount: -2000 });
  const first = tx({ id: "bakery", date: "2026-01-08", content: "新しいパン屋", amount: -800 });
  const dinners = ["2025-10", "2025-11", "2025-12"].map((month) =>
    tx({
      id: `dinner-${month}`,
      date: `${month}-10`,
      content: "行きつけ食堂",
      amount: -2000,
      majorCategory: "食費",
      minorCategory: "外食",
    })
  );
  const party = tx({
    id: "party",
    date: "2026-01-10",
    content: "行きつけ食堂",
    amount: -8000,
    majorCategory: "食費",
    minorCategory: "外食",
  });
  const mild = tx({
    id: "mild",
    date: "2026-02-10",
    content: "行きつけ食堂",
    amount: -2400,
    majorCategory: "食費",
    minorCategory: "外食",
  });
  const dupA = tx({ id: "dup-a", date: "2026-01-15", content: "ネットショップ見本", amount: -2200, majorCategory: "日用品", minorCategory: "雑貨" });
  const dupB = tx({ id: "dup-b", date: "2026-01-15", content: "ネットショップ見本", amount: -2300, majorCategory: "日用品", minorCategory: "雑貨" });
  const notDup = tx({ id: "dup-no", date: "2026-01-15", content: "ネットショップ見本", amount: -5000, majorCategory: "日用品", minorCategory: "雑貨" });
  const subDec = tx({
    id: "sub-dec",
    date: "2025-12-20",
    content: "動画配信見本",
    amount: -990,
    majorCategory: "通信",
    minorCategory: "サブスク",
  });
  const subJan = tx({
    id: "sub-jan",
    date: "2026-01-20",
    content: "動画配信見本",
    amount: -990,
    majorCategory: "通信",
    minorCategory: "サブスク",
  });
  const subFeb = tx({
    id: "sub-feb",
    date: "2026-02-20",
    content: "動画配信見本",
    amount: -990,
    majorCategory: "通信",
    minorCategory: "サブスク",
  });

  const january = [...history, medianHit, medianMiss, first, ...dinners, party, dupA, dupB, notDup, subDec, subJan];
  const marks = Object.fromEntries(january.map((row) => [row.id, PERSON_ME]));
  marks["sub-feb"] = PERSON_ME;
  const review = buildReview(january, marks, "2026-01");
  const me = review.expenses[PERSON_ME];

  assert.ok(idsOf(me.large).includes("median-hit"));
  assert.equal(idsOf(me.large).includes("median-miss"), false);
  assert.ok(me.large.find((row) => row.id === "median-hit").reasons.includes(REASON.LARGE));
  assert.ok(idsOf(me.firstMerchant).includes("bakery"));
  assert.equal(me.firstMerchant.find((row) => row.id === "bakery").abs < 5000, true);
  assert.ok(idsOf(me.categorySpike).includes("party"));
  assert.deepEqual(idsOf(me.duplicate).sort(), ["dup-a", "dup-b"]);
  assert.ok(idsOf(me.large).includes("dup-no"));
  assert.ok(idsOf(me.newSubscription).includes("sub-jan"));
  assert.equal(idsOf(me.newSubscription).includes("sub-dec"), false);

  const february = buildReview([...january, mild, subFeb], marks, "2026-02");
  const feb = february.expenses[PERSON_ME];
  assert.equal(idsOf(feb.categorySpike).includes("mild"), false);
  assert.equal(idsOf(feb.newSubscription).includes("sub-feb"), false);
  assert.equal(idsOf(feb.large).includes("sub-feb"), false);

  const raised = buildReview(january, marks, "2026-01", { largeExpenseThreshold: 100000 });
  // 5,000円ちょうどは閾値で候補になるが、閾値を上げると外れる。中央値の3倍は別ルールなので残る。
  assert.equal(idsOf(raised.expenses[PERSON_ME].large).includes("dup-no"), false);
  assert.ok(idsOf(raised.expenses[PERSON_ME].large).includes("party"));
});

test("the same expense thresholds surface candidates for 夫 and 妻", () => {
  const txs = [
    tx({ id: "me-big", date: "2026-01-12", content: "家電量販店", amount: -6000, majorCategory: "日用品", minorCategory: "家電" }),
    tx({ id: "sp-big", date: "2026-01-12", content: "旅行代理店", amount: -6000, majorCategory: "趣味・娯楽", minorCategory: "旅行" }),
  ];
  const review = buildReview(txs, { "me-big": PERSON_ME, "sp-big": PERSON_SPOUSE }, "2026-01");
  assert.deepEqual(idsOf(review.expenses[PERSON_ME].large), ["me-big"]);
  assert.deepEqual(idsOf(review.expenses[PERSON_SPOUSE].large), ["sp-big"]);
});

test("income candidates cover one-off, first source, missing regular, amount change, duplicate, and transfer", () => {
  const txs = [];
  const marks = {};
  for (const month of ["2025-10", "2025-11", "2025-12", "2026-01"]) {
    const salary = `salary-${month}`;
    txs.push(
      tx({
        id: salary,
        date: `${month}-25`,
        content: "サンプル商事",
        amount: 280000,
        majorCategory: "収入",
        minorCategory: "給与",
      })
    );
    marks[salary] = PERSON_ME;
    if (month !== "2026-01") {
      const lesson = `lesson-${month}`;
      txs.push(
        tx({
          id: lesson,
          date: `${month}-15`,
          content: "サンプル講座",
          amount: 20000,
          majorCategory: "収入",
          minorCategory: "副業",
        })
      );
      marks[lesson] = PERSON_SPOUSE;
    }
    const allowance = `allowance-${month}`;
    txs.push(
      tx({
        id: allowance,
        date: `${month}-10`,
        content: "サンプル手当",
        amount: month === "2026-01" ? 40000 : 10000,
        majorCategory: "収入",
        minorCategory: "手当",
      })
    );
    marks[allowance] = PERSON_ME;
  }
  txs.push(
    tx({
      id: "flea",
      date: "2026-01-18",
      content: "フリマ見本",
      amount: 4500,
      majorCategory: "収入",
      minorCategory: "臨時",
    }),
    tx({
      id: "refund",
      date: "2026-01-19",
      content: "返金見本",
      amount: 1800,
      majorCategory: "収入",
      minorCategory: "返金",
    }),
    tx({
      id: "dup-in-1",
      date: "2026-01-21",
      content: "振込A",
      amount: 5000,
      majorCategory: "収入",
      minorCategory: "臨時",
    }),
    tx({
      id: "dup-in-2",
      date: "2026-01-21",
      content: "振込B",
      amount: 5100,
      majorCategory: "収入",
      minorCategory: "臨時",
    }),
    tx({
      id: "move-in",
      date: "2026-01-20",
      content: "口座へ移動",
      amount: 30000,
      majorCategory: "収入",
      minorCategory: "振込",
    }),
    tx({
      id: "move-out",
      date: "2026-01-22",
      content: "口座から移動",
      amount: -30000,
      majorCategory: "現金・カード",
      minorCategory: "その他",
    }),
    tx({
      id: "move-far",
      date: "2026-01-28",
      content: "遠い出金",
      amount: -30000,
      majorCategory: "現金・カード",
      minorCategory: "その他",
    })
  );
  marks.flea = PERSON_ME;
  marks.refund = PERSON_SPOUSE;
  marks["dup-in-1"] = PERSON_SPOUSE;
  marks["dup-in-2"] = PERSON_SPOUSE;
  marks["move-in"] = PERSON_ME;
  marks["move-out"] = PERSON_ME;
  marks["move-far"] = PERSON_ME;

  const review = buildReview(txs, marks, "2026-01");
  const me = review.incomes[PERSON_ME];
  const spouse = review.incomes[PERSON_SPOUSE];

  assert.equal(idsOf(me.oneOff).includes("salary-2026-01"), false);
  assert.equal(idsOf(me.regularChanged).includes("salary-2026-01"), false);
  assert.ok(idsOf(me.oneOff).includes("flea"));
  assert.ok(idsOf(me.firstSource).includes("flea"));
  assert.equal(spouse.missingRegular.length, 1);
  assert.equal(spouse.missingRegular[0].content, "サンプル講座");
  assert.equal(spouse.missingRegular[0].expectedAmount, 20000);
  assert.ok(idsOf(me.regularChanged).includes("allowance-2026-01"));
  assert.equal(idsOf(me.oneOff).includes("allowance-2026-01"), false);
  assert.equal(me.regularChanged.find((row) => row.id === "allowance-2026-01").expectedAmount, 10000);
  assert.ok(spouse.oneOff.find((row) => row.id === "refund").hints.includes(HINT.REFUND));
  assert.deepEqual(idsOf(spouse.duplicate).sort(), ["dup-in-1", "dup-in-2"]);

  const suspect = me.transferSuspect.find((row) => row.id === "move-in");
  assert.ok(suspect);
  assert.equal(suspect.pairedExpenses[0].id, "move-out");
  assert.ok(suspect.hints.includes(HINT.TRANSFER));
  assert.equal(suspect.reasons.includes(REASON.TRANSFER_SUSPECT), true);

  const hidden = buildReview(txs, { ...marks, "move-in": PERSON_EXCLUDED, "move-out": PERSON_EXCLUDED }, "2026-01");
  assert.equal(idsOf(hidden.incomes[PERSON_ME].transferSuspect).includes("move-in"), false);
  const totals = summarizeMonthlyFlows(txs, { ...marks, "move-in": PERSON_EXCLUDED, "move-out": PERSON_EXCLUDED });
  assert.equal(totals.byMonth["2026-01"].income > 0, true);
  assert.equal(
    totals.byMonth["2026-01"].income,
    280000 + 40000 + 4500 + 1800 + 5000 + 5100
  );
});

test("a one-off labeled 給与 stays a candidate until the user marks it", () => {
  const bonus = tx({
    id: "bonus",
    date: "2026-01-30",
    content: "臨時給与",
    amount: 50000,
    majorCategory: "収入",
    minorCategory: "給与",
  });
  const review = buildReview([bonus], { bonus: PERSON_ME }, "2026-01");
  const row = review.incomes[PERSON_ME].oneOff.find((item) => item.id === "bonus");
  assert.ok(row);
  assert.ok(row.hints.includes(HINT.SALARY));
  const totals = summarizeMonthlyFlows([bonus], { bonus: PERSON_ME });
  assert.equal(totals.byMonth["2026-01"].income, 50000);
});

test("review status and memo round-trip through the ledger CSV, including virtual rows", () => {
  const txs = [
    tx({ id: "id-1", date: "2026-01-10", content: "スーパー", amount: -1000, memo: "元メモ" }),
    tx({ id: "id-2", date: "2026-01-25", content: "サンプル商事", amount: 280000, majorCategory: "収入", minorCategory: "給与" }),
  ];
  const marks = { "id-1": PERSON_ME, "id-2": PERSON_SPOUSE };
  const reviews = {
    "id-1": { status: REVIEW_STATUS.DISCUSS, memo: "来月、話す" },
    "id-2": { status: REVIEW_STATUS.OK, memo: "" },
    "freq:2026-01:me:expense:コンビニ見本": { status: REVIEW_STATUS.OK, memo: "問題なし" },
    "missing:2026-01:spouse:income:サンプル講座": { status: REVIEW_STATUS.DISCUSS, memo: "入金がない" },
    "ignored-empty": { status: REVIEW_STATUS.UNCHECKED, memo: "" },
  };

  const csv = buildLedgerCsv(txs, marks, reviews);
  assert.ok(isLedgerCsvHeader(parseCsvRows(csv.replace(/^\uFEFF/, ""))[0]));
  assert.ok(csv.includes("要相談"));
  assert.ok(csv.includes("必要だった・問題なし"));

  const parsed = parseLedgerCsv(csv);
  assert.deepEqual(
    parsed.transactions.map((row) => row.id),
    ["id-1", "id-2"]
  );
  assert.equal(parsed.transactions[1].amount, 280000);
  assert.equal(parsed.marks["id-1"], PERSON_ME);
  assert.equal(parsed.reviews["id-1"].status, REVIEW_STATUS.DISCUSS);
  assert.equal(parsed.reviews["id-1"].memo, "来月、話す");
  assert.equal(parsed.reviews["id-2"].status, REVIEW_STATUS.OK);
  assert.equal(parsed.reviews["freq:2026-01:me:expense:コンビニ見本"].status, REVIEW_STATUS.OK);
  assert.equal(parsed.reviews["freq:2026-01:me:expense:コンビニ見本"].memo, "問題なし");
  assert.equal(parsed.reviews["missing:2026-01:spouse:income:サンプル講座"].memo, "入金がない");
  assert.equal(parsed.reviews["ignored-empty"], undefined);
  assert.equal(parsed.transactions.some((row) => String(row.id).startsWith("freq:")), false);
  assert.equal(parsed.transactions.some((row) => String(row.id).startsWith("missing:")), false);

  const legacy = [LEDGER_BASE_HEADER.map((col) => `"${col}"`).join(","), '"id-9","2026-01-01","食費","-500","太郎_カードA","食費","食料品","","0","1","","夫"'].join(
    "\n"
  );
  assert.equal(isLedgerCsvHeader(parseCsvRows(legacy)[0]), true);
  const legacyParsed = parseLedgerCsv(legacy);
  assert.equal(legacyParsed.transactions.length, 1);
  assert.equal(legacyParsed.transactions[0].amount, -500);
  assert.equal(legacyParsed.marks["id-9"], PERSON_ME);
  assert.deepEqual(legacyParsed.reviews, {});
});

test("要相談 rows can be collected for both people and both directions", () => {
  const txs = [
    tx({ id: "me-big", date: "2026-01-12", content: "家電量販店", amount: -6000, majorCategory: "日用品", minorCategory: "家電" }),
    tx({ id: "sp-in", date: "2026-01-18", content: "フリマ見本", amount: 4500, majorCategory: "収入", minorCategory: "臨時" }),
  ];
  const marks = { "me-big": PERSON_ME, "sp-in": PERSON_SPOUSE };
  const review = buildReview(txs, marks, "2026-01");
  const reviews = {
    "me-big": { status: REVIEW_STATUS.DISCUSS, memo: "本当に必要？" },
    "sp-in": { status: REVIEW_STATUS.OK, memo: "お小遣い" },
  };
  const items = collectDiscussItems(review, reviews);
  assert.deepEqual(
    items.map((item) => item.id),
    ["me-big"]
  );
  assert.equal(items[0].directionLabel, "出金");
  assert.equal(items[0].personLabel, "夫");
  const csv = buildDiscussCsv(review, reviews);
  assert.ok(csv.includes("家電量販店"));
  assert.equal(csv.includes("フリマ見本"), false);
  assert.ok(csv.includes("本当に必要？"));
});
