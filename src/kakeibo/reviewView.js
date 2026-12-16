/**
 * Browser rendering for the monthly review list.
 * Detection lives in reviewCandidates.js; this file only draws it.
 */
import { PERSON_LABELS_JA } from "./aggregate.js";
import {
  REVIEW_PEOPLE,
  REVIEW_STATUS,
  REVIEW_STATUS_LABELS,
  EXPENSE_REVIEW_STATUSES,
  INCOME_REVIEW_STATUSES,
  REASON_LABELS_JA,
  HINT_LABELS_JA,
  collectDiscussItems,
  buildDiscussCsv,
} from "./reviewCandidates.js";

const EXPENSE_SECTIONS = [
  ["large", "高額な単発"],
  ["firstMerchant", "初めての店"],
  ["categorySpike", "カテゴリ急増の押し上げ"],
  ["duplicate", "重複の疑い"],
  ["frequent", "少額でも頻度が高い"],
  ["newSubscription", "新しく始まった定期課金の可能性"],
];

const INCOME_SECTIONS = [
  ["oneOff", "臨時・単発の入金"],
  ["firstSource", "初めての入金元"],
  ["regularChanged", "定期入金の金額が違う"],
  ["missingRegular", "定期入金がない"],
  ["duplicate", "重複の疑い"],
  ["transferSuspect", "振替の可能性"],
];

const ui = { ctx: null, root: null, expanded: new Set(), mode: "all", settingsOpen: false };

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function yen(value) {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  const rounded = Math.round(Number(value));
  const sign = rounded < 0 ? "-" : "";
  return `${sign}¥${Math.abs(rounded).toLocaleString("ja-JP")}`;
}

function signedYen(value) {
  if (value == null || Number.isNaN(Number(value))) return "—";
  const rounded = Math.round(Number(value));
  if (rounded === 0) return "±¥0";
  const sign = rounded > 0 ? "+" : "-";
  return `${sign}¥${Math.abs(rounded).toLocaleString("ja-JP")}`;
}

function personLabel(person) {
  return PERSON_LABELS_JA[person] || "未設定";
}

function statusOf(reviews, id) {
  return reviews[id]?.status || REVIEW_STATUS.UNCHECKED;
}

function memoOf(reviews, id) {
  return reviews[id]?.memo || "";
}

function statusButtons(id, direction, reviews) {
  const current = statusOf(reviews, id);
  const statuses = direction === "income" ? INCOME_REVIEW_STATUSES : EXPENSE_REVIEW_STATUSES;
  return `<div class="status-buttons">${statuses
    .map(
      (status) =>
        `<button type="button" data-action="status" data-id="${escapeHtml(id)}" data-status="${status}" class="${current === status ? "is-selected" : ""}" aria-pressed="${current === status}">${escapeHtml(REVIEW_STATUS_LABELS[status])}</button>`
    )
    .join("")}</div>`;
}

function memoField(id, reviews) {
  return `<input class="review-memo" data-id="${escapeHtml(id)}" type="text" value="${escapeHtml(memoOf(reviews, id))}" placeholder="メモ" />`;
}

function reasonBadges(reasons) {
  return (reasons || [])
    .map((reason) => `<span class="badge">${escapeHtml(REASON_LABELS_JA[reason] || reason)}</span>`)
    .join("");
}

function hintBadges(hints) {
  return (hints || []).map((hint) => `<span class="badge hint">${escapeHtml(HINT_LABELS_JA[hint] || hint)}</span>`).join("");
}

function candidateRow(item, reviews, direction) {
  const amount = item.amount == null ? (item.expectedAmount != null ? `見込み ${yen(item.expectedAmount)}` : "—") : yen(item.amount);
  const amountClass = item.amount == null ? "" : item.amount < 0 ? "neg" : "pos";
  const when = item.date || (item.virtual ? "この月にはない" : "");
  const category = [item.majorCategory, item.minorCategory].filter(Boolean).join(" / ");
  const paired = (item.pairedExpenses || [])
    .map((pair) => `${pair.date} ${pair.content} ${yen(pair.amount)}`)
    .join("、");
  const transfer = item.pairedExpenses && item.pairedExpenses.length
    ? `<p class="transfer-hint">近い日付に同額の出金があります（${escapeHtml(paired)}）。対象外にしますか？
        <button type="button" data-action="exclude" data-ids="${escapeHtml([item.id, ...item.pairedExpenses.map((pair) => pair.id)].join(","))}">対象外にする</button>
      </p>`
    : "";
  const expected =
    item.expectedAmount != null && item.amount != null
      ? `<span class="hint">これまでの中央値 ${yen(item.expectedAmount)}</span>`
      : "";
  return `<article class="review-row">
    <div class="review-main">
      <span class="review-date">${escapeHtml(when)}</span>
      <strong>${escapeHtml(item.content || "(内容なし)")}</strong>
      <span class="num ${amountClass}">${escapeHtml(amount)}</span>
      ${category ? `<span class="review-cat">${escapeHtml(category)}</span>` : ""}
      ${reasonBadges(item.reasons)}
      ${hintBadges(item.hints)}
      ${expected}
    </div>
    ${transfer}
    ${statusButtons(item.id, direction, reviews)}
    ${memoField(item.id, reviews)}
  </article>`;
}

function frequentComparison(group) {
  const prev = group.prev
    ? `前月 ${group.prev.count}回 ${yen(group.prev.total)}（${signedYen(group.total - group.prev.total)}）`
    : "前月 比較なし";
  const past = group.past
    ? `過去平均 ${yen(group.past.avgTotal)}（${signedYen(group.total - group.past.avgTotal)}）`
    : "過去平均 比較なし";
  return `${group.content} / ${group.count}回 / ${yen(group.total)} / 平均 ${yen(group.average)} / ${prev} / ${past}`;
}

function frequentRow(group, reviews) {
  const open = ui.expanded.has(group.id);
  const children = (group.transactions || []).map((tx) => candidateRow(tx, reviews, "expense")).join("");
  return `<article class="review-group">
    <button type="button" class="group-toggle" data-action="toggle" data-id="${escapeHtml(group.id)}" aria-expanded="${open}">
      ${escapeHtml(frequentComparison(group))}
    </button>
    ${statusButtons(group.id, "expense", reviews)}
    ${memoField(group.id, reviews)}
    <div class="review-children ${open ? "" : "hidden"}">${children}</div>
  </article>`;
}

function sectionBody(items, reviews, direction, sectionKey) {
  if (!items || items.length === 0) return "";
  if (sectionKey === "frequent") return items.map((group) => frequentRow(group, reviews)).join("");
  return items.map((item) => candidateRow(item, reviews, direction)).join("");
}

function personColumn(person, bucket, sections, reviews, direction) {
  const blocks = sections
    .map(([key, label]) => {
      const items = bucket[key] || [];
      if (items.length === 0) return `<p class="muted-line">${escapeHtml(label)}: なし</p>`;
      return `<h4>${escapeHtml(label)} <span class="count">${items.length}</span></h4>${sectionBody(items, reviews, direction, key)}`;
    })
    .join("");
  const total = sections.reduce((sum, [key]) => sum + ((bucket[key] || []).length), 0);
  return `<div class="person-column">
    <h3>${escapeHtml(personLabel(person))} <span class="count">${total}</span></h3>
    ${blocks}
  </div>`;
}

function peopleFor(review, side) {
  const people = [...REVIEW_PEOPLE];
  if (review[side].unset) people.push("unset");
  return people;
}

function directionBoard(title, review, side, sections, reviews, direction) {
  const columns = peopleFor(review, side)
    .map((person) => personColumn(person, review[side][person], sections, reviews, direction))
    .join("");
  return `<h3 class="direction-title">${title}</h3><div class="person-columns">${columns}</div>`;
}

function discussBoard(review, reviews) {
  const items = collectDiscussItems(review, reviews);
  const directions = [
    ["出金", "expense"],
    ["入金", "income"],
  ];
  const body = directions
    .map(([label, direction]) => {
      const rows = items.filter((item) => item.direction === direction);
      const people = [...REVIEW_PEOPLE];
      if (rows.some((item) => item.person === "unset")) people.push("unset");
      const columns = people
        .map((person) => {
          const mine = rows.filter((item) => item.person === person);
          const list = mine.length
            ? `<ul class="discuss-list">${mine
                .map(
                  (item) =>
                    `<li><span>${escapeHtml(item.date)}</span> <strong>${escapeHtml(item.content)}</strong> <span class="num">${escapeHtml(yen(item.amount))}</span> ${item.count ? `<span>${escapeHtml(item.count)}回</span>` : ""} <span>${escapeHtml(item.reasons)}</span> ${item.memo ? `<span>メモ: ${escapeHtml(item.memo)}</span>` : ""}</li>`
                )
                .join("")}</ul>`
            : `<p class="muted-line">なし</p>`;
          return `<div class="person-column"><h3>${escapeHtml(personLabel(person))} <span class="count">${mine.length}</span></h3>${list}</div>`;
        })
        .join("");
      return `<h3 class="direction-title">${label}</h3><div class="person-columns">${columns}</div>`;
    })
    .join("");
  return `<div id="discuss-panel" class="${ui.mode === "discuss" ? "" : "screen-only-hidden"}">
    <h3>要相談（${escapeHtml(review.month)}）</h3>
    ${items.length === 0 ? `<p>要相談の行はありません。</p>` : body}
  </div>`;
}

function settingsForm(settings) {
  const tolerancePercent = Math.round(settings.amountTolerance * 1000) / 10;
  const fields = [
    ["recurringWindowMonths", "直近の窓（か月）", settings.recurringWindowMonths, "1", "1"],
    ["recurringMinMonths", "定期とみなす月数", settings.recurringMinMonths, "1", "1"],
    ["amountTolerancePercent", "金額の許容差（%）", tolerancePercent, "0.1", "0"],
    ["largeExpenseThreshold", "高額の閾値（円）", settings.largeExpenseThreshold, "100", "0"],
    ["frequentCountThreshold", "少額頻出の回数 N", settings.frequentCountThreshold, "1", "1"],
    ["frequentAmountThreshold", "少額頻出の月合計 M（円）", settings.frequentAmountThreshold, "100", "0"],
    ["categorySpikeRatio", "カテゴリ急増の倍率", settings.categorySpikeRatio, "0.1", "1"],
    ["transferDayWindow", "振替疑いの日数", settings.transferDayWindow, "1", "0"],
  ];
  return `<details class="review-settings" ${ui.settingsOpen ? "open" : ""}>
    <summary>判定の閾値</summary>
    <div class="settings-grid">
      ${fields
        .map(
          ([key, label, value, step, min]) =>
            `<label>${escapeHtml(label)}<input data-setting="${key}" type="number" min="${min}" step="${step}" value="${escapeHtml(value)}" /></label>`
        )
        .join("")}
    </div>
    <p class="hint">直近の窓のうち指定月数以上、同じ店（または同じカテゴリ）で月合計が許容差以内なら定期的として候補から外します。月の回数が N 以上の店は、金額が一定でも外しません。高額は閾値以上、またはカテゴリ中央値の3倍以上です。</p>
  </details>`;
}

function readSettings(root) {
  const value = (key) => root.querySelector(`[data-setting='${key}']`)?.value;
  return {
    recurringWindowMonths: value("recurringWindowMonths"),
    recurringMinMonths: value("recurringMinMonths"),
    amountTolerance: Number(value("amountTolerancePercent")) / 100,
    largeExpenseThreshold: value("largeExpenseThreshold"),
    frequentCountThreshold: value("frequentCountThreshold"),
    frequentAmountThreshold: value("frequentAmountThreshold"),
    categorySpikeRatio: value("categorySpikeRatio"),
    transferDayWindow: value("transferDayWindow"),
  };
}

function renderHtml(ctx) {
  const { review, reviews, settings, monthOptions } = ctx;
  const month = review.month;
  const options = monthOptions
    .map((item) => `<option value="${escapeHtml(item)}" ${item === month ? "selected" : ""}>${escapeHtml(item)}</option>`)
    .join("");
  const board =
    ui.mode === "discuss"
      ? ""
      : `<div class="review-board">
          ${directionBoard("出金", review, "expenses", EXPENSE_SECTIONS, reviews, "expense")}
          ${directionBoard("入金", review, "incomes", INCOME_SECTIONS, reviews, "income")}
        </div>`;
  return `<div class="review-toolbar">
      <label>月 <select data-role="review-month">${options}</select></label>
      <button type="button" data-action="mode" data-mode="all" class="${ui.mode === "all" ? "is-selected" : ""}">すべての候補</button>
      <button type="button" data-action="mode" data-mode="discuss" class="${ui.mode === "discuss" ? "is-selected" : ""}">要相談だけ</button>
      <button type="button" data-action="print">要相談を印刷</button>
      <button type="button" data-action="export-discuss">要相談CSV</button>
    </div>
    ${settingsForm(settings)}
    <p class="hint">夫・妻・共通に同じ閾値を使っています。出金と入金は分けて、同じ並びで出しています。給与・返金・振替の表示は自動判定の候補で、集計に入れるかは負担者マーク（対象外を含む）に従います。確認ステータスとメモは全データCSVに保存されます。</p>
    ${board}
    ${discussBoard(review, reviews)}`;
}

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function onClick(event) {
  const button = event.target.closest("button");
  if (!button || !ui.ctx) return;
  const action = button.dataset.action;
  if (action === "toggle") {
    if (ui.expanded.has(button.dataset.id)) ui.expanded.delete(button.dataset.id);
    else ui.expanded.add(button.dataset.id);
    renderReview(ui.root, ui.ctx);
    return;
  }
  if (action === "status") {
    ui.ctx.onReviewChange(button.dataset.id, { status: button.dataset.status });
    return;
  }
  if (action === "exclude") {
    ui.ctx.onExclude(button.dataset.ids.split(",").filter(Boolean));
    return;
  }
  if (action === "mode") {
    ui.mode = button.dataset.mode;
    renderReview(ui.root, ui.ctx);
    return;
  }
  if (action === "print") {
    document.body.classList.add("printing-discuss");
    window.print();
    document.body.classList.remove("printing-discuss");
    return;
  }
  if (action === "export-discuss") {
    const { review, reviews } = ui.ctx;
    download(`kakeibo-discuss-${review.month}.csv`, buildDiscussCsv(review, reviews), "text/csv");
  }
}

function onInput(event) {
  if (!ui.ctx || !event.target.classList.contains("review-memo")) return;
  ui.ctx.onReviewChange(event.target.dataset.id, { memo: event.target.value }, { render: false });
}

function onChange(event) {
  if (!ui.ctx) return;
  if (event.target.dataset.role === "review-month") {
    ui.ctx.onMonthChange(event.target.value);
    return;
  }
  if (event.target.dataset.setting) {
    ui.settingsOpen = true;
    ui.ctx.onSettingsChange(readSettings(ui.root));
  }
}

export function renderReview(root, ctx) {
  ui.ctx = ctx;
  ui.root = root;
  root.innerHTML = renderHtml(ctx);
  if (root.dataset.wired !== "1") {
    root.dataset.wired = "1";
    root.addEventListener("click", onClick);
    root.addEventListener("input", onInput);
    root.addEventListener("change", onChange);
    root.addEventListener("toggle", (event) => {
      if (event.target.classList?.contains("review-settings")) ui.settingsOpen = event.target.open;
    });
  }
}
