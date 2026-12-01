import { and, asc, eq } from "drizzle-orm";
import { currencyDecimals, fromMinor, minorToDecimal, toCSV } from "@pernce/core";
import { accounts, budgets, categories, precisionBalances, precisionChanges, transactions } from "../db/schema";
import { allGroups, type DB } from "./db";
import { getMeta, setMeta } from "./meta";

/** What was rounded when currencies changed decimals (migration 0006, and
 * older records that sync brings in), for the owner to check. It's a record
 * to put amounts right by hand from, not an undo: the rows may have been
 * edited since. */

/** "pending" until the owner has seen the list as it is now. */
const REVIEW = "precision_review";

export type PrecisionChange = typeof precisionChanges.$inferSelect;

export function roundingReviewPending(db: DB): boolean {
  return getMeta(db, REVIEW) === "pending";
}

export function markRoundingReviewed(db: DB) {
  setMeta(db, REVIEW, "done");
}

/** Adds what converting a row lost. Call it once the row has been saved, in
 * the same transaction. What's already in the list isn't added again. */
export function recordRounding(
  tx: DB,
  row: Pick<PrecisionChange, "collection" | "rowId" | "deleted">,
  values: Pick<PrecisionChange, "field" | "currency" | "oldValue" | "newValue">[],
) {
  for (const v of values) {
    const known = tx
      .select({ rowId: precisionChanges.rowId })
      .from(precisionChanges)
      .where(
        and(
          eq(precisionChanges.collection, row.collection),
          eq(precisionChanges.rowId, row.rowId),
          eq(precisionChanges.field, v.field),
          eq(precisionChanges.oldValue, v.oldValue),
        ),
      )
      .get();
    if (known) continue;
    tx.insert(precisionChanges).values({ ...row, ...v }).run();
    if (!row.deleted) setMeta(tx, REVIEW, "pending");
  }
}

/** Everything in the list, including rows that were already deleted. */
function allChanges(db: DB): PrecisionChange[] {
  return allGroups((limit, offset) =>
    db
      .select()
      .from(precisionChanges)
      .orderBy(
        asc(precisionChanges.collection),
        asc(precisionChanges.rowId),
        asc(precisionChanges.field),
        asc(precisionChanges.oldValue),
      )
      .limit(limit)
      .offset(offset)
      .all(),
  );
}

export type RoundedAmount = PrecisionChange & {
  /** What it belongs to, as it is now; null if it's gone. `name` is a
   * transaction's note, or an account's or budget category's name. */
  name: string | null;
  account: string | null;
  /** A transaction's date or a budget's month, "YYYY-MM-DD". */
  date: string | null;
  /** Exact, e.g. "100.55" and "101". */
  before: string;
  after: string;
};

function describe(db: DB, changes: PrecisionChange[]): RoundedAmount[] {
  const accountNames = new Map(db.select({ id: accounts.id, name: accounts.name }).from(accounts).all().map((a) => [a.id, a.name]));
  const categoryNames = new Map(db.select({ id: categories.id, name: categories.name }).from(categories).all().map((c) => [c.id, c.name]));
  return changes.map((c) => {
    const out: RoundedAmount = {
      ...c,
      name: null,
      account: null,
      date: null,
      before: minorToDecimal(c.oldValue, 2),
      after: minorToDecimal(c.newValue, currencyDecimals(c.currency)),
    };
    if (c.collection === "account") out.name = out.account = accountNames.get(c.rowId) ?? null;
    if (c.collection === "transaction") {
      const t = db.select().from(transactions).where(eq(transactions.id, c.rowId)).get();
      if (t) {
        const account = c.field === "transferAmount" ? t.transferAccountId : t.accountId;
        out.name = t.note;
        out.account = account ? (accountNames.get(account) ?? null) : null;
        out.date = t.occurredAt;
      }
    }
    if (c.collection === "budget") {
      const b = db.select().from(budgets).where(eq(budgets.id, c.rowId)).get();
      if (b) {
        out.name = categoryNames.get(b.categoryId) ?? null;
        out.date = b.period;
      }
    }
    return out;
  });
}

/** How many to list on screen. The CSV has them all. */
export const ROUNDED_SHOWN = 100;

/** What to show in the review: not the rows that were already deleted. */
export function roundedAmounts(db: DB): { count: number; shown: RoundedAmount[] } {
  const visible = allChanges(db).filter((c) => !c.deleted);
  return { count: visible.length, shown: describe(db, visible.slice(0, ROUNDED_SHOWN)) };
}

/** Balances the migration changed on this device, as they were then. Rows
 * that sync brought in later aren't part of them. */
export function roundedBalances(db: DB) {
  return db
    .select({
      accountId: precisionBalances.accountId,
      name: accounts.name,
      currency: precisionBalances.currency,
      oldBalance: precisionBalances.oldBalance,
      newBalance: precisionBalances.newBalance,
    })
    .from(precisionBalances)
    .leftJoin(accounts, eq(accounts.id, precisionBalances.accountId))
    .orderBy(asc(accounts.name), asc(precisionBalances.accountId))
    .all()
    .map((b) => ({
      ...b,
      before: minorToDecimal(b.oldBalance, 2),
      after: minorToDecimal(b.newBalance, currencyDecimals(b.currency)),
    }));
}

/** Every original amount, deleted rows included. `original_hundredths` is
 * exact however large the amount is. Numbers rather than text, so toCSV
 * leaves negative ones alone. */
export function exportOriginalAmountsCsv(db: DB): string {
  return toCSV(
    describe(db, allChanges(db)).map((c) => ({
      type: c.collection,
      id: c.rowId,
      field: c.field,
      date: c.date,
      name: c.name,
      account: c.account,
      currency: c.currency,
      original_amount: c.oldValue / 100,
      original_hundredths: c.oldValue,
      new_amount: fromMinor(c.newValue, c.currency),
      deleted: c.deleted ? "yes" : "no",
    })),
    ["type", "id", "field", "date", "name", "account", "currency", "original_amount", "original_hundredths", "new_amount", "deleted"],
  );
}
