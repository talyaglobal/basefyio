import { test } from "node:test";
import assert from "node:assert/strict";
import { formatFigure, formatNumber, formatPercent, formatPercentRange, formatUsd, formatUsdRate } from "./numbers.ts";

/** The English strings are the ones the site printed before numbers followed the reader; they do not change. */
const NBSP = "\u00a0";
const in4 = (f: (locale: string) => string) => ["en", "tr", "de", "ja"].map(f);

test("a grouped number", () => {
  assert.deepEqual(in4((l) => formatNumber(50000, l)), ["50,000", "50.000", "50.000", "50,000"]);
  assert.deepEqual(in4((l) => formatNumber(1.5, l)), ["1.5", "1,5", "1,5", "1.5"]);
});

test("a figure English prints without separators", () => {
  assert.deepEqual(in4((l) => formatFigure(2000, l)), ["2000", "2.000", "2.000", "2,000"]);
  assert.deepEqual(in4((l) => formatFigure((48.25).toFixed(1), l)), ["48.3", "48,3", "48,3", "48.3"]);
  assert.deepEqual(in4((l) => formatFigure("4.0", l)), ["4.0", "4,0", "4,0", "4.0"]);
  assert.deepEqual(in4((l) => formatFigure(0.5, l)), ["0.5", "0,5", "0,5", "0.5"]);
});

test("a price stays in US dollars", () => {
  assert.deepEqual(in4((l) => formatUsd(20, l, { cents: true })), ["$20", "$20", `20${NBSP}$`, "$20"]);
  assert.equal(formatUsd(45, "en"), "$45");
  assert.equal(formatUsd(0, "en"), "$0");
  assert.deepEqual(in4((l) => formatUsd(1450, l)), ["$1,450", "$1.450", `1.450${NBSP}$`, "$1,450"]);
  assert.deepEqual(in4((l) => formatUsd(19.5, l, { cents: true })), ["$19.50", "$19,50", `19,50${NBSP}$`, "$19.50"]);
  assert.equal(formatUsd(19.5, "en"), "$19.5");
});

test("a rate keeps the decimals it needs", () => {
  assert.deepEqual([0, 2, 10, 0.125, 0.1425, 0.09, 0.0028, 0.0137].map((n) => formatUsdRate(n, "en")), ["$0", "$2.00", "$10.00", "$0.125", "$0.1425", "$0.09", "$0.0028", "$0.0137"]);
  assert.deepEqual(in4((l) => formatUsdRate(0.0137, l)), ["$0.0137", "$0,0137", `0,0137${NBSP}$`, "$0.0137"]);
});

test("a percentage, with and without the space English has on the status page", () => {
  assert.deepEqual(in4((l) => formatPercent(90, l)), ["90%", "%90", `90${NBSP}%`, "90%"]);
  assert.deepEqual(in4((l) => formatPercent(0.8, l)), ["0.8%", "%0,8", `0,8${NBSP}%`, "0.8%"]);
  assert.deepEqual(in4((l) => formatPercent("99.950", l, " %")), ["99.950 %", "%99,950", `99,950${NBSP}%`, "99.950%"]);
  assert.deepEqual(in4((l) => formatPercent("100.000", l, " %")), ["100.000 %", "%100,000", `100,000${NBSP}%`, "100.000%"]);
  assert.deepEqual(in4((l) => formatPercentRange(99, 99.9, l)), ["99 – 99.9 %", "%99 – %99,9", `99${NBSP}% – 99,9${NBSP}%`, "99% – 99.9%"]);
});
