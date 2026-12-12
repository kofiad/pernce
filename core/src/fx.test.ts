// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RATE_HISTORY_START,
  addDays,
  daysBetween,
  fxApiUrlsFor,
  isRateDate,
  parseDatedUsdQuotes,
  parseUsdQuotes,
  rateDateFor,
  rateDates,
} from "./fx";

test("fx: parses the API payload into rates to USD, skipping junk", () => {
  const rates = parseUsdQuotes({ usd: { ghs: 12.5, xof: 600, eur: 0, cad: "x" } }, ["USD", "GHS", "XOF", "EUR", "CAD", "GBP"]);
  assert.deepEqual(rates, { GHS: 0.08, XOF: 1 / 600 });
  assert.throws(() => parseUsdQuotes({ nope: 1 }, ["GHS"]));
  assert.throws(() => parseUsdQuotes(null, ["GHS"]));
});

test("fx: rate dates are Mondays, month ends and the first date, whatever the time zone", () => {
  assert.equal(isRateDate("2026-11-23"), true, "a Monday");
  assert.equal(isRateDate("2026-11-24"), false);
  assert.equal(isRateDate("2026-10-31"), true, "a month end, on a Saturday");
  assert.equal(isRateDate("2028-02-28"), true, "a Monday in a leap year");
  assert.equal(isRateDate("2028-02-29"), true);
  assert.equal(isRateDate("2027-02-28"), true);
  assert.equal(isRateDate(RATE_HISTORY_START), true);
  assert.equal(isRateDate("2024-02-29"), false, "before the first");

  assert.equal(rateDateFor("2026-11-29"), "2026-11-23");
  assert.equal(rateDateFor("2026-11-30"), "2026-11-30");
  assert.equal(rateDateFor("2026-11-01"), "2026-10-31");
  assert.equal(rateDateFor("2024-03-03"), RATE_HISTORY_START);
  assert.equal(rateDateFor("2024-03-01"), null);
  for (const bad of ["", "2026-1", "2026-13-01", "soon"]) assert.equal(rateDateFor(bad), null, bad);

  const dates = rateDates("2026-11-29");
  assert.equal(dates[0], "2026-11-23");
  assert.equal(dates.at(-1), RATE_HISTORY_START);
  assert.equal(dates.length, 172);
  assert.ok(dates.every((d, i) => isRateDate(d) && (i === 0 || d < dates[i - 1])), "newest first, no repeats");
  assert.ok(dates.every((d, i) => i === 0 || daysBetween(d, dates[i - 1]) <= 7));

  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(daysBetween("2026-03-28", "2026-03-30"), 2, "across a clock change");
  assert.equal(daysBetween("2026-03-30", "2026-03-28"), -2);
});

test("fx: a dated file must say it's from that date", () => {
  assert.deepEqual(parseDatedUsdQuotes({ date: "2026-09-07", usd: { ghs: 10 } }, "2026-09-07", ["GHS"]), { GHS: 0.1 });
  for (const json of [{ date: "2026-09-06", usd: { ghs: 10 } }, { usd: { ghs: 10 } }, null]) {
    assert.throws(() => parseDatedUsdQuotes(json, "2026-09-07", ["GHS"]), /Expected exchange rates for 2026-09-07/);
  }
  assert.ok(fxApiUrlsFor("2026-09-07").every((u) => u.startsWith("https://") && u.includes("2026-09-07")));
});
