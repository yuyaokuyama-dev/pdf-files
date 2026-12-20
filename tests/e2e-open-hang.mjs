// E2E: 履歴のファイルとの「同じ場所か」の比較が返ってこなくても(Googleドライブ上のファイルなど)、PDFを開ける (v1.55.1)
import { readFileSync } from "node:fs";
import { launch, register, check, summary } from "./e2e-lib.mjs";

const env = await launch();
const { page, errors } = env;
await page.goto(env.base);
await register(page, "openhang01");
await page.waitForFunction(() => window.__apdf.historyReady === true);
const b64 = readFileSync("tests/fixtures/sample.pdf").toString("base64");
await page.evaluate(async (b64) => {
  const S = window.__apdf;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const dir = await navigator.storage.getDirectory();
  const fh = await dir.getFileHandle("sample.pdf", { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
  // 履歴に、同じ名前で場所の比較が返ってこないファイル(Googleドライブ上のものを想定)が多数ある
  const getAll = S.store.getAll;
  const stuck = { kind: "file", name: "sample.pdf", isSameEntry: () => new Promise(() => {}) };
  S.store.getAll = async (store) => {
    const rs = await getAll(store);
    if (store !== "recents") return rs;
    return [...rs, ...Array.from({ length: 20 }, (_, i) => ({ id: "g" + i, name: "sample.pdf", updatedAt: i, pages: 1, unsaved: false, fileKey: "sha256:x" + i, fileHandle: stuck }))];
  };
  window.showOpenFilePicker = async () => [fh];
}, b64);
const t0 = Date.now();
await page.click("#emptyOpen");
const opened = await page.waitForFunction(() => window.__apdf.model?.pages.length > 0, null, { timeout: 15000 }).then(() => true, () => false);
const ms = Date.now() - t0;
check("場所の比較が返ってこない履歴があっても、PDFが開く", opened);
check("待ち時間は短い(まとめて比べて打ち切る)", ms < 6000, ms + "ms");
check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const r = summary();
console.log(`open-hang: ${r.pass} pass / ${r.fail} fail`);
process.exit(r.fail ? 1 : 0);
