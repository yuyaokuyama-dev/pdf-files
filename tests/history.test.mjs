// 履歴の件数の上限(history.js)
import test from "node:test";
import assert from "node:assert/strict";
import { historyToPrune, HISTORY_LIMIT } from "../js/history.js";

const rec = (id, t, unsaved = false) => ({ id, updatedAt: t, unsaved });

test("上限は30件", () => assert.equal(HISTORY_LIMIT, 30));
test("保存済みが上限以下なら何も消さない", () => {
  const rs = Array.from({ length: 30 }, (_, i) => rec("s" + i, i));
  assert.deepEqual(historyToPrune(rs), []);
});
test("保存済みが上限を超えたら古いものから消す", () => {
  const rs = Array.from({ length: 33 }, (_, i) => rec("s" + i, 1000 + i));
  assert.deepEqual(historyToPrune(rs).sort(), ["s0", "s1", "s2"]);
});
test("未保存は上限に数えず、古くても消さない", () => {
  const rs = [...Array.from({ length: 31 }, (_, i) => rec("s" + i, 1000 + i)), rec("u1", 1, true), rec("u2", 2, true), rec("u3", 5000, true)];
  assert.deepEqual(historyToPrune(rs), ["s0"]);
});
test("未保存がいくら増えても消さない", () => {
  const rs = Array.from({ length: 100 }, (_, i) => rec("u" + i, i, true));
  assert.deepEqual(historyToPrune(rs), []);
});
test("開いているファイルは古くても消さない(上限の枠は使う)", () => {
  const rs = Array.from({ length: 32 }, (_, i) => rec("s" + i, 1000 + i));
  assert.deepEqual(historyToPrune(rs, { keep: ["s0"] }), ["s1"]);
});
