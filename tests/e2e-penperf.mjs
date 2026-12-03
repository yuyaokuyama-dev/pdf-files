// E2E: iPhoneでペンが速く書いても追いつくよう、1画ごとの処理を軽くしている
// - 書き込み済みの線は描き直さず、足した1画だけ描く(取り消し・やり直しでは正しく描き直す)
// - 書いている途中の線は別の SVG 層に描き、path の d だけを更新する
// - 点の間隔は画面上の距離で決める(縮小表示で点が増えすぎない)
import { launch, register, openPdf, check, summary } from "./e2e-lib.mjs";

const env = await launch({ mobile: true });
const { page, errors } = env;
await page.goto(env.base);
await register(page, "penperf01");
await openPdf(page, "tests/fixtures/sample.pdf");
await page.tap('.tool[data-tool="pen"]');

// この試験は SVG の下書き(従来の描き方)を確かめる。canvas の下書きと予測描画は e2e-penlatency.mjs で確かめる
await page.evaluate(() => window.__apdf.editor.setPenLatency({ canvas: false, predict: false }));
const cdp = await env.ctx.newCDPSession(page);
const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
const box = await page.evaluate(() => { const r = document.querySelector(".page svg.overlay").getBoundingClientRect(); return [r.left, r.top]; });
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** 指で「の」の字のような線を書く。離す直前の下書きの様子も返す */
async function stroke(cx, cy) {
  await touch("touchStart", cx, cy);
  let draftNode = null, sameNode = true;
  for (let i = 1; i <= 40; i++) {
    const t = (i / 40) * Math.PI * 2.4;
    await touch("touchMove", cx + Math.cos(t) * (6 + i * 0.4), cy + Math.sin(t) * (6 + i * 0.4));
    if (i % 10 === 0) {
      await frame();
      const ok = await page.evaluate((first) => {
        const p = document.querySelector(".page svg.draftsvg .draft .shape-pen path");
        if (!p) return null;
        if (first) window.__draftPath = p;
        return window.__draftPath === p;
      }, draftNode === null);
      if (draftNode === null) draftNode = ok;
      else sameNode &&= ok === true;
    }
  }
  await frame();
  const info = await page.evaluate(() => ({
    inDraftSvg: !!document.querySelector(".page svg.draftsvg .draft .shape-pen"),
    inMainSvg: !!document.querySelector(".page svg.overlay:not(.draftsvg) .draft"),
  }));
  await touch("touchEnd");
  await frame();
  return { ...info, draftNode, sameNode };
}

const s1 = await stroke(box[0] + 80, box[1] + 120);
check("下書きは図形とは別の SVG 層に描かれる", s1.inDraftSvg && !s1.inMainSvg, JSON.stringify(s1));
check("書いている間は同じ path の d だけを更新する(作り直さない)", s1.draftNode === true && s1.sameNode, JSON.stringify(s1));
await page.evaluate(() => { window.__firstG = document.querySelector(".page .layer .shape-pen"); });
await stroke(box[0] + 160, box[1] + 120);
const kept = await page.evaluate(() => {
  const gs = [...document.querySelectorAll(".page .layer .shape-pen")];
  return { count: gs.length, sameFirst: gs[0] === window.__firstG, ids: gs.map((g) => g.dataset.id), model: window.__apdf.model.pages[0].shapes.map((s) => s.id) };
});
check("2画目を書いても、1画目の線は描き直さない", kept.sameFirst && kept.count === 2, JSON.stringify(kept));
check("画面の線の並びとデータが一致する", JSON.stringify(kept.ids) === JSON.stringify(kept.model));

await page.evaluate(() => window.__apdf.model.undo());
await frame();
check("取り消すと2画目が画面から消える", await page.evaluate(() => document.querySelectorAll(".page .layer .shape-pen").length === 1));
await page.evaluate(() => window.__apdf.model.redo());
await frame();
check("やり直すと2画目が戻る", await page.evaluate(() => document.querySelectorAll(".page .layer .shape-pen").length === 2));

// 色を変えると(図形の中身が変わる)描き直される
await page.evaluate(() => {
  const m = window.__apdf.model;
  const sh = m.pages[0].shapes[0];
  m.mutate(() => { sh.style.color = "#123456"; });
});
check("1画目の色を変えると画面にも反映される", await page.evaluate(() => document.querySelector(".page .layer .shape-pen path[fill='none']").getAttribute("stroke") === "#123456"));

// 点の間隔: 画面上でおよそ0.8px以上(縮小表示ではページ座標で広くなる)
const gap = await page.evaluate(() => {
  const S = window.__apdf;
  const pts = S.model.pages[0].shapes[1].pts;
  let min = Infinity;
  for (let i = 1; i < pts.length; i++) min = Math.min(min, Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { min, zoom: S.editor.zoom, need: Math.max(0.6, 0.8 / S.editor.zoom), n: pts.length };
});
check("点と点の間は画面上の距離で決まる最小間隔以上", gap.min >= gap.need - 1e-6, JSON.stringify(gap));

// 小さく書く: 半径4px(画面上)の円が、ほぼ同じ大きさで確定する(平滑化で内側に縮まない)
{
  const cx = box[0] + 240, cy = box[1] + 120, R = 4;
  await touch("touchStart", cx + R, cy);
  for (let i = 1; i <= 48; i++) { const t = (i / 48) * Math.PI * 2; await touch("touchMove", cx + R * Math.cos(t), cy + R * Math.sin(t)); }
  await touch("touchEnd");
  await frame();
  const sm = await page.evaluate(() => {
    const S = window.__apdf;
    const shapes = S.model.pages[0].shapes;
    const pts = shapes[shapes.length - 1].pts;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const k = document.querySelector(".page svg.overlay").getBoundingClientRect().width / S.model.pages[0].w;
    return { w: (Math.max(...xs) - Math.min(...xs)) * k, h: (Math.max(...ys) - Math.min(...ys)) * k, n: pts.length, zoom: S.editor.zoom, k, cnt: shapes.length };
  });
  check("小さく書いた円が縮まない(半径4px)", Math.abs(sm.w - 2 * R) < 0.6 && Math.abs(sm.h - 2 * R) < 0.6, JSON.stringify(sm));
}

// 拡大表示: 下書き層はページ全体ではなく、画面に見えている範囲の大きさだけにする(400%で数千万画素の層を毎フレーム描かない)
await page.evaluate(() => {
  const ed = window.__apdf.editor;
  ed.setZoom(4);
  ed.viewer.scrollLeft = 600;
  ed.viewer.scrollTop = 700;
});
await page.waitForTimeout(400);
const vb = await page.evaluate(() => { const r = window.__apdf.editor.viewer.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
const zx = vb[0] + vb[2] / 2, zy = vb[1] + vb[3] / 2;
await touch("touchStart", zx, zy);
for (let i = 1; i <= 30; i++) await touch("touchMove", zx + i * 3, zy + Math.sin(i / 4) * 30);
await frame();
const zd = await page.evaluate(([x, y]) => {
  const ds = document.querySelector(".page svg.draftsvg");
  const r = ds.getBoundingClientRect();
  const v = window.__apdf.editor.viewer.getBoundingClientRect();
  const wr = ds.parentElement.getBoundingClientRect();
  const path = ds.querySelector(".shape-pen path[fill='none']");
  const g = window.__apdf.editor.g;
  const last = g.pts[g.pts.length - 1];
  const sp = new DOMPoint(last[0], last[1]).matrixTransform(ds.getScreenCTM());
  const mp = new DOMPoint(last[0], last[1]).matrixTransform(ds.parentElement.querySelector("svg.overlay:not(.draftsvg)").getScreenCTM());
  return { draftArea: r.width * r.height, viewArea: v.width * v.height, pageArea: wr.width * wr.height, d: path?.getAttribute("d") || "", screen: [sp.x, sp.y], want: [mp.x, mp.y] };
}, [zx, zy]);
check("拡大時の下書き層は見えている範囲ほどの大きさ(ページ全体ではない)", zd.draftArea < zd.viewArea * 1.5 && zd.draftArea < zd.pageArea / 4, JSON.stringify({ draftArea: zd.draftArea, viewArea: zd.viewArea, pageArea: zd.pageArea }));
check("拡大時の下書きは確定後の線と同じ位置に描かれる", Math.hypot(zd.screen[0] - zd.want[0], zd.screen[1] - zd.want[1]) < 0.5, JSON.stringify({ screen: zd.screen, want: zd.want }));
await touch("touchEnd");
await frame();
const zf = await page.evaluate(() => {
  const ds = document.querySelector(".page svg.draftsvg");
  const shapes = window.__apdf.model.pages[0].shapes;
  const sh = shapes[shapes.length - 1];
  const p = document.querySelector(`.layer [data-id="${sh.id}"] path[fill="none"]`);
  return { vb: ds.getAttribute("viewBox"), styleW: ds.style.width, d: p?.getAttribute("d") || "", page: [window.__apdf.model.pages[0].w, window.__apdf.model.pages[0].h] };
});
check("書き終えると下書き層はページ全体の大きさに戻る", zf.vb === `0 0 ${zf.page[0]} ${zf.page[1]}` && zf.styleW === "", JSON.stringify(zf));
check("拡大時も下書きと確定後の線は同じ形(縮まない)", zd.d.length > 0 && zd.d === zf.d, `${zd.d.slice(0, 60)} / ${zf.d.slice(0, 60)}`);

check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
console.log(`penperf: ${s.pass} pass / ${s.fail} fail`);
process.exit(s.fail ? 1 : 0);
