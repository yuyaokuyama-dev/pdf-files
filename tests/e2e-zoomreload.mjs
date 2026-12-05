// E2E: 拡大縮小を続けてもメモリを溜めない/読み込み直しても開いていたページ・倍率に戻る
// - iPhone/iPad の Safari はメモリが尽きるとページを読み込み直し、ファイルが開き直して1ページ目に戻っていた
// - 描き直しで使い終わった canvas は、その場で画像メモリを手放す(幅・高さを0にする)
// - ファイルごとに表示位置(ページ・ページ内の位置・倍率)を覚え、開き直したときにそこへ戻す
import { launch, register, openPdf, check, summary } from "./e2e-lib.mjs";

const env = await launch({ mobile: true });
const { page, errors } = env;
await page.goto(env.base);
await register(page, "zoomreload01");
await openPdf(page, "tests/fixtures/sample.pdf");

// 描き直しのたびに作られた canvas が、表示に残っているもの以外すべて手放されているか
await page.evaluate(() => {
  const made = (window.__canvases = []);
  const orig = document.createElement.bind(document);
  document.createElement = (tag, ...a) => {
    const el = orig(tag, ...a);
    if (String(tag).toLowerCase() === "canvas") made.push(el);
    return el;
  };
});
for (const z of [1.5, 2.2, 3.1, 4.4, 2.6, 1.3, 3.7, 0.8]) {
  await page.evaluate((z) => window.__apdf.editor.setZoom(z), z);
  await page.waitForTimeout(450);
}
const mem = await page.evaluate(() => {
  const live = new Set(document.querySelectorAll(".page canvas"));
  const all = window.__canvases;
  const leaked = all.filter((c) => !live.has(c) && c.width * c.height > 0);
  document.createElement = Document.prototype.createElement;
  return { made: all.length, leaked: leaked.length, leakedPx: leaked.reduce((s, c) => s + c.width * c.height, 0) };
});
check("拡大縮小で使い終わった canvas の画像メモリを残さない", mem.made >= 8 && mem.leaked === 0, JSON.stringify(mem));
check("表示中のページは描けている", await page.evaluate(() => { const ed = window.__apdf.editor; const el = ed.els.get(window.__apdf.model.pages[0].id); return el.canvas.isConnected && el.canvas.width > 1 && !!el.wrap.dataset.rendered; }));

// 画像の合計を抑えるために手放したページも、見えたら描き直される(スクロールの止まったとき)
const redraw = await page.evaluate(async () => {
  const S = window.__apdf, ed = S.editor;
  ed.setZoom(1);
  await new Promise((r) => setTimeout(r, 500));
  const id = S.model.pages[0].id;
  ed.viewer.scrollTop = 0;
  ed.releaseCanvas(id);
  const before = !!ed.els.get(id).renderedScale;
  ed.viewer.dispatchEvent(new Event("scroll"));
  await new Promise((r) => setTimeout(r, 900));
  return { before, after: !!ed.els.get(id).renderedScale };
});
check("手放したページが見えたら描き直す", !redraw.before && redraw.after, JSON.stringify(redraw));

// 2ページ目の途中を 300% で見ている状態にする
const want = await page.evaluate(async () => {
  const S = window.__apdf, ed = S.editor;
  ed.setZoom(3);
  await new Promise((r) => setTimeout(r, 300));
  const el = ed.els.get(S.model.pages[1].id);
  const vr = ed.viewer.getBoundingClientRect();
  const r = el.wrap.getBoundingClientRect();
  ed.viewer.scrollTop += r.top - vr.top + 400 * ed.zoom; // 2ページ目の上から400ptの所
  ed.viewer.scrollLeft += r.left - vr.left + 120 * ed.zoom;
  await new Promise((r) => setTimeout(r, 700));
  return { ...ed.getView(), cur: ed.curPageId, id: S.model.meta.projectId };
});
check("表示位置が覚えられる", await page.evaluate((id) => { const v = window.__apdf.getSavedView(id); return v && v.page === 1 && Math.abs(v.zoom - 3) < 1e-6; }, want.id), JSON.stringify(want));

// Safari がページを読み込み直したのと同じ状態(タブはそのまま再読み込み)
await page.reload();
await page.waitForFunction(() => window.__apdf?.model?.pages.length > 0 && window.__apdf.viewReady, null, { timeout: 20000 });
await page.waitForTimeout(500);
const got = await page.evaluate(() => { const ed = window.__apdf.editor; return { ...ed.getView(), cur: ed.curPageId, id: window.__apdf.model.meta.projectId }; });
check("読み込み直しても同じファイルが開く", got.id === want.id, JSON.stringify(got));
check("読み込み直しても開いていたページに戻る(1ページ目に戻らない)", got.page === 1 && got.cur === want.cur, JSON.stringify({ got, want }));
check("倍率と、ページ内の位置も戻る", Math.abs(got.zoom - 3) < 1e-6 && Math.abs(got.x - want.x) < 2 && Math.abs(got.y - want.y) < 2, JSON.stringify({ got, want }));

// 読み込み直しが「続いた」とき(起動直後に落ちる)は、同じ倍率に戻さない/それでも続けば自動では開かない
// - 同じページ・倍率をそのまま開き直すと同じ所でまたメモリが尽き、Safari が「問題が繰り返し起きました」で止まる
check("ふだんの起動は level 0", await page.evaluate(() => window.__apdf.boot.level === 0));
await page.evaluate(() => window.__apdf.boot.simulateCrash()); // 落ちたのと同じ(画面を閉じた記録が残らない)
await page.reload();
await page.waitForFunction(() => window.__apdf?.model?.pages.length > 0 && window.__apdf.viewReady, null, { timeout: 20000 });
await page.waitForTimeout(500);
const safe = await page.evaluate(() => { const S = window.__apdf, ed = S.editor; return { level: S.boot.level, low: !!ed.lowMem, ...ed.getView(), cur: ed.curPageId, id: S.model.meta.projectId }; });
check("起動直後に落ちたあとは level 1・控えめな描画", safe.level === 1 && safe.low, JSON.stringify(safe));
check("level 1: 同じファイルの同じページは開く", safe.id === want.id && safe.page === 1 && safe.cur === want.cur, JSON.stringify(safe));
check("level 1: 倍率は戻さない(幅に合わせる)", safe.zoom < 3 - 0.5, JSON.stringify(safe));
const big = await page.evaluate(() => Math.max(...[...window.__apdf.editor.els.values()].map((e) => e.canvas.width * e.canvas.height)));
check("level 1: 1枚の画像は400万画素まで", big <= 4_000_000, String(big));

await page.evaluate(() => window.__apdf.boot.simulateCrash());
await page.reload();
await page.waitForFunction(() => window.__apdf?.boot && window.__apdf.editor && window.__apdf.tabs?.length > 0, null, { timeout: 20000 });
await page.waitForTimeout(1500);
const stop = await page.evaluate(() => ({ level: window.__apdf.boot.level, pages: window.__apdf.model.pages.length, banner: !document.querySelector("#banner").hidden && document.querySelector("#banner").textContent }));
check("続けて落ちたら level 2: ファイルを自動では開かない", stop.level === 2 && stop.pages === 0, JSON.stringify(stop));
check("level 2: 自動で開かなかったことを知らせる", typeof stop.banner === "string" && stop.banner.includes("自動では開きません"), JSON.stringify(stop));

// ふつうに閉じて開き直せば(pagehide あり)元どおり開く
await page.reload();
await page.waitForFunction(() => window.__apdf?.model?.pages.length > 0 && window.__apdf.viewReady, null, { timeout: 20000 });
check("正常に閉じたあとは level 0 に戻り、自動で開く", await page.evaluate(() => window.__apdf.boot.level === 0 && window.__apdf.model.pages.length > 0));

check("JSエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
process.exit(s.fail ? 1 : 0);
