import test from "node:test";
import assert from "node:assert/strict";
import { parsePageRange, sheetSizes, buildPrintCss, isIOSLike } from "../js/print.js";

test("ページ範囲: 単独・範囲・カンマ区切り", () => {
  assert.deepEqual(parsePageRange("1-3, 5", 10).pages, [0, 1, 2, 4]);
  assert.deepEqual(parsePageRange("2", 3).pages, [1]);
  assert.deepEqual(parsePageRange(" 3 , 1 ", 3).pages, [2, 0]);
});
test("ページ範囲: 開いた範囲(8- / -3)・重複・逆順", () => {
  assert.deepEqual(parsePageRange("8-", 10).pages, [7, 8, 9]);
  assert.deepEqual(parsePageRange("-3", 10).pages, [0, 1, 2]);
  assert.deepEqual(parsePageRange("1-3,2-4", 10).pages, [0, 1, 2, 3]);
  assert.deepEqual(parsePageRange("3-1", 5).pages, [2, 1, 0]);
});
test("ページ範囲: 全角・日本語の区切りでも読める", () => {
  assert.deepEqual(parsePageRange("１－３、５", 10).pages, [0, 1, 2, 4]);
  assert.deepEqual(parsePageRange("2〜4", 10).pages, [1, 2, 3]);
  assert.deepEqual(parsePageRange("1 2", 10).pages, [0, 1]);
});
test("ページ範囲: 読めない・範囲外はエラー", () => {
  assert.ok(parsePageRange("", 5).error);
  assert.ok(parsePageRange("a", 5).error);
  assert.ok(parsePageRange("0", 5).error);
  assert.ok(parsePageRange("6", 5).error);
  assert.ok(parsePageRange("2-9", 5).error);
  assert.ok(parsePageRange("-", 5).error);
});
test("用紙: 同じ大きさのページは同じ名前、違う大きさ・向きは別の名前", () => {
  const r = sheetSizes([{ w: 595.28, h: 841.89 }, { w: 841.89, h: 595.28 }, { w: 595.28, h: 841.89 }]);
  assert.equal(r.list.length, 2);
  assert.deepEqual(r.keys, ["pfsheet0", "pfsheet1", "pfsheet0"]);
});
test("印刷用CSS: ページごとの用紙・余白なし・アプリ画面は隠す", () => {
  const css = buildPrintCss([{ w: 595.28, h: 841.89 }, { w: 1190.55, h: 841.89 }]);
  assert.match(css, /@page \{ size: 595\.28pt 841\.89pt; margin: 0; \}/);
  assert.match(css, /@page pfsheet1 \{ size: 1190\.55pt 841\.89pt; margin: 0; \}/);
  assert.match(css, /\.pf-sheet\.pfsheet1 \{ page: pfsheet1; width: 1190\.55pt;/);
  assert.match(css, /body > \*:not\(#printRoot\) \{ display: none !important; \}/);
});
test("iPhone / iPad(パソコン版を名乗る iPad も)を見分ける", () => {
  assert.equal(isIOSLike({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" }), true);
  assert.equal(isIOSLike({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", maxTouchPoints: 5 }), true);
  assert.equal(isIOSLike({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", maxTouchPoints: 0 }), false);
  assert.equal(isIOSLike({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36" }), false);
});
