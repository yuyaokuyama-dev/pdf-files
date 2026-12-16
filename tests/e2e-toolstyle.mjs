// E2E: 色・太さなどの設定はツールごとに別々に覚える(ペンを青にしても四角は赤のまま)。再読み込み後も残る
import { launch, register, openPdf, setZoom1, tool, shapes, drag, check, summary } from "./e2e-lib.mjs";

const RED = "#e11d48", BLUE = "#2563eb", GREEN = "#16a34a", PURPLE = "#7c3aed";
const env = await launch();
const { page, errors } = env;
await page.goto(env.base);
await page.evaluate(() => localStorage.removeItem("apdf_defaults_v1"));
await register(page, "ts01");
await openPdf(page, "tests/fixtures/sample.pdf");
await setZoom1(page);

const swatch = (c) => page.click(`#props .sw[data-for="color"][data-c="${c}"]`);
const styleOf = (t) => page.evaluate((k) => ({ ...window.__apdf.editor.styleFor(k) }), t);
const panelColor = () => page.locator('#props input[type=color][data-k="color"]').inputValue();

// ペンを青に(何も選んでいない状態でツールの色を変える)
await tool(page, "pen");
await swatch(BLUE);
await drag(page, 0, [100, 100], [200, 140]);
check("ペンは青で描ける", (await shapes(page)).at(-1).style.color === BLUE);

// 四角はペンの色に影響されない
await tool(page, "rect");
check("四角のパネルは赤のまま", (await panelColor()) === RED, await panelColor());
await drag(page, 0, [100, 200], [200, 260]);
const rect = (await shapes(page)).at(-1);
check("四角は赤で描ける", rect.type === "rect" && rect.style.color === RED, JSON.stringify(rect.style));

// 作った直後の四角を緑に → 四角の設定だけ緑になる
await swatch(GREEN);
check("作った四角が緑になる", (await shapes(page)).at(-1).style.color === GREEN);
check("四角の設定が緑になる", (await styleOf("rect")).color === GREEN);
check("ペンは青のまま", (await styleOf("pen")).color === BLUE);
check("直線は赤のまま", (await styleOf("line")).color === RED);

// 直線の太さだけを変えても、ペンの太さは変わらない
await tool(page, "line");
await page.fill('#props input[type=number][data-k="width"]', "3");
await page.locator('#props input[type=number][data-k="width"]').dispatchEvent("change");
check("直線の太さが3になる", (await styleOf("line")).width === 3);
check("ペンの太さはそのまま", (await styleOf("pen")).width === 1);
await tool(page, "pen");
check("ペンを選ぶとパネルは青", (await panelColor()) === BLUE, await panelColor());

// 再読み込みしても残る
await page.reload();
await page.waitForFunction(() => window.__apdf?.editor);
check("再読み込み後もペンは青", (await styleOf("pen")).color === BLUE);
check("再読み込み後も四角は緑", (await styleOf("rect")).color === GREEN);
check("再読み込み後も直線は赤・太さ3", (await styleOf("line")).color === RED && (await styleOf("line")).width === 3);

// 旧版(全ツール共通)の設定は、各ツールの初期値として引き継ぐ
await page.evaluate((c) => localStorage.setItem("apdf_defaults_v1", JSON.stringify({ style: { color: c, width: 2 } })), PURPLE);
await page.reload();
await page.waitForFunction(() => window.__apdf?.editor);
const old = await styleOf("ellipse");
check("旧版の設定を引き継ぐ", old.color === PURPLE && old.width === 2, JSON.stringify(old));

check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const r = summary();
console.log(`toolstyle: ${r.pass} pass / ${r.fail} fail`);
process.exit(r.fail ? 1 : 0);
