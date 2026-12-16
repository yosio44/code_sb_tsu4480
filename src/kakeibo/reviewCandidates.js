/**
 * Monthly review candidates for a couple looking at non-routine income and
 * spending. Pure functions: the same rules run in the browser and the CLI.
 *
 * Detection only suggests rows to confirm. It never classifies a row as
 * 給与 / 返金 / 振替 for the totals — those hints stay on the candidate,
 * and the user's 負担者 mark (including 除外) is what the totals follow.
 * Nothing here recommends cuts or predicts next month.
 */
import {
  isExpenseEligible,
  isIncomeEligible,
  PERSON_ME,
  PERSON_SPOUSE,
  PERSON_SHARED,
  PERSON_EXCLUDED,
  PERSON_KEYS,
  PERSON_LABELS_JA,
} from "./aggregate.js";

export const REASON = {
  LARGE: "large",
  FIRST_MERCHANT: "first_merchant",
  CATEGORY_SPIKE: "category_spike",
  DUPLICATE: "duplicate",
  FREQUENT: "frequent",
  NEW_SUBSCRIPTION: "new_subscription",
  ONE_OFF_INCOME: "one_off_income",
  FIRST_INCOME_SOURCE: "first_income_source",
  MISSING_REGULAR_INCOME: "missing_regular_income",
  REGULAR_INCOME_AMOUNT_DIFF: "regular_income_amount_diff",
  DUPLICATE_INCOME: "duplicate_income",
  TRANSFER_SUSPECT: "transfer_suspect",
};

export const REASON_LABELS_JA = {
  [REASON.LARGE]: "高額な単発",
  [REASON.FIRST_MERCHANT]: "初めての店",
  [REASON.CATEGORY_SPIKE]: "カテゴリの月合計が過去平均を上回った",
  [REASON.DUPLICATE]: "重複の疑い",
  [REASON.FREQUENT]: "少額でも頻度が高い",
  [REASON.NEW_SUBSCRIPTION]: "新しく始まった定期課金の可能性",
  [REASON.ONE_OFF_INCOME]: "臨時・単発の入金",
  [REASON.FIRST_INCOME_SOURCE]: "初めての入金元",
  [REASON.MISSING_REGULAR_INCOME]: "定期入金がない",
  [REASON.REGULAR_INCOME_AMOUNT_DIFF]: "定期入金の金額が大きく違う",
  [REASON.DUPLICATE_INCOME]: "重複の疑い",
  [REASON.TRANSFER_SUSPECT]: "振替の可能性",
};

export const HINT = {
  SALARY: "salary",
  REFUND: "refund",
  TRANSFER: "transfer",
};

export const HINT_LABELS_JA = {
  [HINT.SALARY]: "給与の可能性（自動判定・未確定）",
  [HINT.REFUND]: "返金の可能性（自動判定・未確定）",
  [HINT.TRANSFER]: "振替の可能性（自動判定・未確定）",
};

export const REVIEW_STATUS = {
  UNCHECKED: "unchecked",
  OK: "ok",
  DISCUSS: "discuss",
  STOP: "stop",
};

export const REVIEW_STATUS_LABELS = {
  [REVIEW_STATUS.UNCHECKED]: "未確認",
  [REVIEW_STATUS.OK]: "必要だった・問題なし",
  [REVIEW_STATUS.DISCUSS]: "要相談",
  [REVIEW_STATUS.STOP]: "次回やめる",
};

export const REVIEW_LABEL_TO_STATUS = {
  未確認: REVIEW_STATUS.UNCHECKED,
  "必要だった・問題なし": REVIEW_STATUS.OK,
  要相談: REVIEW_STATUS.DISCUSS,
  次回やめる: REVIEW_STATUS.STOP,
  unchecked: REVIEW_STATUS.UNCHECKED,
  ok: REVIEW_STATUS.OK,
  discuss: REVIEW_STATUS.DISCUSS,
  stop: REVIEW_STATUS.STOP,
};

/** Status codes the expense rows can be set to. Income has no 「次回やめる」. */
export const EXPENSE_REVIEW_STATUSES = [
  REVIEW_STATUS.UNCHECKED,
  REVIEW_STATUS.OK,
  REVIEW_STATUS.DISCUSS,
  REVIEW_STATUS.STOP,
];

export const INCOME_REVIEW_STATUSES = [REVIEW_STATUS.UNCHECKED, REVIEW_STATUS.OK, REVIEW_STATUS.DISCUSS];

export const REVIEW_PEOPLE = [PERSON_ME, PERSON_SPOUSE, PERSON_SHARED];

/** A subscription-like charge is one or two payments a month, not a daily shop. */
const SUBSCRIPTION_MAX_MONTHLY_COUNT = 2;

const LARGE_MEDIAN_MULTIPLE = 3;
const MEDIAN_SAMPLE_MIN = 3;

export function normalizeReviewStatus(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  return REVIEW_LABEL_TO_STATUS[text] || "";
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/**
 * Thresholds the settings screen can change. The 3x category-median rule
 * stays fixed; only the yen threshold next to it is configurable.
 */
export function normalizeReviewSettings(input = {}) {
  const src = input || {};
  const recurringWindowMonths = clamp(Math.round(num(src.recurringWindowMonths, 6)), 1, 36);
  let recurringMinMonths = clamp(Math.round(num(src.recurringMinMonths, 3)), 1, 36);
  if (recurringMinMonths > recurringWindowMonths) recurringMinMonths = recurringWindowMonths;
  return {
    recurringWindowMonths,
    recurringMinMonths,
    amountTolerance: clamp(num(src.amountTolerance, 0.1), 0, 1),
    largeExpenseThreshold: Math.max(0, num(src.largeExpenseThreshold, 5000)),
    largeExpenseMedianMultiple: LARGE_MEDIAN_MULTIPLE,
    frequentCountThreshold: Math.max(1, Math.round(num(src.frequentCountThreshold, 5))),
    frequentAmountThreshold: Math.max(0, num(src.frequentAmountThreshold, 3000)),
    categorySpikeRatio: Math.max(1, num(src.categorySpikeRatio, 1.5)),
    transferDayWindow: Math.max(0, Math.round(num(src.transferDayWindow, 3))),
    medianSampleMin: MEDIAN_SAMPLE_MIN,
  };
}

export const DEFAULT_REVIEW_SETTINGS = normalizeReviewSettings({});

export function shiftMonth(month, delta) {
  const [year, mm] = String(month).split("-").map(Number);
  const date = new Date(Date.UTC(year, mm - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthsEndingAt(endMonth, count) {
  const months = [];
  for (let i = count - 1; i >= 0; i -= 1) months.push(shiftMonth(endMonth, -i));
  return months;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function withinTolerance(amount, reference, tolerance) {
  const base = Math.abs(reference);
  if (base === 0) return amount === 0;
  return Math.abs(amount - reference) / base <= tolerance + 1e-9;
}

function amountsAreSimilar(amounts, tolerance) {
  if (amounts.length === 0) return false;
  const mid = median(amounts);
  return amounts.every((amount) => withinTolerance(amount, mid, tolerance));
}

function contentKeyOf(tx) {
  const content = String(tx.content || "").trim();
  if (content) return content;
  return categoryKeyOf(tx);
}

function categoryKeyOf(tx) {
  const major = String(tx.majorCategory || "").trim();
  const minor = String(tx.minorCategory || "").trim();
  if (major && minor) return `${major}/${minor}`;
  return major || minor || "(カテゴリなし)";
}

function dayDiff(a, b) {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(ms)) return Infinity;
  return Math.abs(ms) / 86400000;
}

function groupBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

function monthlyTotals(txs) {
  const byMonth = new Map();
  for (const tx of txs) {
    if (!byMonth.has(tx.month)) byMonth.set(tx.month, { total: 0, count: 0, txs: [] });
    const bucket = byMonth.get(tx.month);
    bucket.total += tx.abs;
    bucket.count += 1;
    bucket.txs.push(tx);
  }
  return byMonth;
}

/**
 * True when at least `recurringMinMonths` months inside the window ending
 * at `targetMonth` have a similar monthly total (± tolerance around the
 * median). High-frequency months are not treated as "fixed" when
 * `ignoreHighFrequency` is set — a daily shop can cost about the same
 * every month and still belongs on the review list.
 */
function isEstablishedRecurring(txs, targetMonth, settings, ignoreHighFrequency) {
  const windowMonths = monthsEndingAt(targetMonth, settings.recurringWindowMonths);
  const windowSet = new Set(windowMonths);
  const byMonth = monthlyTotals(txs.filter((tx) => windowSet.has(tx.month)));
  const current = byMonth.get(targetMonth);
  if (ignoreHighFrequency && current && current.count >= settings.frequentCountThreshold) return false;
  const amounts = [];
  for (const month of windowMonths) {
    const bucket = byMonth.get(month);
    if (bucket && bucket.count > 0) amounts.push(bucket.total);
  }
  if (amounts.length < settings.recurringMinMonths) return false;
  return amountsAreSimilar(amounts, settings.amountTolerance);
}

function emptyExpenseBucket() {
  return {
    large: [],
    firstMerchant: [],
    categorySpike: [],
    duplicate: [],
    frequent: [],
    newSubscription: [],
  };
}

function emptyIncomeBucket() {
  return {
    oneOff: [],
    firstSource: [],
    regularChanged: [],
    missingRegular: [],
    duplicate: [],
    transferSuspect: [],
  };
}

function annotate(transactions, marks) {
  const flows = [];
  for (const tx of transactions) {
    if (!tx || !tx.id || !tx.month || !tx.date) continue;
    if (marks[tx.id] === PERSON_EXCLUDED) continue;
    let direction = null;
    if (isExpenseEligible(tx)) direction = "expense";
    else if (isIncomeEligible(tx)) direction = "income";
    else continue;
    flows.push({
      ...tx,
      direction,
      person: PERSON_KEYS.includes(marks[tx.id]) ? marks[tx.id] : "unset",
      abs: Math.abs(Number(tx.amount)),
      contentKey: contentKeyOf(tx),
      categoryKey: categoryKeyOf(tx),
    });
  }
  return flows;
}

export function incomeAutoHints(tx) {
  const text = `${tx.majorCategory || ""} ${tx.minorCategory || ""} ${tx.content || ""}`;
  const hints = [];
  if (text.includes("給与")) hints.push(HINT.SALARY);
  if (text.includes("返金")) hints.push(HINT.REFUND);
  return hints;
}

function toCandidate(tx, reasons, extra = {}) {
  return {
    id: tx.id,
    date: tx.date || "",
    month: tx.month,
    content: tx.content || tx.contentKey || "",
    amount: tx.amount ?? null,
    abs: tx.abs,
    majorCategory: tx.majorCategory || "",
    minorCategory: tx.minorCategory || "",
    categoryKey: tx.categoryKey,
    person: tx.person,
    direction: tx.direction,
    institution: tx.institution || "",
    memo: tx.memo || "",
    reasons: [...reasons],
    hints: extra.hints ? [...extra.hints] : [],
    pairedExpenses: extra.pairedExpenses ? extra.pairedExpenses.map((item) => ({ ...item })) : [],
    virtual: Boolean(extra.virtual),
    expectedAmount: extra.expectedAmount ?? null,
  };
}

function addReason(map, tx, reason, extra) {
  let candidate = map.get(tx.id);
  if (!candidate) {
    candidate = toCandidate(tx, [], extra);
    map.set(tx.id, candidate);
  } else if (extra) {
    if (extra.hints) {
      for (const hint of extra.hints) {
        if (!candidate.hints.includes(hint)) candidate.hints.push(hint);
      }
    }
    if (extra.pairedExpenses) candidate.pairedExpenses = extra.pairedExpenses.map((item) => ({ ...item }));
    if (extra.expectedAmount != null) candidate.expectedAmount = extra.expectedAmount;
  }
  if (!candidate.reasons.includes(reason)) candidate.reasons.push(reason);
  return candidate;
}

function byAmountDesc(a, b) {
  const absA = a.abs ?? a.total ?? 0;
  const absB = b.abs ?? b.total ?? 0;
  if (absB !== absA) return absB - absA;
  if ((a.date || "") !== (b.date || "")) return (a.date || "") < (b.date || "") ? -1 : 1;
  return String(a.id).localeCompare(String(b.id));
}

function recurringContentKeys(personTxs, month, settings) {
  const keys = new Set();
  for (const [key, txs] of groupBy(personTxs, (tx) => tx.contentKey)) {
    if (isEstablishedRecurring(txs, month, settings, true)) keys.add(key);
  }
  return keys;
}

function recurringCategoryKeys(personTxs, month, settings) {
  const keys = new Set();
  const windowSet = new Set(monthsEndingAt(month, settings.recurringWindowMonths));
  for (const [key, txs] of groupBy(personTxs, (tx) => tx.categoryKey)) {
    const inWindow = txs.filter((tx) => windowSet.has(tx.month));
    const contents = new Set(inWindow.map((tx) => tx.contentKey));
    if (contents.size !== 1) continue;
    if (isEstablishedRecurring(txs, month, settings, true)) keys.add(key);
  }
  return keys;
}

function isRecurringTx(tx, contentKeys, categoryKeys) {
  return contentKeys.has(tx.contentKey) || categoryKeys.has(tx.categoryKey);
}

function clusterDuplicates(txs, tolerance, sameContent) {
  const flagged = new Set();
  const groups = groupBy(txs, (tx) =>
    sameContent ? `${tx.person}|${tx.date}|${tx.contentKey}` : `${tx.person}|${tx.date}`
  );
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => a.abs - b.abs);
    let cluster = [];
    const flush = () => {
      if (cluster.length >= 2) {
        for (const tx of cluster) flagged.add(tx.id);
      }
      cluster = [];
    };
    for (const tx of sorted) {
      if (cluster.length === 0 || withinTolerance(tx.abs, cluster[0].abs, tolerance)) {
        cluster.push(tx);
      } else {
        flush();
        cluster.push(tx);
      }
    }
    flush();
  }
  return flagged;
}

function pushingTransactions(txs, pastAvg) {
  const currentTotal = txs.reduce((sum, tx) => sum + tx.abs, 0);
  const excess = currentTotal - pastAvg;
  const sorted = [...txs].sort((a, b) => b.abs - a.abs);
  const picked = [];
  let covered = 0;
  for (const tx of sorted) {
    if (picked.length > 0 && covered >= excess - 1e-9) break;
    picked.push(tx);
    covered += tx.abs;
  }
  return picked;
}

function pastComparison(byMonth, targetMonth, settings, datasetMonths) {
  const prevMonth = shiftMonth(targetMonth, -1);
  const prev = datasetMonths.has(prevMonth)
    ? { count: byMonth.get(prevMonth)?.count || 0, total: byMonth.get(prevMonth)?.total || 0 }
    : null;
  const priorMonths = monthsEndingAt(shiftMonth(targetMonth, -1), settings.recurringWindowMonths).filter((month) =>
    datasetMonths.has(month)
  );
  if (priorMonths.length === 0) return { prev, past: null };
  let countSum = 0;
  let totalSum = 0;
  for (const month of priorMonths) {
    countSum += byMonth.get(month)?.count || 0;
    totalSum += byMonth.get(month)?.total || 0;
  }
  return {
    prev,
    past: {
      avgCount: countSum / priorMonths.length,
      avgTotal: totalSum / priorMonths.length,
      months: priorMonths.length,
    },
  };
}

function frequentQualifies(current, allTxs, month, settings) {
  const highCount = current.count >= settings.frequentCountThreshold;
  const highTotal = current.total >= settings.frequentAmountThreshold;
  if (!highCount && !highTotal) return false;
  // A stable once-a-month bill (rent, and so on) is not a frequent-small row.
  // A shop that is visited often stays even when the monthly total barely moves.
  const recurring = isEstablishedRecurring(allTxs, month, settings, false);
  if (!highCount && recurring) return false;
  return true;
}

function makeFrequentGroup(id, label, categoryKey, person, month, current, allTxs, settings, datasetMonths, candidateMap) {
  const byMonth = monthlyTotals(allTxs);
  const comparison = pastComparison(byMonth, month, settings, datasetMonths);
  const transactions = [...current.txs].sort(byAmountDesc).map((tx) => {
    const existing = candidateMap.get(tx.id);
    if (existing) {
      if (!existing.reasons.includes(REASON.FREQUENT)) existing.reasons.push(REASON.FREQUENT);
      return existing;
    }
    const created = toCandidate(tx, [REASON.FREQUENT]);
    candidateMap.set(tx.id, created);
    return created;
  });
  return {
    id,
    group: true,
    virtual: true,
    person,
    direction: "expense",
    month,
    date: "",
    content: label,
    categoryKey,
    count: current.count,
    total: current.total,
    average: current.total / current.count,
    amount: current.total,
    abs: current.total,
    prev: comparison.prev,
    past: comparison.past,
    reasons: [REASON.FREQUENT],
    hints: [],
    transactions,
  };
}

function buildFrequentGroups(personExpenses, person, month, settings, datasetMonths, candidateMap) {
  const groups = [];
  const monthTxs = personExpenses.filter((tx) => tx.month === month);
  const coveredByContent = new Set();

  for (const [key, txs] of groupBy(personExpenses, (tx) => tx.contentKey)) {
    const byMonth = monthlyTotals(txs);
    const current = byMonth.get(month);
    if (!current) continue;
    if (!frequentQualifies(current, txs, month, settings)) continue;
    const label = current.txs[0].content || key;
    groups.push(
      makeFrequentGroup(
        `freq:${month}:${person}:expense:${key}`,
        label,
        current.txs[0].categoryKey,
        person,
        month,
        current,
        txs,
        settings,
        datasetMonths,
        candidateMap
      )
    );
    for (const tx of current.txs) coveredByContent.add(tx.id);
  }

  for (const [key, txs] of groupBy(personExpenses, (tx) => tx.categoryKey)) {
    const monthCategoryTxs = txs.filter((tx) => tx.month === month);
    const contents = new Set(monthCategoryTxs.map((tx) => tx.contentKey));
    if (contents.size < 2) continue;
    const remaining = monthCategoryTxs.filter((tx) => !coveredByContent.has(tx.id));
    // Category rollup only when several stores together cross the line and
    // no single store row already covers those visits.
    if (remaining.length !== monthCategoryTxs.length) continue;
    const current = { count: monthCategoryTxs.length, total: monthCategoryTxs.reduce((sum, tx) => sum + tx.abs, 0), txs: monthCategoryTxs };
    if (!frequentQualifies(current, txs, month, settings)) continue;
    groups.push(
      makeFrequentGroup(
        `freq:${month}:${person}:expense:category:${key}`,
        `${key}（カテゴリ）`,
        key,
        person,
        month,
        current,
        txs,
        settings,
        datasetMonths,
        candidateMap
      )
    );
  }

  groups.sort(byAmountDesc);
  return groups;
}

function isNewSubscription(txs, targetMonth, settings) {
  const byMonth = monthlyTotals(txs);
  const current = byMonth.get(targetMonth);
  if (!current || current.count > SUBSCRIPTION_MAX_MONTHLY_COUNT) return false;
  const prevMonth = shiftMonth(targetMonth, -1);
  const prev = byMonth.get(prevMonth);
  if (!prev || prev.count === 0 || prev.count > SUBSCRIPTION_MAX_MONTHLY_COUNT) return false;
  if (!amountsAreSimilar([current.total, prev.total], settings.amountTolerance)) return false;
  if (isEstablishedRecurring(txs, targetMonth, settings, false)) return false;
  const olderMonths = [...byMonth.keys()].filter((month) => month < prevMonth);
  const pairMedian = median([current.total, prev.total]);
  for (const month of olderMonths) {
    const bucket = byMonth.get(month);
    if (bucket && withinTolerance(bucket.total, pairMedian, settings.amountTolerance)) return false;
  }
  return true;
}

/**
 * Median monthly total of the prior window when those months look like a
 * regular payment. Null when there is no established pattern yet.
 */
function expectedRegularAmount(txs, targetMonth, settings) {
  const priorMonths = monthsEndingAt(shiftMonth(targetMonth, -1), settings.recurringWindowMonths);
  const byMonth = monthlyTotals(txs);
  const amounts = [];
  for (const month of priorMonths) {
    const bucket = byMonth.get(month);
    if (bucket && bucket.count > 0) amounts.push(bucket.total);
  }
  if (amounts.length < settings.recurringMinMonths) return null;
  if (!amountsAreSimilar(amounts, settings.amountTolerance)) return null;
  return median(amounts);
}

function findTransferMatch(income, expenses, windowDays) {
  let best = null;
  const incomeYen = Math.round(income.abs);
  for (const expense of expenses) {
    if (Math.round(expense.abs) !== incomeYen) continue;
    const diff = dayDiff(income.date, expense.date);
    if (diff > windowDays) continue;
    if (!best || diff < best.diff) best = { tx: expense, diff };
  }
  return best ? best.tx : null;
}

function bucketHasRows(expenseBucket, incomeBucket) {
  if (!expenseBucket || !incomeBucket) return false;
  const expenseRows = Object.values(expenseBucket).some((rows) => rows.length > 0);
  const incomeRows = Object.values(incomeBucket).some((rows) => rows.length > 0);
  return expenseRows || incomeRows;
}

function buildPersonExpense(personExpenses, person, month, settings, datasetMonths, categoryMedianOf, allExpenseCandidates) {
  const bucket = emptyExpenseBucket();
  const contentRecurring = recurringContentKeys(personExpenses, month, settings);
  const categoryRecurring = recurringCategoryKeys(personExpenses, month, settings);
  const monthTxs = personExpenses.filter((tx) => tx.month === month);
  const candidateMap = new Map();

  for (const tx of monthTxs) {
    const recurring = isRecurringTx(tx, contentRecurring, categoryRecurring);
    const med = categoryMedianOf(tx.categoryKey);
    const byThreshold = tx.abs >= settings.largeExpenseThreshold;
    const byMedian = med != null && tx.abs >= med * settings.largeExpenseMedianMultiple;
    if (!recurring && (byThreshold || byMedian)) addReason(candidateMap, tx, REASON.LARGE);

    const seenBefore = personExpenses.some((other) => other.contentKey === tx.contentKey && other.month < month);
    if (!seenBefore) addReason(candidateMap, tx, REASON.FIRST_MERCHANT);
  }

  const priorWindow = monthsEndingAt(shiftMonth(month, -1), settings.recurringWindowMonths);
  for (const [category, txs] of groupBy(personExpenses, (tx) => tx.categoryKey)) {
    const currentTxs = txs.filter((tx) => tx.month === month);
    if (currentTxs.length === 0) continue;
    const activePrior = priorWindow.filter((prior) => txs.some((tx) => tx.month === prior));
    if (activePrior.length === 0) continue;
    const pastAvg =
      activePrior.reduce((sum, prior) => sum + txs.filter((tx) => tx.month === prior).reduce((inner, tx) => inner + tx.abs, 0), 0) /
      activePrior.length;
    if (!(pastAvg > 0)) continue;
    const currentTotal = currentTxs.reduce((sum, tx) => sum + tx.abs, 0);
    // 過去平均の categorySpikeRatio 倍以上を「大きく上回った」とする。
    if (currentTotal < pastAvg * settings.categorySpikeRatio - 1e-9) continue;
    for (const tx of pushingTransactions(currentTxs, pastAvg)) {
      addReason(candidateMap, tx, REASON.CATEGORY_SPIKE);
    }
  }

  const duplicateIds = clusterDuplicates(monthTxs, settings.amountTolerance, true);
  for (const tx of monthTxs) {
    if (duplicateIds.has(tx.id)) addReason(candidateMap, tx, REASON.DUPLICATE);
  }

  for (const txs of groupBy(personExpenses, (tx) => tx.contentKey).values()) {
    if (!isNewSubscription(txs, month, settings)) continue;
    const current = txs.filter((tx) => tx.month === month);
    for (const tx of current) addReason(candidateMap, tx, REASON.NEW_SUBSCRIPTION);
  }

  bucket.frequent = buildFrequentGroups(personExpenses, person, month, settings, datasetMonths, candidateMap);

  for (const candidate of candidateMap.values()) {
    if (candidate.reasons.includes(REASON.LARGE)) bucket.large.push(candidate);
    if (candidate.reasons.includes(REASON.FIRST_MERCHANT)) bucket.firstMerchant.push(candidate);
    if (candidate.reasons.includes(REASON.CATEGORY_SPIKE)) bucket.categorySpike.push(candidate);
    if (candidate.reasons.includes(REASON.DUPLICATE)) bucket.duplicate.push(candidate);
    if (candidate.reasons.includes(REASON.NEW_SUBSCRIPTION)) bucket.newSubscription.push(candidate);
    allExpenseCandidates.set(candidate.id, candidate);
  }

  for (const key of ["large", "firstMerchant", "categorySpike", "duplicate", "newSubscription"]) {
    bucket[key].sort(byAmountDesc);
  }
  return bucket;
}

function buildPersonIncome(personIncomes, person, month, settings, allExpenses, allIncomeCandidates) {
  const bucket = emptyIncomeBucket();
  const candidateMap = new Map();
  const monthTxs = personIncomes.filter((tx) => tx.month === month);

  for (const [key, txs] of groupBy(personIncomes, (tx) => tx.contentKey)) {
    const expected = expectedRegularAmount(txs, month, settings);
    const current = txs.filter((tx) => tx.month === month);
    const currentTotal = current.reduce((sum, tx) => sum + tx.abs, 0);
    const display = (current[0] || txs[txs.length - 1] || {}).content || key;
    const sample = current[0] || txs[txs.length - 1];

    if (expected != null && current.length === 0) {
      bucket.missingRegular.push({
        id: `missing:${month}:${person}:income:${key}`,
        virtual: true,
        group: false,
        person,
        direction: "income",
        month,
        date: "",
        content: display,
        amount: null,
        abs: expected,
        expectedAmount: expected,
        majorCategory: sample?.majorCategory || "",
        minorCategory: sample?.minorCategory || "",
        categoryKey: sample?.categoryKey || key,
        reasons: [REASON.MISSING_REGULAR_INCOME],
        hints: incomeAutoHints(sample || { content: display }),
        pairedExpenses: [],
        memo: "",
      });
      continue;
    }

    if (current.length === 0) continue;

    if (expected != null && !withinTolerance(currentTotal, expected, settings.amountTolerance)) {
      for (const tx of current) {
        addReason(candidateMap, tx, REASON.REGULAR_INCOME_AMOUNT_DIFF, {
          hints: incomeAutoHints(tx),
          expectedAmount: expected,
        });
      }
      continue;
    }

    if (expected != null) continue;

    for (const tx of current) {
      const hints = incomeAutoHints(tx);
      addReason(candidateMap, tx, REASON.ONE_OFF_INCOME, { hints });
      const seenBefore = personIncomes.some((other) => other.contentKey === tx.contentKey && other.month < month);
      if (!seenBefore) addReason(candidateMap, tx, REASON.FIRST_INCOME_SOURCE, { hints });
    }
  }

  const duplicateIds = clusterDuplicates(monthTxs, settings.amountTolerance, false);
  for (const tx of monthTxs) {
    if (!duplicateIds.has(tx.id)) continue;
    addReason(candidateMap, tx, REASON.DUPLICATE_INCOME, { hints: incomeAutoHints(tx) });
  }

  for (const tx of monthTxs) {
    const match = findTransferMatch(tx, allExpenses, settings.transferDayWindow);
    if (!match) continue;
    const hints = incomeAutoHints(tx);
    if (!hints.includes(HINT.TRANSFER)) hints.push(HINT.TRANSFER);
    addReason(candidateMap, tx, REASON.TRANSFER_SUSPECT, {
      hints,
      pairedExpenses: [
        {
          id: match.id,
          date: match.date,
          content: match.content,
          amount: match.amount,
          person: match.person,
        },
      ],
    });
  }

  for (const candidate of candidateMap.values()) {
    if (candidate.reasons.includes(REASON.ONE_OFF_INCOME)) bucket.oneOff.push(candidate);
    if (candidate.reasons.includes(REASON.FIRST_INCOME_SOURCE)) bucket.firstSource.push(candidate);
    if (candidate.reasons.includes(REASON.REGULAR_INCOME_AMOUNT_DIFF)) bucket.regularChanged.push(candidate);
    if (candidate.reasons.includes(REASON.DUPLICATE_INCOME)) bucket.duplicate.push(candidate);
    if (candidate.reasons.includes(REASON.TRANSFER_SUSPECT)) bucket.transferSuspect.push(candidate);
    allIncomeCandidates.set(candidate.id, candidate);
  }

  for (const key of ["oneOff", "firstSource", "regularChanged", "missingRegular", "duplicate", "transferSuspect"]) {
    bucket[key].sort(byAmountDesc);
  }
  return bucket;
}

/**
 * Review candidates for one month. `expenses` and `incomes` are keyed by
 * person (me / spouse / shared, plus unset when that person has a row).
 * The same numeric thresholds are applied to every person.
 */
export function buildReview(transactions, marks = {}, month, settingsInput = {}) {
  const settings = normalizeReviewSettings(settingsInput);
  const flows = annotate(transactions, marks);
  const datasetMonths = new Set(flows.map((tx) => tx.month));
  const expenses = flows.filter((tx) => tx.direction === "expense");
  const incomes = flows.filter((tx) => tx.direction === "income");

  const historyAmounts = new Map();
  for (const tx of expenses) {
    if (!(tx.month < month)) continue;
    if (!historyAmounts.has(tx.categoryKey)) historyAmounts.set(tx.categoryKey, []);
    historyAmounts.get(tx.categoryKey).push(tx.abs);
  }
  const categoryMedianOf = (categoryKey) => {
    const amounts = historyAmounts.get(categoryKey) || [];
    if (amounts.length < settings.medianSampleMin) return null;
    return median(amounts);
  };

  const people = [...REVIEW_PEOPLE, "unset"];
  const expenseBuckets = {};
  const incomeBuckets = {};
  const allExpenseCandidates = new Map();
  const allIncomeCandidates = new Map();

  for (const person of people) {
    expenseBuckets[person] = buildPersonExpense(
      expenses.filter((tx) => tx.person === person),
      person,
      month,
      settings,
      datasetMonths,
      categoryMedianOf,
      allExpenseCandidates
    );
    incomeBuckets[person] = buildPersonIncome(
      incomes.filter((tx) => tx.person === person),
      person,
      month,
      settings,
      expenses,
      allIncomeCandidates
    );
  }

  if (!bucketHasRows(expenseBuckets.unset, incomeBuckets.unset)) {
    delete expenseBuckets.unset;
    delete incomeBuckets.unset;
  }

  return {
    month,
    settings,
    expenses: expenseBuckets,
    incomes: incomeBuckets,
  };
}

function personLabel(person) {
  return PERSON_LABELS_JA[person] || (person === "unset" ? "未設定" : person);
}

/**
 * Rows whose saved status is 要相談, one row per candidate id, grouped
 * naturally by person because the caller can sort. Expense and income are
 * both included. Group rows (少額頻出) use the group id; member rows use
 * the transaction id, so each can be discussed on its own.
 */
export function collectDiscussItems(review, reviews = {}) {
  const items = [];
  const seen = new Set();
  const people = [...REVIEW_PEOPLE, "unset"];

  const push = (person, direction, item) => {
    if (!item || seen.has(item.id)) return;
    const state = reviews[item.id];
    if (!state || state.status !== REVIEW_STATUS.DISCUSS) return;
    seen.add(item.id);
    const reasonLabels = (item.reasons || []).map((reason) => REASON_LABELS_JA[reason] || reason);
    items.push({
      id: item.id,
      month: item.month || review.month,
      direction,
      directionLabel: direction === "income" ? "入金" : "出金",
      person,
      personLabel: personLabel(person),
      date: item.date || "",
      content: item.content || "",
      amount: item.amount ?? item.total ?? "",
      count: item.count || "",
      reasons: reasonLabels.join("、"),
      memo: state.memo || "",
      group: Boolean(item.group),
    });
  };

  for (const person of people) {
    const expenseBucket = review.expenses[person];
    if (expenseBucket) {
      for (const key of ["large", "firstMerchant", "categorySpike", "duplicate", "newSubscription"]) {
        for (const item of expenseBucket[key]) push(person, "expense", item);
      }
      for (const group of expenseBucket.frequent) {
        push(person, "expense", group);
        for (const tx of group.transactions) push(person, "expense", tx);
      }
    }
    const incomeBucket = review.incomes[person];
    if (incomeBucket) {
      for (const key of ["oneOff", "firstSource", "regularChanged", "missingRegular", "duplicate", "transferSuspect"]) {
        for (const item of incomeBucket[key]) push(person, "income", item);
      }
    }
  }

  return items;
}

function csvEscape(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

/** UTF-8 CSV of the 要相談 rows, for the monthly conversation. */
export function buildDiscussCsv(review, reviews = {}) {
  const header = ["月", "区分", "負担者", "日付", "内容", "金額（円）", "回数", "理由", "確認メモ"];
  const lines = [header.map(csvEscape).join(",")];
  for (const item of collectDiscussItems(review, reviews)) {
    lines.push(
      [item.month, item.directionLabel, item.personLabel, item.date, item.content, item.amount, item.count, item.reasons, item.memo]
        .map(csvEscape)
        .join(",")
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
