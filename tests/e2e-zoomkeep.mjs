// E2E: 拡大・縮小でファイルを読み込み直したように見えない(白いページが出ない)
// - 各ページに低解像度の「下絵」を持たせ、細かい描画が出来上がるまでの間も絵が見えている
// - 大きく拡大(見えている範囲だけ描く)→縮小しても、範囲の外が白くならない
// - 画面から外れたページを戻しても、白くならずに下絵がすぐ出る
// - 拡大縮小の前後で、ペンの線・選択・表示中のページが変わらない
import { launch, register, openPdf, check, summary, tool, drag } from "./e2e-lib.mjs";

const env = await launch({ mobile: true });
const { page, errors } = env;
await page.goto(env.base);
await register(page, "zoomkeep01");
await openPdf(page, "tests/fixtures/sample.pdf");
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

// ペンで1画書いて、それを選んでおく
await page.evaluate(() => window.__apdf.editor.setZoom(1));
await page.waitForTimeout(400);
const cdp = await env.ctx.newCDPSession(page);
const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts });
await page.tap('.tool[data-tool="pen"]');
const box = await page.evaluate(() => { const r = document.querySelector(".page svg.overlay").getBoundingClientRect(); return [r.left, r.top]; });
await touch("touchStart", [{ x: box[0] + 60, y: box[1] + 120 }]);
for (let i = 1; i <= 20; i++) await touch("touchMove", [{ x: box[0] + 60 + i * 5, y: box[1] + 120 + Math.sin(i / 3) * 20 }]);
await touch("touchEnd", []);
await frame();
const pen = await page.evaluate(() => {
  const S = window.__apdf;
  const sh = S.model.pages[0].shapes.at(-1);
  S.editor.setTool("select");
  S.editor.setSelection({ pageId: S.model.pages[0].id, shapeId: sh.id });
  return { id: sh.id, pts: JSON.stringify(sh.pts), n: S.model.pages[0].shapes.length };
});
check("ペンで1画書けた", pen.n >= 1);

const state = () => page.evaluate(() => {
  const S = window.__apdf, ed = S.editor;
  return {
    zoom: ed.zoom,
    n: S.model.pages[0].shapes.length,
    pts: JSON.stringify(S.model.pages[0].shapes.at(-1).pts),
    svg: document.querySelectorAll(".page .layer .shape-pen").length,
    sel: ed.sel?.shapeId || null,
    handles: document.querySelectorAll(".page .ui .sel-box").length,
    cur: ed.curPageId,
  };
});
const st0 = await state();
check("下絵(低解像度のページ全体)が作られる", await page.evaluate(() => [...window.__apdf.editor.els.values()].some((el) => el.baseScale > 0 && el.base.width > 1)));

// 見えているページに、絵のない(白い)部分がないかを1フレームごとに数える
await page.evaluate(() => {
  const ed = window.__apdf.editor;
  window.__white = 0;
  window.__frames = 0;
  const tick = () => {
    if (!window.__watch) return;
    window.__frames++;
    const v = ed.viewer.getBoundingClientRect();
    for (const el of ed.els.values()) {
      const r = el.wrap.getBoundingClientRect();
      if (r.bottom < v.top || r.top > v.bottom || r.right < v.left || r.left > v.right) continue;
      if (el.baseScale) continue; // 下絵があればページ全体に絵がある
      if (!el.renderedScale) { window.__white++; break; }
      if (el.region) {
        const c = el.canvas.getBoundingClientRect();
        const ix0 = Math.max(r.left, v.left), ix1 = Math.min(r.right, v.right), iy0 = Math.max(r.top, v.top), iy1 = Math.min(r.bottom, v.bottom);
        if (c.left > ix0 + 2 || c.right < ix1 - 2 || c.top > iy0 + 2 || c.bottom < iy1 - 2) { window.__white++; break; }
      }
    }
    requestAnimationFrame(tick);
  };
  window.__watch = true;
  requestAnimationFrame(tick);
});

const vb = await page.evaluate(() => { const r = window.__apdf.editor.viewer.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
async function pinch(d0, d1) {
  const [x, y] = vb;
  await touch("touchStart", [{ x: x - d0, y, id: 1 }, { x: x + d0, y, id: 2 }]);
  for (let i = 1; i <= 16; i++) { const d = d0 + ((d1 - d0) * i) / 16; await touch("touchMove", [{ x: x - d, y, id: 1 }, { x: x + d, y, id: 2 }]); }
  await touch("touchEnd", []);
  await page.waitForTimeout(700);
}
await pinch(30, 150);
await pinch(30, 150);
const zin = await page.evaluate(() => { const ed = window.__apdf.editor; const el = ed.els.get(ed.curPageId); return { zoom: ed.zoom, region: !!el.region }; });
check("ピンチで大きく拡大すると、見えている範囲だけを細かく描く", zin.zoom > 10 && zin.region, JSON.stringify(zin));
const stIn = await state();
await pinch(150, 30);
await pinch(150, 30);
// ホイール(トラックパッドのピンチ)でも拡大縮小
const wz = await page.evaluate(async ([x, y]) => {
  const ed = window.__apdf.editor;
  const z0 = ed.zoom;
  let calls = 0;
  const orig = ed.zoomAt;
  ed.zoomAt = function (...a) { calls++; return orig.apply(this, a); };
  for (let i = 0; i < 10; i++) ed.viewer.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  ed.zoomAt = orig;
  return { calls, ratio: ed.zoom / z0, want: Math.exp(400 * 0.0025) };
}, vb);
check("ホイールの連続入力は1フレームにまとめて倍率を変える(倍率は同じだけ変わる)", wz.calls === 1 && Math.abs(wz.ratio - wz.want) < 1e-6, JSON.stringify(wz));
await page.evaluate(([x, y]) => {
  const v = window.__apdf.editor.viewer;
  for (let i = 0; i < 10; i++) v.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
}, vb);
await frame();
await page.waitForTimeout(600);
const w = await page.evaluate(() => { window.__watch = false; return { white: window.__white, frames: window.__frames }; });
check("拡大縮小のあいだ、白いページ(絵のない部分)が出ない", w.frames > 30 && w.white === 0, JSON.stringify(w));

const st1 = await state();
for (const [name, s] of [["拡大中", stIn], ["縮小後", st1]]) {
  check(`${name}: ペンの線(データ・画面)が変わらない`, s.n === st0.n && s.pts === st0.pts && s.svg === st0.svg, JSON.stringify({ s, st0 }));
  check(`${name}: 選択が保たれる`, s.sel === pen.id && s.handles > 0, JSON.stringify(s));
  check(`${name}: 表示中のページが変わらない`, s.cur === st0.cur, JSON.stringify(s));
}

// 画面から離れて細かい描画を手放したページも、戻ったときには下絵がすぐ見える
const back = await page.evaluate(async () => {
  const S = window.__apdf, ed = S.editor;
  ed.setZoom(6);
  await new Promise((r) => setTimeout(r, 400));
  ed.viewer.scrollTop = ed.viewer.scrollHeight; // 最後のページへ
  await new Promise((r) => setTimeout(r, 600));
  const first = ed.els.get(S.model.pages[0].id);
  const released = !first.renderedScale;
  ed.viewer.scrollTop = 0;
  await new Promise((r) => requestAnimationFrame(r));
  return { released, base: first.baseScale > 0 && first.base.width > 1 };
});
check("離れたページは細かい描画を手放す(メモリ節約)", back.released, JSON.stringify(back));
check("戻ったページは下絵ですぐ表示される(白くならない)", back.base, JSON.stringify(back));

check("JSエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
process.exit(s.fail ? 1 : 0);
