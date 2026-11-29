// E2E: 印刷(編集内容を反映・ページ範囲・用紙の大きさ・iPhone は共有メニューの「プリント」)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { launch, register, openPdf, setZoom1, drag, tool, shapes, check, summary } from "./e2e-lib.mjs";

const require = createRequire((process.env.TOOLS_DIR || "/opt/npm-tools") + "/node_modules/");
const { PDFDocument } = require("pdf-lib");

/* ---------- パソコン: 画像にして印刷画面 ---------- */
{
  const env = await launch();
  const { page, errors } = env;
  // ヘッドレスでは印刷画面が出ないので、呼ばれた回数だけ数える
  await page.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await page.goto(env.base);
  await register(page, "print01");
  await openPdf(page, "tests/fixtures/sample.pdf");
  await setZoom1(page);
  const total = await page.evaluate(() => window.__apdf.model.pages.length);
  check("サンプルは3ページ", total === 3, total);
  await tool(page, "rect");
  await drag(page, 0, [100, 100], [300, 220]);
  check("1ページ目に四角を描いた", (await shapes(page)).some((s) => s.type === "rect"));
  await tool(page, "select");

  // 「保存・出力」メニューに印刷がある
  await page.click("#btnSave");
  check("「保存・出力」メニューに「印刷」がある", await page.locator("#menu:not([hidden])").getByText("印刷…").count() === 1);
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 300);

  // Ctrl+P で印刷の画面を開く
  await page.keyboard.press("Control+p");
  await page.waitForSelector("#dialogs dialog h2:text('印刷')");
  check("Ctrl+P でアプリの印刷画面が開く", true);
  // 範囲外はエラーで閉じない
  await page.fill("#prPages", "9");
  await page.check('input[name="prRange"][value="range"]');
  await page.click("#dialogs dialog .foot .btn.primary");
  await page.waitForTimeout(300);
  check("範囲外のページはエラーになり、画面は閉じない", await page.locator("#dialogs dialog").count() === 1);
  await page.fill("#prPages", "1, 3");
  await page.click("#dialogs dialog .foot .btn.primary");
  await page.waitForFunction(() => window.__printed > 0, null, { timeout: 30000 });
  const info = await page.evaluate(() => [...document.querySelectorAll("#printRoot .pf-sheet img")].map((i) => ({ ok: i.complete && i.naturalWidth > 0, w: i.naturalWidth, h: i.naturalHeight })));
  check("指定した2ページ(1, 3)だけを準備して印刷する", info.length === 2 && info.every((x) => x.ok), JSON.stringify(info));
  check("画面には印刷用の画像を出さない", await page.evaluate(() => getComputedStyle(document.getElementById("printRoot")).display === "none"));

  // 1ページ目の画像に、描いた四角(赤)が入っている
  const red = await page.evaluate(async () => {
    const img = document.querySelector("#printRoot .pf-sheet img");
    const pg = window.__apdf.model.pages[0];
    const c = document.createElement("canvas");
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const k = img.naturalWidth / pg.w;
    let n = 0;
    for (let x = 110; x < 290; x += 2) {
      for (const y of [100, 220]) {
        const d = g.getImageData(Math.round(x * k) - 3, Math.round(y * k) - 3, 7, 7).data;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 170 && d[i + 1] < 120 && d[i + 2] < 150) { n++; break; }
      }
    }
    return n;
  });
  check("印刷する画像に描いた図形が反映されている", red > 50, red);

  // 印刷のレイアウト: ページ数と用紙の大きさがページと同じ
  await page.emulateMedia({ media: "print" });
  check("印刷のときはアプリ画面を隠す", await page.evaluate(() => getComputedStyle(document.getElementById("app")).display === "none"));
  const pdf = await PDFDocument.load(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  const want = await page.evaluate(() => [0, 2].map((i) => [window.__apdf.model.pages[i].w, window.__apdf.model.pages[i].h]));
  const got = pdf.getPages().map((p) => [p.getWidth(), p.getHeight()]);
  check("印刷は2枚(白紙のページが増えない)", got.length === 2, got.length);
  check("用紙の大きさ・向きはページに合わせる", got.every((g, i) => Math.abs(g[0] - want[i][0]) < 1.5 && Math.abs(g[1] - want[i][1]) < 1.5), JSON.stringify({ got, want }));
  await page.emulateMedia({ media: "screen" });

  // 印刷が終わったら片付ける
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.waitForTimeout(1300);
  check("印刷後に印刷用の領域を片付ける", await page.evaluate(() => !document.getElementById("printRoot") && !document.getElementById("printStyle")));

  // 前回の指定を覚えている
  await page.keyboard.press("Control+p");
  await page.waitForSelector("#dialogs dialog h2:text('印刷')");
  check("前回のページ指定を覚えている", await page.inputValue("#prPages") === "1, 3" && await page.isChecked('input[name="prRange"][value="range"]'));
  await page.click("#dialogs dialog .foot .btn:not(.primary)");

  // 縦と横のページが混ざっていても、ページごとに用紙の向きを合わせる
  await page.evaluate(() => window.__apdf.model.insertBlank(1, { w: 841.89, h: 595.28 }));
  await page.keyboard.press("Control+p");
  await page.waitForSelector("#dialogs dialog h2:text('印刷')");
  await page.check('input[name="prRange"][value="all"]');
  const n0 = await page.evaluate(() => window.__printed);
  await page.click("#dialogs dialog .foot .btn.primary");
  await page.waitForFunction((n) => window.__printed > n, n0, { timeout: 30000 });
  await page.emulateMedia({ media: "print" });
  const mixed = await PDFDocument.load(await page.pdf({ preferCSSPageSize: true }));
  await page.emulateMedia({ media: "screen" });
  const want2 = await page.evaluate(() => window.__apdf.model.pages.map((p) => [p.w, p.h]));
  const got2 = mixed.getPages().map((p) => [p.getWidth(), p.getHeight()]);
  check("縦・横が混ざったファイルは、ページごとに用紙の向きを合わせる", got2.length === want2.length && got2.every((g, i) => Math.abs(g[0] - want2[i][0]) < 1.5 && Math.abs(g[1] - want2[i][1]) < 1.5), JSON.stringify({ got2, want2 }));

  // ブラウザのメニューから直接印刷したときは案内だけを出す
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.waitForTimeout(1300);
  await page.emulateMedia({ media: "print" });
  check("ブラウザから直接印刷したときは案内を出す", await page.evaluate(() => getComputedStyle(document.getElementById("printNote")).display === "block"));
  await page.emulateMedia({ media: "screen" });

  check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
  await env.close();
}

/* ---------- iPhone: 焼き込んだPDFを共有メニュー(プリント)へ ---------- */
{
  const env = await launch({ mobile: true });
  const { page, errors } = env;
  await page.addInitScript(() => {
    window.__shared = null;
    navigator.canShare = () => true;
    navigator.share = async (d) => { window.__shared = { name: d.files[0].name, type: d.files[0].type, bytes: [...new Uint8Array(await d.files[0].arrayBuffer())] }; };
  });
  await page.goto(env.base);
  await register(page, "print02");
  await openPdf(page, "tests/fixtures/sample.pdf");
  await page.evaluate(() => {
    const S = window.__apdf;
    const p = S.model.pages[1];
    const before = S.model.snapshot();
    p.shapes.push({ id: "hprint", type: "rect", pts: [[50, 50], [200, 150]], style: { color: "#e11d48", width: 2, fill: "none" } });
    S.model.commit(before);
  });
  await page.click("#btnSave");
  await page.locator("#menu:not([hidden])").getByText("印刷…").click();
  await page.waitForSelector("#dialogs dialog h2:text('印刷')");
  check("iPhone では画質の選択を出さない(PDFのまま渡す)", await page.locator("#prDpi").count() === 0);
  await page.check('input[name="prRange"][value="current"]');
  await page.click("#dialogs dialog .foot .btn.primary");
  await page.waitForSelector("#dialogs dialog h2:text('印刷の準備ができました')", { timeout: 30000 });
  await page.click("#dialogs dialog .foot .btn.primary");
  await page.waitForFunction(() => window.__shared, null, { timeout: 10000 });
  const sh = await page.evaluate(() => window.__shared);
  const pdf = await PDFDocument.load(new Uint8Array(sh.bytes));
  check("共有メニューにPDFを渡す", sh.type === "application/pdf" && /\.pdf$/.test(sh.name), sh.name);
  check("表示中の1ページだけのPDF", pdf.getPageCount() === 1, pdf.getPageCount());
  check("コンソールエラーなし(iPhone)", errors.length === 0, errors.join("\n"));
  await env.close();
}
summary();
