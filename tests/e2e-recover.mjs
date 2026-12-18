// E2E: 端末内に保存していたPDF本体が読めなくなっても(Chrome/Edge の NotFoundError など)、
// 元のPDFから読み直して、端末内に残っている編集内容を重ねて開ける
import { readFileSync } from "node:fs";
import { launch, register, openPdf, setZoom1, drag, tool, shapes, check, summary } from "./e2e-lib.mjs";

const env = await launch();
const { page, errors } = env;
const pdf = Array.from(readFileSync("tests/fixtures/sample.pdf"));
await page.addInitScript(() => {
  Object.defineProperty(window, "launchQueue", { configurable: true, value: { setConsumer: (fn) => (window.__lq = fn) } });
  // IndexedDB の PDF本体(src:...)の読み出しを、Chrome で実際に出る NotFoundError で失敗させる
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) {
    if (window.__breakSrc && typeof key === "string" && key.startsWith("src:")) {
      throw new DOMException("A requested file or directory could not be found at the time an operation was processed.", "NotFoundError");
    }
    return get.call(this, key);
  };
});
await page.goto(env.base);
await register(page, "recover01");
await page.evaluate(async (arr) => {
  const root = await navigator.storage.getDirectory();
  const h = await root.getFileHandle("orig.pdf", { create: true });
  const w = await h.createWritable();
  await w.write(new Uint8Array(arr));
  await w.close();
}, pdf);

const drawAndCloseAll = async () => {
  await setZoom1(page);
  await tool(page, "rect");
  await drag(page, 0, [100, 100], [300, 200]);
  await page.waitForTimeout(1500); // 端末内への自動保存
  await page.click("#btnFile");
  await page.locator("#menu button", { hasText: "すべて閉じる" }).click();
  // 書き込みがあるので「保存しますか?」が出る → 保存しないで閉じる(編集は履歴に残る)
  await page.click("dialog[open] #closeDiscard", { timeout: 10000 });
  await page.waitForFunction(() => window.__apdf.tabs.length === 0 && window.__apdf.model.pages.length === 0, null, { timeout: 15000 });
};
const openFromHistory = async (id) => {
  await page.click("#emptyHistory");
  await page.waitForSelector("dialog[open] .item");
  await page.locator(`dialog[open] [data-open="${id}"]`).click();
};

/* ---------- ① PCで開いたファイル(場所あり): 履歴から開くと、覚えている場所から読み直す ---------- */
await page.evaluate(async () => {
  const h = await (await navigator.storage.getDirectory()).getFileHandle("orig.pdf");
  window.__lq({ files: [h] });
});
await page.waitForFunction(() => window.__apdf.model.pages.length > 0, null, { timeout: 20000 });
const idA = await page.evaluate(() => window.__apdf.model.meta.projectId);
await drawAndCloseAll();
await page.evaluate(() => (window.__breakSrc = true));
await openFromHistory(idA);
await page.waitForFunction((id) => window.__apdf.model.meta.projectId === id && window.__apdf.model.pages.length > 0, idA, { timeout: 20000 });
check("PDF本体が読めなくても履歴から開ける", true);
check("書き込んだ図形が残っている", (await shapes(page)).some((s) => s.type === "rect"));
check("未保存の状態のまま", await page.evaluate(() => window.__apdf.model.meta.unsaved === true));
check("復元したことを知らせる", (await page.textContent("#toast")).includes("復元しました"));
check("英語のエラーは出ない", !(await page.textContent("#toast")).includes("could not be found"));
await page.evaluate(() => (window.__breakSrc = false));
const resaved = await page.evaluate(async (id) => {
  const data = await new Promise((res) => {
    const r = indexedDB.open("apdf_recover01");
    r.onsuccess = () => {
      const g = r.result.transaction("projects").objectStore("projects").get(id);
      g.onsuccess = () => res(g.result);
    };
  });
  const src = await new Promise((res) => {
    const r = indexedDB.open("apdf_recover01");
    r.onsuccess = () => {
      const g = r.result.transaction("projects").objectStore("projects").get("src:" + data.sources[0].id);
      g.onsuccess = () => res(g.result);
    };
  });
  return !!src?.bytes?.length;
}, idA);
check("読み直したPDF本体を保存し直す(次からは普通に開ける)", resaved);

/* ---------- ② 場所が分からないファイル: 同じファイルを開き直すと、その中身で補う ---------- */
await page.click("#btnFile");
await page.locator("#menu button", { hasText: "すべて閉じる" }).click();
await page.click("dialog[open] #closeDiscard", { timeout: 10000 }); // まだ元のファイルに保存していない書き込みがある
await page.waitForFunction(() => window.__apdf.tabs.length === 0 && window.__apdf.model.pages.length === 0, null, { timeout: 15000 });
await openPdf(page, "tests/fixtures/rotated.pdf");
const idB = await page.evaluate(() => window.__apdf.model.meta.projectId);
await drawAndCloseAll();
await page.evaluate(() => (window.__breakSrc = true));
await page.setInputFiles("#fileOpen", "tests/fixtures/rotated.pdf");
await page.waitForFunction((id) => window.__apdf.model.meta.projectId === id && window.__apdf.model.pages.length > 0, idB, { timeout: 20000 });
check("同じファイルを開き直すと、端末内の編集内容つきで開ける", (await shapes(page)).some((s) => s.type === "rect"));

/* ---------- ③ 元のファイルが分からない: 選んでもらう。キャンセルなら日本語で知らせる ---------- */
await page.click("#btnFile");
await page.locator("#menu button", { hasText: "すべて閉じる" }).click();
await page.click("dialog[open] #closeDiscard", { timeout: 10000 }); // まだ元のファイルに保存していない書き込みがある
await page.waitForFunction(() => window.__apdf.tabs.length === 0 && window.__apdf.model.pages.length === 0, null, { timeout: 15000 });
await openFromHistory(idB);
await page.waitForSelector("dialog[open] h2:has-text('元のPDFを選んでください')", { timeout: 15000 });
check("元のPDFを選ぶよう案内する", true);
await page.locator("dialog[open] button", { hasText: "キャンセル" }).click();
await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("PDF本体を読み込めませんでした"), null, { timeout: 10000 });
check("キャンセルすると日本語で知らせる", true);
// 選んだ場合
await openFromHistory(idB);
await page.waitForSelector("dialog[open] h2:has-text('元のPDFを選んでください')", { timeout: 15000 });
// ファイル選択画面の代わりに、OPFS に置いた元のPDFを返す
await page.evaluate(async (arr) => {
  const h = await (await navigator.storage.getDirectory()).getFileHandle("rotated.pdf", { create: true });
  const w = await h.createWritable();
  await w.write(new Uint8Array(arr));
  await w.close();
  window.showOpenFilePicker = async () => [h];
}, Array.from(readFileSync("tests/fixtures/rotated.pdf")));
await page.locator("dialog[open] button", { hasText: "元のPDFを選ぶ" }).click();
await page.waitForFunction((id) => window.__apdf.model.meta.projectId === id && window.__apdf.model.pages.length > 0, idB, { timeout: 20000 });
check("選んだ元のPDFに編集内容を重ねて開ける", (await shapes(page)).some((s) => s.type === "rect"));

check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
console.log(`recover: ${s.pass} pass / ${s.fail} fail`);
process.exit(s.fail ? 1 : 0);
