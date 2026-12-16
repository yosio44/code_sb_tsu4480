/**
 * Month-level income, expense, and balance figures for the kakeibo dashboard.
 *
 * Pure functions: no DOM, no localStorage. The browser UI and the CLI both
 * call these. Expense eligibility stays in aggregate.js; this module adds
 * income and the comparisons the dashboard shows. It does not give advice
 * or forecast future months.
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

export const DASHBOARD_SCOPES = ["all", PERSON_ME, PERSON_SPOUSE, PERSON_SHARED];

/** Expense / budget ratio at which the UI should highlight a budget. */
export const BUDGET_WARN_RATIO = 0.8;

export const SCOPE_LABELS_JA = {
  all: "全体",
  [PERSON_ME]: PERSON_LABELS_JA[PERSON_ME],
  [PERSON_SPOUSE]: PERSON_LABELS_JA[PERSON_SPOUSE],
  [PERSON_SHARED]: PERSON_LABELS_JA[PERSON_SHARED],
};

/**
 * 収支 ÷ 入金. Null when income is 0 (or missing) so callers don't treat
 * "can't divide" as 0%.
 */
export function savingsRate(income, expense) {
  if (!(income > 0)) return null;
  return (income - expense) / income;
}

function hasMonth(byMonth, month) {
  return Object.prototype.hasOwnProperty.call(byMonth, month);
}

/** "2026-03" -> "2025-03". */
export function shiftYear(month, deltaYears) {
  const [year, mm] = String(month).split("-");
  return `${Number(year) + deltaYears}-${mm}`;
}

function countedDirection(tx) {
  if (isExpenseEligible(tx)) return "expense";
  if (isIncomeEligible(tx)) return "income";
  return null;
}

/**
 * Flows that enter dashboard totals: income or expense, and not manually
 * marked 除外. Transfers and 計算対象 = 0 never qualify.
 */
export function isDashboardFlow(tx, marks = {}) {
  if (!tx || marks[tx.id] === PERSON_EXCLUDED) return false;
  return countedDirection(tx) !== null;
}

function inScope(tx, marks, scope) {
  if (scope === "all" || !scope) return true;
  return marks[tx.id] === scope;
}

/**
 * @returns {{ months: string[], byMonth: Record<string, {month: string, income: number, expense: number, balance: number, savingsRate: number|null}>, series: object[] }}
 */
export function summarizeMonthlyFlows(transactions, marks = {}, scope = "all") {
  const byMonth = {};

  for (const tx of transactions) {
    if (!isDashboardFlow(tx, marks) || !inScope(tx, marks, scope)) continue;
    if (!byMonth[tx.month]) {
      byMonth[tx.month] = { month: tx.month, income: 0, expense: 0, balance: 0, savingsRate: null };
    }
    const bucket = byMonth[tx.month];
    if (tx.amount > 0) bucket.income += tx.amount;
    else bucket.expense += Math.abs(tx.amount);
  }

  const months = Object.keys(byMonth).sort();
  for (const month of months) {
    const bucket = byMonth[month];
    bucket.balance = bucket.income - bucket.expense;
    bucket.savingsRate = savingsRate(bucket.income, bucket.expense);
  }

  return {
    months,
    byMonth,
    series: months.map((month) => byMonth[month]),
  };
}

/**
 * Year-over-year comparison for one field (income, expense, or balance).
 * A missing prior-year month is 「比較なし」. A prior amount of exactly 0
 * still reports the amounts and the yen delta, but the rate is null
 * （前年は0円） because the ratio is undefined.
 */
export function compareYearOverYear(byMonth, month, field) {
  const priorMonth = shiftYear(month, -1);
  const currentAmount = hasMonth(byMonth, month) ? byMonth[month][field] : 0;

  if (!hasMonth(byMonth, priorMonth)) {
    return {
      field,
      month,
      priorMonth,
      hasPrior: false,
      currentAmount,
      priorAmount: null,
      delta: null,
      rate: null,
      comparisonLabel: "比較なし",
      rateLabel: "比較なし",
    };
  }

  const priorAmount = byMonth[priorMonth][field];
  const delta = currentAmount - priorAmount;
  if (priorAmount === 0) {
    return {
      field,
      month,
      priorMonth,
      hasPrior: true,
      currentAmount,
      priorAmount: 0,
      delta,
      rate: null,
      comparisonLabel: null,
      rateLabel: "前年は0円",
    };
  }

  return {
    field,
    month,
    priorMonth,
    hasPrior: true,
    currentAmount,
    priorAmount,
    delta,
    rate: delta / priorAmount,
    comparisonLabel: null,
    rateLabel: null,
  };
}

function ratioOrNull(part, total) {
  if (!(total > 0)) return null;
  return part / total;
}

function shareBlock(amounts) {
  const me = amounts[PERSON_ME];
  const spouse = amounts[PERSON_SPOUSE];
  const shared = amounts[PERSON_SHARED];
  const total = me + spouse + shared;
  return {
    amounts: { [PERSON_ME]: me, [PERSON_SPOUSE]: spouse, [PERSON_SHARED]: shared },
    total,
    ratio: {
      [PERSON_ME]: ratioOrNull(me, total),
      [PERSON_SPOUSE]: ratioOrNull(spouse, total),
      [PERSON_SHARED]: ratioOrNull(shared, total),
    },
    // 共有を折半したときの夫・妻の割合。共有が 0 でも同じ式で併記する。
    splitHalfRatio: {
      [PERSON_ME]: ratioOrNull(me + shared / 2, total),
      [PERSON_SPOUSE]: ratioOrNull(spouse + shared / 2, total),
    },
  };
}

/**
 * Selected month's expense and income split across 夫 / 妻 / 共通.
 * 除外・振替・計算対象外 are omitted. Unmarked flows are reported beside
 * the ratios and are not part of the denominator.
 */
export function burdenShare(transactions, marks = {}, month) {
  const expense = { [PERSON_ME]: 0, [PERSON_SPOUSE]: 0, [PERSON_SHARED]: 0 };
  const income = { [PERSON_ME]: 0, [PERSON_SPOUSE]: 0, [PERSON_SHARED]: 0 };
  let unmarkedExpense = 0;
  let unmarkedIncome = 0;

  for (const tx of transactions) {
    if (tx.month !== month || !isDashboardFlow(tx, marks)) continue;
    const person = marks[tx.id];
    const abs = Math.abs(tx.amount);
    const bucket = tx.amount > 0 ? income : expense;
    const unmarked = tx.amount > 0 ? "income" : "expense";
    if (PERSON_KEYS.includes(person)) {
      bucket[person] += abs;
    } else if (unmarked === "income") {
      unmarkedIncome += abs;
    } else {
      unmarkedExpense += abs;
    }
  }

  return {
    month,
    expense: shareBlock(expense),
    income: shareBlock(income),
    unmarkedExpense,
    unmarkedIncome,
  };
}

function categorySpend(tx, budgetName) {
  if (budgetName.includes("/")) {
    const minor = tx.minorCategory ? `${tx.majorCategory}/${tx.minorCategory}` : tx.majorCategory;
    return minor === budgetName;
  }
  return tx.majorCategory === budgetName;
}

function budgetLevel(amount, budget) {
  const ratio = amount / budget;
  if (ratio >= 1) return "over";
  if (ratio >= BUDGET_WARN_RATIO) return "warn";
  return "ok";
}

/**
 * Compare this month's expenses with user-entered monthly budgets.
 * Category budgets match 大項目, or 大項目/中項目 when the name contains "/".
 * Person budgets match 夫 / 妻 / 共通. A missing or non-positive budget is
 * not evaluated. Levels are facts about the ratio, not advice.
 *
 * @param {object} budgets - { categories: Record<string, number>, persons: Record<string, number> }
 */
export function evaluateBudgets(transactions, marks = {}, month, budgets = {}) {
  const categories = budgets.categories || {};
  const persons = budgets.persons || {};
  const rows = [];

  for (const [name, rawBudget] of Object.entries(categories)) {
    const budget = Number(rawBudget);
    if (!name || !Number.isFinite(budget) || budget <= 0) continue;
    let amount = 0;
    for (const tx of transactions) {
      if (tx.month !== month || !isExpenseEligible(tx) || marks[tx.id] === PERSON_EXCLUDED) continue;
      if (categorySpend(tx, name)) amount += Math.abs(tx.amount);
    }
    rows.push({
      kind: "category",
      key: name,
      label: name,
      amount,
      budget,
      ratio: amount / budget,
      level: budgetLevel(amount, budget),
    });
  }

  for (const person of PERSON_KEYS) {
    const budget = Number(persons[person]);
    if (!Number.isFinite(budget) || budget <= 0) continue;
    let amount = 0;
    for (const tx of transactions) {
      if (tx.month !== month || !isExpenseEligible(tx) || marks[tx.id] !== person) continue;
      amount += Math.abs(tx.amount);
    }
    rows.push({
      kind: "person",
      key: person,
      label: PERSON_LABELS_JA[person],
      amount,
      budget,
      ratio: amount / budget,
      level: budgetLevel(amount, budget),
    });
  }

  return rows;
}

/**
 * Bundle the figures the dashboard renders for one scope and month.
 * `month` falls back to the latest month that has a counted flow in scope.
 */
export function buildDashboard(transactions, marks = {}, options = {}) {
  const scope = options.scope || "all";
  const summary = summarizeMonthlyFlows(transactions, marks, scope);
  // Keep the caller's month even when this scope has no flows in it, so the
  // person toggle does not jump to a different month.
  const month = options.month || summary.months[summary.months.length - 1] || null;
  const selected = month
    ? summary.byMonth[month] || { month, income: 0, expense: 0, balance: 0, savingsRate: null }
    : null;
  const yoyMonth = month;
  const yoy = yoyMonth
    ? {
        income: compareYearOverYear(summary.byMonth, yoyMonth, "income"),
        expense: compareYearOverYear(summary.byMonth, yoyMonth, "expense"),
        balance: compareYearOverYear(summary.byMonth, yoyMonth, "balance"),
      }
    : null;

  return {
    scope,
    month,
    months: summary.months,
    series: summary.series,
    selected,
    yoy,
    burden: month ? burdenShare(transactions, marks, month) : null,
    budgets: month ? evaluateBudgets(transactions, marks, month, options.budgets || {}) : [],
  };
}
