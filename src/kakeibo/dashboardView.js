/**
 * Browser rendering for the kakeibo dashboard. Numbers come from dashboard.js.
 */
import {
  PERSON_ME,
  PERSON_SPOUSE,
  PERSON_SHARED,
  PERSON_KEYS,
  PERSON_LABELS_JA,
} from "./aggregate.js";
import { DASHBOARD_SCOPES, SCOPE_LABELS_JA } from "./dashboard.js";

const PERSON_COLORS = {
  [PERSON_ME]: "#2266cc",
  [PERSON_SPOUSE]: "#c0392b",
  [PERSON_SHARED]: "#1e7a46",
};

const ui = { ctx: null, root: null };

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function yen(value) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  const rounded = Math.round(Number(value));
  const sign = rounded < 0 ? "-" : "";
  return `${sign}¥${Math.abs(rounded).toLocaleString("ja-JP")}`;
}

function signedYen(value) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  const rounded = Math.round(Number(value));
  if (rounded === 0) return "¥0";
  const sign = rounded > 0 ? "+" : "-";
  return `${sign}¥${Math.abs(rounded).toLocaleString("ja-JP")}`;
}

function formatShare(ratio) {
  if (ratio == null || Number.isNaN(Number(ratio))) return "—";
  return `${Math.round(Number(ratio) * 1000) / 10}%`;
}

function formatRate(rate) {
  if (rate == null || Number.isNaN(Number(rate))) return "—";
  const value = Math.round(Number(rate) * 1000) / 10;
  const sign = value > 0 ? "+" : "";
  return `${sign}${value}%`;
}

function shortYen(value) {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  if (abs >= 10000) {
    const man = abs / 10000;
    const text = man >= 10 ? String(Math.round(man)) : String(Math.round(man * 10) / 10);
    return `${sign}${text}万`;
  }
  return `${sign}${abs.toLocaleString("ja-JP")}`;
}

function monthIndex(month) {
  const [year, mm] = month.split("-").map(Number);
  return year * 12 + (mm - 1);
}

function lineChartSvg(series, selectedMonth) {
  if (!series.length) return `<p class="hint">この範囲にはグラフにする月がありません。</p>`;

  const width = 680;
  const height = 280;
  const pad = { l: 58, r: 64, t: 18, b: 56 };
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const values = series.flatMap((row) => [row.income, row.expense, row.balance]);
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const start = monthIndex(series[0].month);
  const end = monthIndex(series[series.length - 1].month);
  const span = end - start;
  const x = (month) => (span === 0 ? pad.l + innerW / 2 : pad.l + ((monthIndex(month) - start) / span) * innerW);
  const y = (value) => pad.t + ((max - value) / (max - min)) * innerH;
  const path = (key) =>
    series.map((row, index) => `${index === 0 ? "M" : "L"}${x(row.month).toFixed(1)},${y(row[key]).toFixed(1)}`).join(" ");

  const ticks = [];
  for (let i = 0; i <= 4; i += 1) {
    const value = min + ((max - min) * i) / 4;
    const yy = y(value);
    ticks.push(
      `<line x1="${pad.l}" y1="${yy.toFixed(1)}" x2="${width - pad.r}" y2="${yy.toFixed(1)}" stroke="#eee" />` +
        `<text x="${pad.l - 6}" y="${(yy + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#666">${escapeHtml(shortYen(value))}</text>`
    );
  }
  const zero =
    min < 0 && max > 0
      ? `<line x1="${pad.l}" y1="${y(0).toFixed(1)}" x2="${width - pad.r}" y2="${y(0).toFixed(1)}" stroke="#bbb" />`
      : "";
  const axisY = pad.t + innerH;
  const labels = series
    .map((row) => {
      const selected = row.month === selectedMonth;
      const xx = x(row.month).toFixed(1);
      return `<text x="0" y="0" font-size="10" fill="${selected ? "#111" : "#777"}" font-weight="${selected ? "700" : "400"}" text-anchor="start" transform="translate(${xx},${(axisY + 10).toFixed(1)}) rotate(40)">${escapeHtml(row.month.slice(2))}</text>`;
    })
    .join("");
  const marker =
    selectedMonth && series.some((row) => row.month === selectedMonth)
      ? `<line x1="${x(selectedMonth).toFixed(1)}" y1="${pad.t}" x2="${x(selectedMonth).toFixed(1)}" y2="${(pad.t + innerH).toFixed(1)}" stroke="#9bbcf0" stroke-dasharray="3 3" />`
      : "";
  const colors = { expense: "#c0392b", income: "#1e7a46", balance: "#2266cc" };
  const lines = ["expense", "income", "balance"]
    .map((key) => `<path d="${path(key)}" fill="none" stroke="${colors[key]}" stroke-width="2" />`)
    .join("");
  const dots = series
    .map((row) =>
      ["expense", "income", "balance"]
        .map(
          (key) =>
            `<circle cx="${x(row.month).toFixed(1)}" cy="${y(row[key]).toFixed(1)}" r="2.6" fill="${colors[key]}" />`
        )
        .join("")
    )
    .join("");

  return `<svg class="dash-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="月別の出金、入金、収支">${ticks.join("")}${zero}${marker}${lines}${dots}${labels}</svg>
    <p class="chart-legend"><span class="swatch expense"></span>出金 <span class="swatch income"></span>入金 <span class="swatch balance"></span>収支</p>`;
}

function seriesTable(series) {
  if (!series.length) return "";
  const rows = series
    .map(
      (row) => `<tr>
        <td>${escapeHtml(row.month)}</td>
        <td class="num pos">${yen(row.income)}</td>
        <td class="num neg">${yen(row.expense)}</td>
        <td class="num">${signedYen(row.balance)}</td>
        <td class="num">${row.savingsRate == null ? "算出不可" : formatShare(row.savingsRate)}</td>
      </tr>`
    )
    .join("");
  return `<table class="dash-table">
    <thead><tr><th>月</th><th>入金</th><th>出金</th><th>収支</th><th>貯蓄率</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function yoyBlock(yoy) {
  if (!yoy) return "";
  const line = (label, row) => {
    if (!row.hasPrior) {
      return `<tr><th>${label}</th><td colspan="4">比較なし</td></tr>`;
    }
    const rate = row.rateLabel || formatRate(row.rate);
    return `<tr>
      <th>${label}</th>
      <td class="num">${yen(row.priorAmount)}</td>
      <td class="num">${yen(row.currentAmount)}</td>
      <td class="num">${signedYen(row.delta)}</td>
      <td class="num">${escapeHtml(rate)}</td>
    </tr>`;
  };
  return `<table class="dash-table yoy-table">
    <thead><tr><th></th><th>前年同月</th><th>今年</th><th>増減</th><th>増減率</th></tr></thead>
    <tbody>
      ${line("出金", yoy.expense)}
      ${line("入金", yoy.income)}
      ${line("収支", yoy.balance)}
    </tbody>
  </table>`;
}

function stackedBar(block) {
  if (!(block.total > 0)) return `<p class="hint">この月の金額がないため、割合はありません。</p>`;
  let cursor = 0;
  const rects = PERSON_KEYS.map((person) => {
    const ratio = block.ratio[person] || 0;
    const width = Math.max(0, ratio * 100);
    const rect = `<rect x="${cursor}" y="0" width="${width}" height="18" fill="${PERSON_COLORS[person]}"><title>${escapeHtml(PERSON_LABELS_JA[person])} ${formatShare(ratio)}</title></rect>`;
    cursor += width;
    return rect;
  }).join("");
  return `<svg class="share-bar" viewBox="0 0 100 18" preserveAspectRatio="none" role="img" aria-label="負担割合">${rects}</svg>`;
}

function shareNumbers(block) {
  const rows = PERSON_KEYS.map(
    (person) => `<tr>
      <td><span class="swatch" style="background:${PERSON_COLORS[person]}"></span>${escapeHtml(PERSON_LABELS_JA[person])}</td>
      <td class="num">${yen(block.amounts[person])}</td>
      <td class="num">${formatShare(block.ratio[person])}</td>
    </tr>`
  ).join("");
  return `<table class="dash-table share-table"><tbody>${rows}</tbody></table>`;
}

function burdenBlock(burden) {
  if (!burden) return "";
  const expenseSplit =
    burden.expense.total > 0
      ? `共通を折半すると 夫 ${formatShare(burden.expense.splitHalfRatio[PERSON_ME])} / 妻 ${formatShare(burden.expense.splitHalfRatio[PERSON_SPOUSE])}`
      : "出金がないため、折半後の割合はありません。";
  const unmarked = [
    burden.unmarkedExpense ? `未設定の出金 ${yen(burden.unmarkedExpense)} は割合に含めていません。` : "",
    burden.unmarkedIncome ? `未設定の入金 ${yen(burden.unmarkedIncome)} は割合に含めていません。` : "",
  ]
    .filter(Boolean)
    .join("");
  return `<div class="share-grid">
    <div>
      <h3>出金の負担</h3>
      ${stackedBar(burden.expense)}
      ${shareNumbers(burden.expense)}
      <p class="hint">${escapeHtml(expenseSplit)}</p>
    </div>
    <div>
      <h3>入金の割合</h3>
      ${stackedBar(burden.income)}
      ${shareNumbers(burden.income)}
      <p class="hint">入金の夫・妻・共通の比です。出金の負担と比べられます。</p>
    </div>
  </div>
  ${unmarked ? `<p class="hint">${escapeHtml(unmarked)}</p>` : ""}`;
}

function budgetSection(model, budgets, categoryNames) {
  const alerts = (model.budgets || []).filter((row) => row.level === "over" || row.level === "warn");
  const alertHtml = (model.budgets || [])
    .map((row) => {
      const levelLabel = row.level === "over" ? "超過" : row.level === "warn" ? "80%到達" : "範囲内";
      return `<li class="budget-row level-${row.level}">
        <span>${escapeHtml(row.kind === "person" ? `${row.label}の出金` : row.label)}</span>
        <span class="num">${yen(row.amount)} / ${yen(row.budget)}（${formatShare(row.ratio)}）</span>
        <strong>${levelLabel}</strong>
      </li>`;
    })
    .join("");
  const summary = !model.budgets || model.budgets.length === 0
    ? `<p class="hint">月次予算は未設定です。下の欄にカテゴリ別・人別の出金予算を入れると、超過と80%到達を表示します。</p>`
    : alerts.length === 0
      ? `<p class="hint">設定した予算に対して、超過も80%到達もありません。</p>`
      : "";

  const categoryRows = Object.entries(budgets.categories || {})
    .map(
      ([name, amount]) => `<div class="budget-edit">
        <span>${escapeHtml(name)}</span>
        <input data-role="category-budget" data-name="${escapeHtml(name)}" type="number" min="1" step="100" value="${escapeHtml(amount)}" />
        <button type="button" data-action="remove-budget-category" data-name="${escapeHtml(name)}">削除</button>
      </div>`
    )
    .join("");
  const personInputs = PERSON_KEYS.map(
    (person) => `<label>${escapeHtml(PERSON_LABELS_JA[person])}
      <input data-role="person-budget" data-person="${person}" type="number" min="0" step="100" value="${escapeHtml(budgets.persons?.[person] || "")}" />
    </label>`
  ).join("");
  const options = categoryNames.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("");

  return `<div class="budget-block">
    <h3>出金の月次予算</h3>
    ${summary}
    ${alertHtml ? `<ul class="budget-list">${alertHtml}</ul>` : ""}
    ${categoryRows}
    <div class="budget-edit">
      <input data-role="new-category-name" list="budget-categories" type="text" placeholder="カテゴリ（例: 食費）" />
      <datalist id="budget-categories">${options}</datalist>
      <input data-role="new-category-amount" type="number" min="1" step="100" placeholder="月予算（円）" />
      <button type="button" data-action="add-budget-category">カテゴリ予算を追加</button>
    </div>
    <div class="budget-people">${personInputs}</div>
    <p class="hint">予算はこのブラウザの localStorage に保存します。80%以上を強調し、100%以上を超過として表示します。</p>
  </div>`;
}

function summaryCards(selected) {
  if (!selected) return `<p>この月の入出金はありません。</p>`;
  const savings = selected.savingsRate == null ? "算出不可（入金0円）" : formatShare(selected.savingsRate);
  const cards = [
    ["入金合計", yen(selected.income)],
    ["出金合計", yen(selected.expense)],
    ["収支", signedYen(selected.balance)],
    ["貯蓄率", savings],
  ];
  return `<div class="summary-cards">${cards
    .map(([label, value]) => `<div class="summary-card"><span>${label}</span><strong>${escapeHtml(value)}</strong></div>`)
    .join("")}</div>`;
}

function renderHtml(ctx) {
  const { model, monthOptions, scope, budgets, categoryNames } = ctx;
  const month = model.month || "";
  const scopeButtons = DASHBOARD_SCOPES.map(
    (key) =>
      `<button type="button" data-action="scope" data-scope="${key}" class="${scope === key ? "is-selected" : ""}" aria-pressed="${scope === key}">${escapeHtml(SCOPE_LABELS_JA[key])}</button>`
  ).join("");
  const monthOptionsHtml = monthOptions
    .map((item) => `<option value="${escapeHtml(item)}" ${item === month ? "selected" : ""}>${escapeHtml(item)}</option>`)
    .join("");

  return `<div class="dash-toolbar">
      <label>月 <select data-role="dashboard-month">${monthOptionsHtml}</select></label>
      <div class="scope-switch" role="group" aria-label="集計範囲">${scopeButtons}</div>
    </div>
    <p class="hint">対象外・振替・計算対象外は入金にも出金にも含めていません。グラフの点線は選択中の月です。</p>
    ${lineChartSvg(model.series, month)}
    <h3>${escapeHtml(month || "—")} の収支（${escapeHtml(SCOPE_LABELS_JA[scope] || scope)}）</h3>
    ${summaryCards(model.selected)}
    <h3>前年同月比</h3>
    ${yoyBlock(model.yoy)}
    <h3>夫婦の負担割合</h3>
    ${burdenBlock(model.burden)}
    ${seriesTable(model.series)}
    ${budgetSection(model, budgets, categoryNames)}`;
}

function readBudgets(root) {
  const categories = {};
  root.querySelectorAll("[data-role='category-budget']").forEach((input) => {
    const amount = Number(input.value);
    if (input.dataset.name && Number.isFinite(amount) && amount > 0) categories[input.dataset.name] = amount;
  });
  const persons = {};
  root.querySelectorAll("[data-role='person-budget']").forEach((input) => {
    const amount = Number(input.value);
    if (Number.isFinite(amount) && amount > 0) persons[input.dataset.person] = amount;
  });
  return { categories, persons };
}

function onClick(event) {
  const button = event.target.closest("button");
  if (!button || !ui.ctx) return;
  if (button.dataset.action === "scope") {
    ui.ctx.onScopeChange(button.dataset.scope);
    return;
  }
  if (button.dataset.action === "add-budget-category") {
    const name = ui.root.querySelector("[data-role='new-category-name']").value.trim();
    const amount = Number(ui.root.querySelector("[data-role='new-category-amount']").value);
    if (!name || !(amount > 0)) return;
    const next = readBudgets(ui.root);
    next.categories[name] = amount;
    ui.ctx.onBudgetsChange(next);
    return;
  }
  if (button.dataset.action === "remove-budget-category") {
    const next = readBudgets(ui.root);
    delete next.categories[button.dataset.name];
    ui.ctx.onBudgetsChange(next);
  }
}

function onChange(event) {
  if (!ui.ctx) return;
  const target = event.target;
  if (target.dataset.role === "dashboard-month") {
    ui.ctx.onMonthChange(target.value);
    return;
  }
  if (target.dataset.role === "category-budget" || target.dataset.role === "person-budget") {
    ui.ctx.onBudgetsChange(readBudgets(ui.root));
  }
}

export function renderDashboard(root, ctx) {
  ui.ctx = ctx;
  ui.root = root;
  root.innerHTML = renderHtml(ctx);
  if (root.dataset.wired !== "1") {
    root.dataset.wired = "1";
    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
  }
}
