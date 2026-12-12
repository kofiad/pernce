// SPDX-License-Identifier: AGPL-3.0-only
import type { BudgetWithProgress } from "../data/budgets";
import type { Messages } from "../i18n";
import { fmtShort } from "./money";

export type Health = "ok" | "near" | "over" | "unknown";

type Progress = Pick<BudgetWithProgress, "over" | "pct" | "missing">;

/** How to show a budget's spent and remaining (fmtShort / fmtMajor `exact`):
 * exact, so a whole-unit currency (JPY) shows cents if there are any, unless
 * spend in other currencies was converted in, which makes them estimates
 * shown in whole units. The limit is a stored amount, so always exact. */
export function budgetFigure(b: Pick<BudgetWithProgress, "convertedFrom">) {
  return { exact: b.convertedFrom.length === 0 };
}

/** Over the limit, past 70% of it, or on track. The artboard draws 70%
 * itself as on track and 77% as near the limit. With spending that has no
 * exchange rate, what's known is the least that was spent, and more can only
 * add to it: "over" and "near" still hold, but "on track" can't be told. */
export function healthOf(b: Progress): Health {
  return b.over ? "over" : b.pct > 70 ? "near" : b.missing.length > 0 ? "unknown" : "ok";
}

/** What was spent, or with a missing rate the least it can be: "$30+". */
export function spentText(amount: string, b: Pick<BudgetWithProgress, "missing">, t: Messages) {
  return b.missing.length > 0 ? t.budgets.atLeast(amount) : amount;
}

/** A budget's status line: "Over by $90", "Near limit · $45 left" (with a
 * missing rate, "up to $45"), "On track · $90 left", "Can't tell: no
 * exchange rate". */
export function statusLabel(b: Progress & Pick<BudgetWithProgress, "remaining" | "currency" | "convertedFrom">, t: Messages) {
  const state = healthOf(b);
  const left = fmtShort(b.remaining, b.currency, budgetFigure(b));
  return state === "over"
    ? t.budgets.overBy(spentText(fmtShort(-b.remaining, b.currency, budgetFigure(b)), b, t))
    : state === "unknown"
      ? t.budgets.cantTell
      : state === "near"
        ? t.budgets.nearLimit(b.missing.length > 0 ? t.budgets.atMost(left) : left)
        : t.budgets.onTrack(left);
}

/** The worst state among the budgets and its summary ("1 near limit · 1
 * over", "1 over budget", "All on track"). */
export function summarize(budgets: Progress[], t: Messages, { short = false } = {}) {
  const over = budgets.filter((b) => healthOf(b) === "over").length;
  const near = budgets.filter((b) => healthOf(b) === "near").length;
  const unknown = budgets.filter((b) => healthOf(b) === "unknown").length;
  const state: Health = over > 0 ? "over" : near > 0 ? "near" : unknown > 0 ? "unknown" : "ok";
  const parts = [
    near > 0 ? t.budgets.nearCount(near) : null,
    over > 0 ? (short || near > 0 || unknown > 0 ? t.budgets.overCount(over) : t.budgets.overBudgetCount(over)) : null,
    unknown > 0 ? t.budgets.cantTellCount(unknown) : null,
  ];
  return { state, label: parts.filter(Boolean).join(" · ") || t.budgets.allOnTrack };
}
