// 落ちてすぐ読み込み直し、の見張り(bootguard.js)
import test from "node:test";
import assert from "node:assert/strict";
import { nextLevel, startBootGuard, BOOT_KEY } from "../js/bootguard.js";

const mem = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
};
const fakeWin = () => {
  const h = {};
  return { addEventListener: (e, f) => ((h[e] ||= []).push(f)), fire: (e) => (h[e] || []).forEach((f) => f()) };
};

test("nextLevel: 正常に終わった・安定していたなら 0、起動直後に落ちたら1段ずつ上がる(最大2)", () => {
  assert.equal(nextLevel(null), 0);
  assert.equal(nextLevel({ live: false, stable: false, level: 1 }), 0);
  assert.equal(nextLevel({ live: true, stable: true, level: 0 }), 0);
  assert.equal(nextLevel({ live: true, stable: false, level: 0 }), 1);
  assert.equal(nextLevel({ live: true, stable: false, level: 1 }), 2);
  assert.equal(nextLevel({ live: true, stable: false, level: 2 }), 2);
});

test("startBootGuard: 落ちる(pagehide なし)が続くと level が上がり、正常に閉じると戻る", () => {
  const storage = mem();
  const boot = () => {
    const win = fakeWin(), doc = { hidden: false, addEventListener: () => {} };
    const g = startBootGuard({ storage, win, doc, stableMs: 1e9 });
    return { g, win };
  };
  const a = boot();
  assert.equal(a.g.level, 0);
  const b = boot(); // a は pagehide なしで終わった = 落ちた
  assert.equal(b.g.level, 1);
  const c = boot();
  assert.equal(c.g.level, 2);
  c.win.fire("pagehide"); // 正常に閉じた
  assert.equal(boot().g.level, 0);
});

test("startBootGuard: 安定(一定時間動いた)なら、そのあと落ちても level 0 から", () => {
  const storage = mem();
  storage.setItem(BOOT_KEY, JSON.stringify({ live: true, stable: false, level: 1 }));
  const g = startBootGuard({ storage, win: fakeWin(), doc: { hidden: false, addEventListener: () => {} }, stableMs: 1e9 });
  assert.equal(g.level, 2);
  g.markStable();
  const g2 = startBootGuard({ storage, win: fakeWin(), doc: { hidden: false, addEventListener: () => {} }, stableMs: 1e9 });
  assert.equal(g2.level, 0);
});
