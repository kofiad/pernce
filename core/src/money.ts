/** Decimal places per currency: ISO 4217's (SIX list one, 2026-09-17), with
 * one exception. ISO gives the CFA francs (XOF, XAF) none, but people track
 * fractional francs (fees, interest, conversions), so they keep 2. Anything
 * not listed uses 2.
 *
 * Money is stored as integer minor units in this precision (toMinor), so
 * changing a currency's means converting everything already stored, as
 * mobile migration 0006 did. */
const CURRENCY_DECIMALS: Record<string, number> = Object.fromEntries([
  ...["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"].map((c) => [c, 3]),
  ...["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XPF"].map((c) => [c, 0]),
]);

export function currencyDecimals(currency: string): number {
  return CURRENCY_DECIMALS[currency] ?? 2;
}

/** Whether `currency` had 2 decimals until 2026.11.2 and doesn't now. */
export function precisionChanged(currency: string | null): boolean {
  return currency !== null && currency in CURRENCY_DECIMALS;
}

/** How older data holds its amounts:
 * - "two-decimals": until 2026.11.2, every currency had 2 decimals.
 * - "whole-cfa": the same, except that before 2026.11.0 XOF and XAF had none. */
export type LegacyMoney = "two-decimals" | "whole-cfa";

/** Converts an amount stored by an older version to today's minor units.
 * 3-decimal currencies gain a digit. 0-decimal ones lose two: rounded to
 * the nearest unit, halves away from zero. `positive` is for amounts that
 * can't be zero (a transaction's, what a transfer received, a budget's):
 * anything above zero stays at least 1.
 *
 * Every device converts its own copy, and the copies must match, so this is
 * exact integer arithmetic, the same as mobile migration 0006's SQL. Not
 * Math.round: it rounds negative halves the other way. Throws if the amount
 * can't be held exactly. */
export function fromLegacyMinor(
  minor: number,
  currency: string | null,
  legacy: LegacyMoney,
  { positive = false }: { positive?: boolean } = {},
): number {
  if (!Number.isSafeInteger(minor)) throw new Error("This amount is too large");
  let out = minor;
  if (legacy === "whole-cfa" && (currency === "XOF" || currency === "XAF")) out = minor * 100;
  else if (currency !== null && currencyDecimals(currency) === 3) out = minor * 10;
  else if (currency !== null && currencyDecimals(currency) === 0) {
    const abs = Math.abs(minor);
    const rest = abs % 100;
    const units = (abs - rest) / 100 + (rest >= 50 ? 1 : 0);
    out = minor < 0 ? -units : units;
    if (positive && minor > 0 && out === 0) out = 1;
  }
  if (!Number.isSafeInteger(out)) throw new Error("This amount is too large");
  return out === 0 ? 0 : out;
}

/** Minor units as an exact decimal string with all `decimals` places:
 * "1.234" (3), "100" (0), "-0.05" (2). Never goes through a float. */
export function minorToDecimal(minor: number, decimals: number): string {
  if (!Number.isSafeInteger(minor)) throw new Error("Not a whole number of minor units");
  const digits = String(Math.abs(minor)).padStart(decimals + 1, "0");
  const split = digits.length - decimals;
  return `${minor < 0 ? "-" : ""}${digits.slice(0, split)}${decimals > 0 ? `.${digits.slice(split)}` : ""}`;
}

/** Reads what minorToDecimal() writes back, exactly. Throws for anything
 * else: more decimals than the currency has, exponents, signs other than a
 * leading "-", spaces, or a number too large to hold exactly. */
export function decimalToMinor(text: string, currency: string): number {
  const decimals = currencyDecimals(currency);
  const m = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text);
  const fraction = m?.[3] ?? "";
  if (!m || fraction.length > decimals) throw new Error(`Not a valid ${currency} amount: ${text}`);
  const minor = Number(m[2] + fraction.padEnd(decimals, "0"));
  if (!Number.isSafeInteger(minor)) throw new Error("This amount is too large");
  return m[1] && minor !== 0 ? -minor : minor;
}

/** Rounds to the currency's own precision, e.g. 1234.567 XOF -> 1234.57,
 * 1234.567 JPY -> 1235. */
export function roundToCurrency(n: number, currency: string) {
  return fromMinor(toMinor(n, currency), currency);
}

/** Major units (e.g. 12.34, or "12.34" from an old backup) to integer minor
 * units in the currency's own precision (1234 for USD and for XOF). SQLite
 * has no exact decimal type, so both apps store money this way instead of
 * as REAL, which would drift. */
export function toMinor(amount: number | string, currency: string): number {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (!Number.isFinite(n)) throw new Error(`Not a valid amount: ${amount}`);
  const minor = Math.round(n * 10 ** currencyDecimals(currency));
  // Math.round(-0.4) is -0; keep zero unsigned so it compares and stores cleanly.
  return minor === 0 ? 0 : minor;
}

export function fromMinor(minor: number, currency: string): number {
  return minor / 10 ** currencyDecimals(currency);
}

/** Keeps what the user is typing into an amount field valid for the
 * currency as they type: digits and one decimal point, at most
 * currencyDecimals(currency) places, commas dropped. Used on
 * every keystroke, so it trims rather than rejects.
 *
 * Except that a currency with no decimals keeps what's after the point, for
 * parseAmountInput to reject. Dropping the point as it's typed would run
 * the digits together: 100.55 would become 10055. */
export function sanitizeAmountInput(
  text: string,
  currency: string,
  { allowNegative = false }: { allowNegative?: boolean } = {},
): string {
  const decimals = currencyDecimals(currency);
  const sign = allowNegative && text.trim().startsWith("-") ? "-" : "";
  const cleaned = text.replace(/[^0-9.]/g, "");
  const dot = cleaned.indexOf(".");
  if (dot === -1) return sign + cleaned;
  const fraction = cleaned.slice(dot + 1).replace(/\./g, "").slice(0, decimals || 2);
  return `${sign}${cleaned.slice(0, dot)}.${fraction}`;
}

/** Parses a finished amount field into integer minor units. Returns an
 * error message instead of throwing so forms can show it inline. Rejects
 * more decimal places than the currency has rather than rounding them away
 * silently. */
export function parseAmountInput(
  text: string,
  currency: string,
  { allowZero = false, allowNegative = false }: { allowZero?: boolean; allowNegative?: boolean } = {},
): { minor: number; error: null } | { minor: null; error: string } {
  const trimmed = text.trim().replace(/,/g, "");
  if (trimmed === "") return { minor: null, error: "Enter an amount" };
  const pattern = allowNegative ? /^-?\d*\.?\d*$/ : /^\d*\.?\d*$/;
  if (!pattern.test(trimmed) || !/\d/.test(trimmed)) return { minor: null, error: "Not a valid amount" };
  const decimals = currencyDecimals(currency);
  const fraction = trimmed.split(".")[1] ?? "";
  if (fraction.length > decimals) {
    return {
      minor: null,
      error: decimals === 0 ? `${currency} has no decimal places` : `${currency} allows at most ${decimals} decimal places`,
    };
  }
  const minor = toMinor(trimmed, currency);
  if (minor === 0 && !allowZero) return { minor: null, error: "Amount must be a positive number" };
  if (minor < 0 && !allowNegative) return { minor: null, error: "Amount must be a positive number" };
  return { minor, error: null };
}

/** Minor units back to the plain string an amount field shows when editing
 * (no grouping, no symbol), e.g. 123450 USD -> "1234.5", 1500 JPY -> "1500". */
export function minorToInput(minor: number, currency: string): string {
  const decimals = currencyDecimals(currency);
  const s = fromMinor(minor, currency).toFixed(decimals);
  return decimals === 0 ? s : s.replace(/\.?0+$/, "");
}
