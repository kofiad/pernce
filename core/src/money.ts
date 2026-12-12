// SPDX-License-Identifier: AGPL-3.0-only
/** Currencies with no minor unit in ISO 4217 (SIX list one, 2026-09-17),
 * other than the CFA francs (XOF, XAF): people track fractional francs
 * (fees, interest, conversions), so those keep 2 decimals throughout. */
const WHOLE_UNIT_CURRENCIES = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XPF"]);

/** Currencies with 3 decimals in ISO 4217. */
const THREE_DECIMAL_CURRENCIES = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

/** Decimal places money is stored in: 3 for the 3-decimal currencies, 2 for
 * every other one, whole-unit currencies included. Those still keep cents,
 * so nothing typed or converted before is ever rounded away; they're only
 * shown and typed in whole units (wholeUnits). Anything not listed uses 2.
 *
 * Money is stored as integer minor units in this precision (toMinor), so
 * changing a currency's means converting everything already stored, as
 * mobile migration 0005 did for the 3-decimal ones. */
export function currencyDecimals(currency: string): number {
  return THREE_DECIMAL_CURRENCIES.has(currency) ? 3 : 2;
}

/** Whether amounts in `currency` are typed and shown in whole units (JPY,
 * KRW, ...). Their stored cents stay: an amount from before, or a converted
 * one, that has a fraction still shows it (amountDecimals). */
export function wholeUnits(currency: string): boolean {
  return WHOLE_UNIT_CURRENCIES.has(currency);
}

/** How many decimals to show `amount` (major units) with: the currency's,
 * except that a whole-unit currency shows none when the cents are zero.
 * `exact: false` is for converted or derived figures, which are estimates:
 * a whole-unit currency then shows none at all, rounded. */
export function amountDecimals(amount: number, currency: string, { exact = true }: { exact?: boolean } = {}): number {
  if (!wholeUnits(currency)) return currencyDecimals(currency);
  if (!exact) return 0;
  return Math.round(Math.abs(amount) * 100) % 100 === 0 ? 0 : 2;
}

/** Whether `currency` had 2 decimals until 2026.11.2 and has more now, so
 * its stored amounts were converted. */
export function precisionChanged(currency: string | null): boolean {
  return currency !== null && THREE_DECIMAL_CURRENCIES.has(currency);
}

/** How older data holds its amounts:
 * - "two-decimals": until 2026.11.2, every currency had 2 decimals.
 * - "whole-cfa": the same, except that before 2026.11.0 XOF and XAF had none. */
export type LegacyMoney = "two-decimals" | "whole-cfa";

/** Converts an amount stored by an older version to today's minor units:
 * 3-decimal currencies gain a digit (x 10), XOF and XAF from before they had
 * centimes x 100, everything else is unchanged. Nothing is ever rounded.
 *
 * Every device converts its own copy, and the copies must match, so this is
 * exact integer arithmetic, the same as mobile migration 0005's SQL. Throws
 * if the amount can't be held exactly. */
export function fromLegacyMinor(minor: number, currency: string | null, legacy: LegacyMoney): number {
  if (!Number.isSafeInteger(minor)) throw new Error("This amount is too large");
  let out = minor;
  if (legacy === "whole-cfa" && (currency === "XOF" || currency === "XAF")) out = minor * 100;
  else if (precisionChanged(currency)) out = minor * 10;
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

/** Rounds to the precision the currency is stored in, e.g. 1234.567 XOF ->
 * 1234.57, 1234.567 JPY -> 1234.57 (a converted amount keeps its cents). */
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
 * A whole-unit currency (JPY) keeps what's after the point too, for
 * parseAmountInput to reject, unless it's an untouched amount from before.
 * Dropping the point as it's typed would run the digits together: 100.55
 * would become 10055. */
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
  const fraction = cleaned.slice(dot + 1).replace(/\./g, "").slice(0, decimals);
  return `${sign}${cleaned.slice(0, dot)}.${fraction}`;
}

/** For an amount field that showed a computed amount (`shown`, such as a
 * transfer's received side worked out from a rate) and is now being edited
 * into `text`: the edit makes it a typed amount, which in a whole-unit
 * currency (JPY) must be whole. If the fraction is still the one that was
 * shown, it's dropped ("1479.80" edited to "11479.80" gives "11479"), so the
 * edit isn't refused for cents nobody typed. A fraction the user changed is
 * left for parseAmountInput to refuse. */
export function dropShownFraction(text: string, shown: string, currency: string): string {
  if (!wholeUnits(currency)) return text;
  const fraction = (s: string) => (s.includes(".") ? s.slice(s.indexOf(".")) : null);
  const was = fraction(shown);
  return was !== null && fraction(text) === was ? text.slice(0, text.indexOf(".")) : text;
}

/** Parses a finished amount field into integer minor units. Returns an
 * error message instead of throwing so forms can show it inline. Rejects
 * more decimal places than the currency has rather than rounding them away
 * silently, and any fraction at all in a whole-unit currency ("100.00" is
 * fine), unless it's the untouched amount the field was filled with (`keep`). */
export function parseAmountInput(
  text: string,
  currency: string,
  {
    allowZero = false,
    allowNegative = false,
    keep,
  }: {
    allowZero?: boolean;
    allowNegative?: boolean;
    /** The stored amount the field was filled with, when editing. If the
     * field still shows it, a whole-unit amount from before keeps its cents. */
    keep?: { minor: number; currency: string } | null;
  } = {},
): { minor: number; error: null } | { minor: null; error: string } {
  const trimmed = text.trim().replace(/,/g, "");
  if (trimmed === "") return { minor: null, error: "Enter an amount" };
  const pattern = allowNegative ? /^-?\d*\.?\d*$/ : /^\d*\.?\d*$/;
  if (!pattern.test(trimmed) || !/\d/.test(trimmed)) return { minor: null, error: "Not a valid amount" };
  const decimals = currencyDecimals(currency);
  const fraction = trimmed.split(".")[1] ?? "";
  const kept = keep?.currency === currency && trimmed === minorToInput(keep.minor, currency);
  if (wholeUnits(currency) && /[1-9]/.test(fraction) && !kept) return { minor: null, error: `${currency} has no decimal places` };
  if (fraction.length > decimals) return { minor: null, error: `${currency} allows at most ${decimals} decimal places` };
  const minor = toMinor(trimmed, currency);
  if (minor === 0 && !allowZero) return { minor: null, error: "Amount must be a positive number" };
  if (minor < 0 && !allowNegative) return { minor: null, error: "Amount must be a positive number" };
  return { minor, error: null };
}

/** Minor units back to the plain string an amount field shows when editing
 * (no grouping, no symbol), e.g. 123450 USD -> "1234.5", 150000 JPY ->
 * "1500", 150055 JPY -> "1500.55". */
export function minorToInput(minor: number, currency: string): string {
  return minorToDecimal(minor, currencyDecimals(currency)).replace(/\.?0+$/, "");
}
