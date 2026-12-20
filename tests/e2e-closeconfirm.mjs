// E2E: 閉じるときの保存確認(書き込みがあれば「保存しますか?」/ 無ければそのまま閉じる / ブラウザを閉じるときの確認)
import { launch, register, openPdf, setZoom1, tool, drag, check, summary } from "./e2e-lib.mjs";

const env = await launch();
const { page, errors } = env;
await page.goto(env.base);
await register(page, "close01");
await openPdf(page, "tests/fixtures/sample.pdf");
const id1 = await page.evaluate(() => window.__apdf.model.meta.projectId);
const menu = async (label) => { await page.click("#btnFile"); await page.locator("#menu button", { hasText: label }).click(); };
const tabCount = () => page.evaluate(() => document.querySelectorAll("#tabbar .tab").length);
const dlgOpen = () => page.locator("dialog[open] #closeSave").count();

// 1. 書き込みの無いファイル(白紙)は、聞かずにそのまま閉じる
await menu("白紙から新規作成");
await page.waitForFunction(() => window.__apdf.model.meta.name === "白紙.pdf");
await page.locator("#tabbar .tab.on .tab-x").click();
await page.waitForFunction((id) => window.__apdf.model.meta.projectId === id, id1, { timeout: 10000 }).catch(() => {});
check("書き込みが無ければ確認なしで閉じる", (await dlgOpen()) === 0 && (await page.evaluate(() => window.__apdf.model.meta.projectId)) === id1);

// 2. 書き込みをしたファイルを×で閉じる → 「保存しますか?」
await menu("白紙から新規作成");
await page.waitForFunction(() => window.__apdf.model.meta.name === "白紙.pdf" && document.querySelectorAll('.page[data-rendered="1"]').length >= 1);
const id2 = await page.evaluate(() => window.__apdf.model.meta.projectId);
await setZoom1(page);
await tool(page, "rect");
await drag(page, 0, [100, 100], [300, 200]);
check("書き込むと編集ありになる", await page.evaluate(() => window.__apdf.model.meta.edited === true));

// ブラウザのタブ・ウィンドウを閉じるとき: ブラウザの決まった確認が出る
const beforeUnload = await page.evaluate(() => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
});
check("書き込みがあるとブラウザを閉じるときに確認する(beforeunload)", beforeUnload);

await page.locator("#tabbar .tab.on .tab-x").click();
await page.waitForSelector("dialog[open] #closeSave", { timeout: 10000 });
const buttons = await page.locator("dialog[open] .foot button").allTextContents();
check("保存 / 保存しないで閉じる / キャンセル を選べる", buttons.join() === "キャンセル,保存しないで閉じる,保存", JSON.stringify(buttons));
check("ダイアログにファイル名が出る", (await page.textContent("dialog[open] .dlg-body")).includes("白紙.pdf"));
await page.locator("dialog[open] .foot button", { hasText: "キャンセル" }).click();
await page.waitForTimeout(300);
check("キャンセルすると閉じない", (await tabCount()) === 2 && (await page.evaluate(() => window.__apdf.model.meta.projectId)) === id2);

// 「保存」: 保存先の選択をやめたら閉じない
await page.evaluate(() => { window.showSaveFilePicker = async () => { throw new DOMException("cancel", "AbortError"); }; });
await page.locator("#tabbar .tab.on .tab-x").click();
await page.waitForSelector("dialog[open] #closeSave", { timeout: 10000 });
await page.click("dialog[open] #closeSave");
await page.waitForTimeout(500);
check("「保存」で保存をやめたら閉じない", (await tabCount()) === 2 && (await page.evaluate(() => window.__apdf.model.meta.projectId)) === id2);

// 「保存」: 保存できたら閉じる(端末内の保存場所へ)
await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const h = await root.getFileHandle("closed-save.pdf", { create: true });
  window.showSaveFilePicker = async () => h;
});
await page.locator("#tabbar .tab.on .tab-x").click();
await page.waitForSelector("dialog[open] #closeSave", { timeout: 10000 });
await page.click("dialog[open] #closeSave");
await page.waitForFunction((id) => window.__apdf.model.meta.projectId === id, id1, { timeout: 20000 }); // 残りのファイルの表示まで待つ
const saved = await page.evaluate(async () => {
  const f = await (await (await navigator.storage.getDirectory()).getFileHandle("closed-save.pdf")).getFile();
  return new TextDecoder().decode(new Uint8Array(await f.slice(0, 5).arrayBuffer()));
});
check("「保存」で保存してから閉じる", saved === "%PDF-");
const rec2 = await page.evaluate(async (id) => await window.__apdf.store.get("recents", id), id2);
check("保存して閉じたファイルは保存済みになる", rec2 && rec2.unsaved === false && !rec2.edited, JSON.stringify({ unsaved: rec2?.unsaved, edited: rec2?.edited }));

// 3. 「保存しないで閉じる」: 閉じて、編集内容は履歴に残る
await menu("白紙から新規作成");
await page.waitForFunction(() => window.__apdf.model.meta.name === "白紙.pdf" && document.querySelectorAll('.page[data-rendered="1"]').length >= 1);
const id3 = await page.evaluate(() => window.__apdf.model.meta.projectId);
await setZoom1(page);
await tool(page, "rect");
await drag(page, 0, [100, 100], [300, 200]);
await page.locator("#tabbar .tab.on .tab-x").click();
await page.waitForSelector("dialog[open] #closeDiscard", { timeout: 10000 });
await page.click("dialog[open] #closeDiscard");
await page.waitForFunction(() => document.querySelectorAll("#tabbar .tab").length <= 1, null, { timeout: 10000 });
const rec3 = await page.evaluate(async (id) => await window.__apdf.store.get("recents", id), id3);
await page.waitForFunction((id) => window.__apdf.model.meta.projectId === id, id1, { timeout: 10000 });
check("「保存しないで閉じる」で閉じ、編集内容は履歴に残る", !!rec3 && rec3.unsaved === true);

// 書き込みの無いファイルだけならブラウザを閉じるときも確認しない
const noPrompt = await page.evaluate(() => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return !e.defaultPrevented;
});
check("書き込みが無ければブラウザを閉じるときも確認しない", noPrompt);

check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const s = summary();
console.log(`closeconfirm: ${s.pass} pass / ${s.fail} fail`);
process.exit(s.fail ? 1 : 0);
