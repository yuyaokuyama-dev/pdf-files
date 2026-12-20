// E2E: 「PDFを開く」で途中のエラーを握りつぶさない。履歴の端末内データが読めなくても新しく開ける (v1.54.1)
import { readFileSync } from "node:fs";
import { launch, register, check, summary } from "./e2e-lib.mjs";

const env = await launch();
const { page, errors } = env;
await page.goto(env.base);
await register(page, "openfail01");
await page.waitForFunction(() => window.__apdf.historyReady === true);
const b64 = readFileSync("tests/fixtures/sample.pdf").toString("base64");

// 1) 同じ場所のファイルが履歴にあり(中身は前回から変わった・保存済み)、その端末内データが読めない(NotFoundError)
//    → 以前は古い履歴の削除で止まり、何も起きなかった。今は新しく開ける
await page.evaluate(async (b64) => {
  const S = window.__apdf;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  // 本物のファイルハンドル(場所)を作る(OPFS)
  const dir = await navigator.storage.getDirectory();
  const fh = await dir.getFileHandle("sample.pdf", { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
  await S.store.put("recents", { id: "broken1", name: "sample.pdf", updatedAt: 1, pages: 1, unsaved: false, fileKey: "sha256:old", fileHandle: fh });
  const get = S.store.get;
  S.store.get = async (store, k) => {
    if (store === "projects" && String(k).includes("broken")) throw new DOMException("A requested file or directory could not be found at the time an operation was processed.", "NotFoundError");
    return get(store, k);
  };
  // ファイル選択の画面は、同じ場所のファイルを選んだことにする
  window.showOpenFilePicker = async () => [fh];
}, b64);
await page.click("#emptyOpen");
const opened = await page.waitForFunction(() => window.__apdf.model?.pages.length > 0, null, { timeout: 15000 }).then(() => true, () => false);
const toastText = (await page.locator("#toast").textContent()) + " / dialog: " + (await page.evaluate(() => document.querySelector("#dialogs dialog[open]")?.innerText || ""));
check("履歴の端末内データが読めなくても、PDFを開ける", opened, toastText);
check("読めなかった古い履歴は消える", await page.evaluate(async () => !(await window.__apdf.store.get("recents", "broken1"))));

// 2) 開く途中でエラーになったら、何も起きないのではなくエラーを表示する
await page.evaluate(() => {
  const S = window.__apdf;
  document.querySelector("#toast").hidden = true;
  window.showOpenFilePicker = async () => [{ kind: "file", getFile: async () => ({ name: "x.pdf", type: "application/pdf", arrayBuffer: async () => { throw new DOMException("読み込めません", "NotReadableError"); } }) }];
  S.openPicker = null;
});
await page.evaluate(() => document.querySelector("#btnFile")?.click());
// ファイルメニューからでも空画面からでも同じ処理。メニューが無ければ直接空画面のボタンを使う
const menuItem = page.locator("text=PDFを開く(この端末)");
if (await menuItem.count()) await menuItem.first().click();
await page.waitForFunction(() => !document.querySelector("#toast").hidden && /ファイルを開けませんでした/.test(document.querySelector("#toast").textContent), null, { timeout: 10000 }).catch(() => {});
const t2 = await page.locator("#toast").textContent();
check("開く途中のエラーが画面に表示される", /ファイルを開けませんでした: 読み込めません/.test(t2), t2);

const real = errors.filter((e) => !/open file failed|NotReadableError|読み込めません/.test(e));
check("想定外のコンソールエラーなし", real.length === 0, real.join("\n"));
await env.close();
const r = summary();
console.log(`open-fail: ${r.pass} pass / ${r.fail} fail`);
process.exit(r.fail ? 1 : 0);
