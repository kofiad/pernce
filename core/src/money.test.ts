import assert from "node:assert/strict";
import { test } from "node:test";
import { CURRENCIES } from "./currency";
import { formatAmount, formatMoney, formatMoneyWithCode } from "./format";
import {
  currencyDecimals,
  decimalToMinor,
  fromLegacyMinor,
  fromMinor,
  minorToDecimal,
  minorToInput,
  parseAmountInput,
  precisionChanged,
  roundToCurrency,
  sanitizeAmountInput,
  toMinor,
} from "./money";

test("money: per-currency precision round-trips", () => {
  assert.equal(currencyDecimals("USD"), 2);
  assert.equal(currencyDecimals("XOF"), 2);
  assert.equal(currencyDecimals("XAF"), 2);
  assert.equal(currencyDecimals("NGN"), 2);
  assert.equal(toMinor("12.34", "USD"), 1234);
  assert.equal(toMinor(0.1 + 0.2, "USD"), 30);
  assert.equal(toMinor(1500.6, "XOF"), 150060);
  assert.equal(fromMinor(1234, "USD"), 12.34);
  assert.equal(roundToCurrency(1234.567, "XAF"), 1234.57);
  assert.ok(Object.is(toMinor(-0.001, "USD"), 0));
  assert.throws(() => toMinor("abc", "USD"));
});

test("money: amount inputs respect each currency's decimals", () => {
  assert.equal(sanitizeAmountInput("1,234.567", "USD"), "1234.56");
  assert.equal(sanitizeAmountInput("1500.567", "XOF"), "1500.56");
  assert.equal(sanitizeAmountInput("1.2.3", "USD"), "1.23");
  assert.equal(sanitizeAmountInput("-12", "USD"), "12");
  assert.equal(sanitizeAmountInput("-12", "USD", { allowNegative: true }), "-12");

  assert.deepEqual(parseAmountInput("12.34", "USD"), { minor: 1234, error: null });
  assert.deepEqual(parseAmountInput("1500", "XOF"), { minor: 150000, error: null });
  assert.deepEqual(parseAmountInput("1500.5", "XAF"), { minor: 150050, error: null });
  assert.match(parseAmountInput("1500.505", "XOF").error!, /at most 2 decimal places/);
  assert.match(parseAmountInput("1.234", "GHS").error!, /at most 2 decimal places/);
  assert.match(parseAmountInput("0", "USD").error!, /positive/);
  assert.deepEqual(parseAmountInput("0", "USD", { allowZero: true }), { minor: 0, error: null });
  assert.match(parseAmountInput("-5", "USD").error!, /Not a valid amount/);
  assert.deepEqual(parseAmountInput("-5.5", "USD", { allowNegative: true }), { minor: -550, error: null });
  assert.match(parseAmountInput("", "USD").error!, /Enter an amount/);
  assert.match(parseAmountInput(".", "USD").error!, /Not a valid amount/);

  assert.equal(minorToInput(123450, "USD"), "1234.5");
  assert.equal(minorToInput(150000, "USD"), "1500");
  assert.equal(minorToInput(150050, "XOF"), "1500.5");
  assert.equal(minorToInput(-5, "USD"), "-0.05");
});

const THREE = ["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"];
const ZERO = ["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "VND", "VUV", "XPF"];

test("money: all 153 currencies have their ISO 4217 decimals, except that XOF and XAF keep 2", () => {
  assert.equal(CURRENCIES.length, 153);
  const codes = CURRENCIES.map((c) => c.code as string);
  for (const c of [...THREE, ...ZERO]) assert.ok(codes.includes(c), c);
  for (const c of codes) {
    const expected = THREE.includes(c) ? 3 : ZERO.includes(c) ? 0 : 2;
    assert.equal(currencyDecimals(c), expected, c);
    assert.equal(precisionChanged(c), expected !== 2, c);
  }
  assert.equal(currencyDecimals("UNKNOWN"), 2);
  assert.equal(precisionChanged(null), false);
  assert.equal(toMinor(1500, "JPY"), 1500);
  assert.equal(toMinor("1.234", "KWD"), 1234);
  assert.equal(fromMinor(1234, "KWD"), 1.234);
  assert.equal(roundToCurrency(1234.5, "JPY"), 1235);
});

test("money: 0- and 3-decimal inputs; a point typed into yen is an error, not ten thousand yen", () => {
  // One key at a time, as it's typed.
  let typed = "";
  for (const key of "100.55") typed = sanitizeAmountInput(typed + key, "JPY");
  assert.equal(typed, "100.55");
  assert.equal(parseAmountInput(typed, "JPY").error, "JPY has no decimal places");
  assert.equal(parseAmountInput("100.0", "JPY").error, "JPY has no decimal places");
  assert.deepEqual(parseAmountInput("1,500", "JPY"), { minor: 1500, error: null });
  assert.equal(sanitizeAmountInput("1.2345", "KWD"), "1.234");
  assert.deepEqual(parseAmountInput("1.234", "KWD"), { minor: 1234, error: null });
  assert.match(parseAmountInput("1.2345", "KWD").error!, /at most 3 decimal places/);
  assert.equal(minorToInput(1500, "JPY"), "1500");
  assert.equal(minorToInput(1230, "KWD"), "1.23");
});

test("money: formatting uses the currency's decimals", () => {
  assert.equal(formatMoney(1500, "JPY"), "¥1,500");
  assert.equal(formatMoney("1.5", "USD"), "$1.50");
  assert.match(formatAmount(1.2, "KWD"), /1\.200$/);
  assert.equal(formatMoneyWithCode(1.2, "KWD"), "KWD 1.200");
  assert.equal(formatMoneyWithCode(1500, "JPY"), "JPY 1,500");
});

test("money: older amounts convert exactly, halves away from zero", () => {
  const cases: [number, number][] = [[0, 0], [49, 0], [50, 1], [149, 1], [150, 2], [10055, 101], [-49, 0], [-50, -1], [-149, -1], [-150, -2]];
  for (const [old, now] of cases) {
    assert.ok(Object.is(fromLegacyMinor(old, "JPY", "two-decimals"), now), `${old} -> ${now}`);
    assert.ok(Object.is(fromLegacyMinor(old, "JPY", "whole-cfa"), now));
  }
  assert.equal(fromLegacyMinor(20, "JPY", "two-decimals", { positive: true }), 1, "stays above zero");
  assert.equal(fromLegacyMinor(0, "JPY", "two-decimals", { positive: true }), 0);
  assert.equal(fromLegacyMinor(-20, "JPY", "two-decimals", { positive: true }), 0);
  assert.equal(fromLegacyMinor(-123, "KWD", "two-decimals"), -1230);
  for (const c of ["USD", "XOF", "XAF", null]) assert.equal(fromLegacyMinor(123, c, "two-decimals"), 123, String(c));
  assert.equal(fromLegacyMinor(5000, "XOF", "whole-cfa"), 500000);
  assert.equal(fromLegacyMinor(5000, "USD", "whole-cfa"), 5000);
  // Right up to the largest numbers that can be held exactly.
  assert.equal(fromLegacyMinor(Number.MAX_SAFE_INTEGER, "JPY", "two-decimals"), 90071992547410);
  assert.equal(fromLegacyMinor(900719925474099, "KWD", "two-decimals"), 9007199254740990);
  for (const [n, c] of [[900719925474100, "KWD"], [2 ** 53, "JPY"], [1.5, "JPY"], [NaN, "USD"], [2 ** 52, "XOF"]] as const) {
    assert.throws(() => fromLegacyMinor(n, c, "whole-cfa"), /too large/, `${n} ${c}`);
  }
});

test("money: decimal text is exact both ways, and nothing else is accepted", () => {
  for (const [currency, minor, text] of [
    ["KWD", 1234, "1.234"],
    ["KWD", -5, "-0.005"],
    ["JPY", 100, "100"],
    ["USD", 5, "0.05"],
    ["USD", 0, "0.00"],
    ["KWD", Number.MAX_SAFE_INTEGER, "9007199254740.991"],
    ["USD", -Number.MAX_SAFE_INTEGER, "-90071992547409.91"],
  ] as const) {
    assert.equal(minorToDecimal(minor, currencyDecimals(currency)), text);
    assert.ok(Object.is(decimalToMinor(text, currency), minor), text);
  }
  assert.equal(decimalToMinor("1.2", "KWD"), 1200);
  assert.ok(Object.is(decimalToMinor("-0", "JPY"), 0));
  const bad = ["", " 1", "1 ", "+1", "1.", ".5", "01", "1e3", "0x1", "1,000", "--1", "NaN", "Infinity", "1.2.3", "1\n", "١"];
  for (const text of bad) assert.throws(() => decimalToMinor(text, "USD"), /Not a valid USD amount/, JSON.stringify(text));
  assert.throws(() => decimalToMinor("1.0", "JPY"), /Not a valid JPY amount/);
  assert.throws(() => decimalToMinor("1.2345", "KWD"), /Not a valid KWD amount/);
  assert.throws(() => decimalToMinor("9007199254740992", "JPY"), /too large/);
  assert.throws(() => decimalToMinor("9007199254740993", "JPY"), /too large/);
  assert.throws(() => minorToDecimal(1.5, 2));
});

test("money: toMinor and fromMinor round-trip, including negatives and zero", () => {
  for (const minor of [0, 1, 5, 99, 100, 1234, -1, -5, -1234, 999_999_999]) {
    assert.equal(toMinor(fromMinor(minor, "USD"), "USD"), minor, String(minor));
  }
  assert.equal(toMinor(-12.34, "USD"), -1234);
  assert.equal(toMinor("-12.34", "USD"), -1234);
  assert.equal(fromMinor(-1234, "USD"), -12.34);
  assert.equal(fromMinor(0, "USD"), 0);
  assert.throws(() => toMinor(NaN, "USD"), /Not a valid amount/);
  assert.throws(() => toMinor(Infinity, "USD"), /Not a valid amount/);
});

test("money: half-way amounts round with Math.round (towards +infinity), on the binary value", () => {
  assert.equal(toMinor(0.125, "USD"), 13);
  assert.equal(toMinor(0.124, "USD"), 12);
  assert.equal(toMinor(-0.125, "USD"), -12);
  assert.equal(toMinor(-0.126, "USD"), -13);
  assert.equal(toMinor(0.005, "USD"), 1);
  assert.equal(toMinor(0.004, "USD"), 0);
  assert.equal(roundToCurrency(2.675, "USD"), 2.68);
  assert.equal(roundToCurrency(1234.567, "USD"), 1234.57);
  assert.equal(roundToCurrency(-1234.567, "USD"), -1234.57);
});
