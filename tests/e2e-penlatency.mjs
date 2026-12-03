// E2E: ペンの低遅延化(penlatency.js)
// - 書いている途中の線は canvas 層に描く(拡大時は見えている範囲だけ)。離すと SVG の線に置き換わり、canvas は外れる
// - 予測点(getPredictedEvents)は先端にだけ描き、確定する点列には入れない
// - 設定で1つずつ切り替えられ、計測表示(HUD)が出る
import { launch, register, openPdf, check, summary } from "./e2e-lib.mjs";

const env = await launch({ mobile: true });
const { page, errors } = env;
await page.goto(env.base);
await register(page, "penlat01");
await openPdf(page, "tests/fixtures/sample.pdf");
await page.tap('.tool[data-tool="pen"]');
const cdp = await env.ctx.newCDPSession(page);
const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const box = await page.evaluate(() => { const r = document.querySelector(".page svg.overlay").getBoundingClientRect(); return [r.left, r.top]; });

check("既定では予測描画・canvas層・即時描画・高頻度入力が有効、計測表示は無効", await page.evaluate(() => {
  const l = window.__apdf.editor.penLat;
  return l.predict && l.canvas && l.sync && l.raw && !l.hud;
}));

// 1) canvas 層で書く
const cx = box[0] + 100, cy = box[1] + 150;
await touch("touchStart", cx, cy);
for (let i = 1; i <= 30; i++) await touch("touchMove", cx + i * 3, cy + Math.sin(i / 3) * 20);
await frame();
const mid1 = await page.evaluate(() => {
  const cs = [...document.querySelectorAll(".page canvas.pen-draft")];
  const ink = (c) => {
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  };
  return { count: cs.length, ink: cs.map(ink), svgPath: !!document.querySelector(".page svg.draftsvg .shape-pen path") };
});
check("書いている途中の線は canvas 層(確定区間 + 先端)に描かれる", mid1.count === 2 && mid1.ink[0] + mid1.ink[1] > 50, JSON.stringify(mid1));
check("canvas 層を使うときは SVG の下書きを作らない", !mid1.svgPath);
await touch("touchEnd");
await frame();
const end1 = await page.evaluate(() => ({ left: document.querySelectorAll(".page canvas.pen-draft").length, shapes: window.__apdf.model.pages[0].shapes.length, svg: document.querySelectorAll(".page .layer .shape-pen").length }));
check("離すと canvas 層は外れ、線は SVG で確定する", end1.left === 0 && end1.shapes === 1 && end1.svg === 1, JSON.stringify(end1));

// 2) 予測点: 合成した pointermove(predictedEvents 付き)を送る。先端には描くが、確定する点列には入れない
await touch("touchStart", cx, cy + 120);
for (let i = 1; i <= 10; i++) await touch("touchMove", cx + i * 4, cy + 120);
await frame();
const pr = await page.evaluate(([x, y]) => {
  const ed = window.__apdf.editor;
  const g = ed.g;
  const svg = ed.els.get(g.pageId).svg;
  const id = g.id;
  const mk = (px) => new PointerEvent("pointermove", { pointerId: id, pointerType: "touch", clientX: px, clientY: y, bubbles: true, isPrimary: true });
  const real = mk(x + 44);
  const far = mk(x + 140);
  const ev = new PointerEvent("pointermove", { pointerId: id, pointerType: "touch", clientX: x + 44, clientY: y, bubbles: true, isPrimary: true, coalescedEvents: [real], predictedEvents: [far] });
  const hasApi = typeof ev.getPredictedEvents === "function" && ev.getPredictedEvents().length === 1;
  svg.dispatchEvent(ev);
  const pred = g.pred.map((p) => p.slice());
  const lastReal = g.pts[g.pts.length - 1].slice();
  return { hasApi, pred, lastReal, n: g.pts.length };
}, [cx, cy + 120]);
check("予測点は先端用に保持される", !pr.hasApi || (pr.pred.length === 1 && pr.pred[0][0] > pr.lastReal[0] + 20), JSON.stringify(pr));
await touch("touchEnd");
await frame();
const fin = await page.evaluate(() => {
  const sh = window.__apdf.model.pages[0].shapes.at(-1);
  return { maxX: Math.max(...sh.pts.map((p) => p[0])) };
});
check("確定した線には予測点が入らない(実際の点だけ)", fin.maxX < pr.lastReal[0] + 1, JSON.stringify({ fin, pr }));

// 3) 拡大時の canvas 層は画面に見えている範囲だけ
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
for (let i = 1; i <= 20; i++) await touch("touchMove", zx + i * 3, zy + Math.sin(i / 4) * 30);
await frame();
const zc = await page.evaluate(() => {
  const c = document.querySelector(".page canvas.pen-draft");
  const r = c.getBoundingClientRect();
  const v = window.__apdf.editor.viewer.getBoundingClientRect();
  const wr = c.parentElement.getBoundingClientRect();
  return { area: r.width * r.height, viewArea: v.width * v.height, pageArea: wr.width * wr.height, px: c.width * c.height };
});
check("拡大時の canvas 層は見えている範囲ほどの大きさ(ページ全体ではない)", zc.area < zc.viewArea * 1.5 && zc.area < zc.pageArea / 4 && zc.px <= 12e6 + 1, JSON.stringify(zc));
await touch("touchEnd");
await frame();
await page.evaluate(() => window.__apdf.editor.setZoom(1));
await page.waitForTimeout(300);

// 4) canvas を切ると従来の SVG 下書き、計測表示を入れると HUD が出る
await page.evaluate(() => { window.__apdf.editor.viewer.scrollTop = 0; window.__apdf.editor.viewer.scrollLeft = 0; window.__apdf.editor.setPenLatency({ canvas: false, hud: true }); });
await page.waitForTimeout(200);
const b2 = await page.evaluate(() => { const r = document.querySelector(".page svg.overlay").getBoundingClientRect(); return [r.left, r.top]; });
await touch("touchStart", b2[0] + 100, b2[1] + 300);
for (let i = 1; i <= 15; i++) await touch("touchMove", b2[0] + 100 + i * 3, b2[1] + 300 + i);
await frame();
const svgMode = await page.evaluate(() => ({ canvas: document.querySelectorAll(".page canvas.pen-draft").length, svg: !!document.querySelector(".page svg.draftsvg .shape-pen path") }));
check("高速描画層を切ると SVG の下書きで描く", svgMode.canvas === 0 && svgMode.svg, JSON.stringify(svgMode));
await touch("touchEnd");
await frame();
const hud = await page.evaluate(() => ({ text: document.querySelector(".pen-hud")?.textContent || "", stats: window.__apdf.editor.lastPenStats }));
check("計測表示: 1画ごとに方式・入力頻度・描画時間が出る", /SVG/.test(hud.text) && /回\/秒/.test(hud.text) && hud.stats?.points > 1, hud.text);
await page.evaluate(() => window.__apdf.editor.setPenLatency({ hud: false }));
check("計測表示を切ると HUD は消える", await page.evaluate(() => !document.querySelector(".pen-hud")));

// 5) 設定画面から切り替えて保存できる
await page.evaluate(() => window.__apdf.editor.setPenLatency({}));
{
  await page.evaluate(() => { window.__apdf.openSettings(); });
  await page.waitForSelector("#stPenLat");
  await page.evaluate(() => { document.querySelector("#stPenLat").open = true; });
  await page.click('[data-penlat="predict"]');
  await page.click('[data-penlat="hud"]');
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForTimeout(300);
  const saved = await page.evaluate(() => window.__apdf.editor.penLat);
  check("設定画面で予測描画を切り、計測表示を入れて保存できる", saved.predict === false && saved.hud === true && saved.canvas === true, JSON.stringify(saved));
}

check("エラーが出ない", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
console.log(`penlatency: ${s.pass} pass / ${s.fail} fail`);
process.exit(s.fail ? 1 : 0);
