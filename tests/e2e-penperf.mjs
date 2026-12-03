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

check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
console.log(`penperf: ${s.pass} pass / ${s.fail} fail`);
process.exit(s.fail ? 1 : 0);
