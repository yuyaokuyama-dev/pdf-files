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

check("JSエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
process.exit(s.fail ? 1 : 0);
