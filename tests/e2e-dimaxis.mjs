// E2E: 寸法線は水平・垂直が基本(ドラッグの向きに近い軸)。「自由角度」をオンにするとナナメの寸法(従来の挙動)。PC・iPhone・iPad
import { launch, register, openPdf, setZoom1, drag, tool, shapes, check, summary, devices } from "./e2e-lib.mjs";

const SHOT = process.env.SHOT_DIR || "/tmp";
const answer = async (page, v) => {
  await page.waitForSelector("#pdIn");
  const n0 = (await shapes(page)).filter((s) => s.type === "dim").length;
  const pre = await page.inputValue("#pdIn");
  await page.fill("#pdIn", v);
  await page.keyboard.press("Enter");
  await page.waitForFunction((n) => window.__apdf.model.pages[0].shapes.filter((s) => s.type === "dim").length > n, n0);
  return pre;
};
const lineOf = (page) => page.evaluate(() => {
  // 最後の寸法の寸法線(端部・補助線を除いた、いちばん長い path)の両端
  const g = [...document.querySelectorAll(".shape-dim")].at(-1);
  const ps = [...g.querySelectorAll("path")].filter((p) => !p.classList.contains("hit")).map((p) => (p.getAttribute("d") || "").match(/-?\d+(\.\d+)?/g)?.map(Number) || []);
  const segs = ps.filter((n) => n.length === 4).map(([a, b, c, d]) => ({ a: [a, b], b: [c, d], L: Math.hypot(c - a, d - b) }));
  return segs.sort((x, y) => y.L - x.L)[0];
});
const setChk = (page, k, v) => page.locator(`#props [data-k="${k}"]`).evaluate((el, v) => { el.checked = v; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }, v);

/* ---------------- PC ---------------- */
{
  const env = await launch();
  const { page, errors } = env;
  await page.goto(env.base);
  await register(page, "dimaxis01");
  await openPdf(page, "tests/fixtures/sample.pdf");
  await setZoom1(page);
  await page.evaluate(() => { window.__apdf.model.pages[0].scale = { ptsPerUnit: 1, unit: "mm" }; });

  // 既存データ(dimAngle なし)のナナメ寸法は、そのまま2点に平行に表示される
  await page.evaluate(() => {
    const S = window.__apdf;
    S.model.addShape(S.model.pages[0].id, { type: "dim", pts: [[80, 520], [380, 600]], off: 24, size: 12, endStyle: "dot", endSize: 6, text: "旧", style: { color: "#111", width: 1 } });
    S.editor.refreshLayer(S.model.pages[0]);
  });
  let ln = await lineOf(page);
  check("既存のナナメ寸法は従来どおり2点に平行", ln && Math.abs((ln.b[1] - ln.a[1]) / (ln.b[0] - ln.a[0]) - 80 / 300) < 0.01, JSON.stringify(ln));

  await tool(page, "dim");
  check("ツール設定に「自由角度」があり、既定はオフ", (await page.locator('#props [data-k="dimFree"]').count()) === 1 && !(await page.locator('#props [data-k="dimFree"]').isChecked()));
  await page.screenshot({ path: `${SHOT}/shot-dimaxis-panel.png` });
  // 横に長いナナメのドラッグ → 水平寸法
  await drag(page, 0, [100, 200], [400, 260]);
  let pre = await answer(page, "300");
  let d = (await shapes(page)).at(-1);
  check("横向きのドラッグは水平の寸法になる", d.dimAngle === 0, JSON.stringify(d));
  check("初期値は水平方向の長さ(300)", /^300/.test(pre), pre);
  ln = await lineOf(page);
  check("寸法線は水平で、遠いほうの点の外側にある", ln && Math.abs(ln.a[1] - ln.b[1]) < 0.01 && ln.a[1] > 260, JSON.stringify(ln));
  // 縦に長いドラッグ → 垂直寸法
  await tool(page, "dim");
  await drag(page, 0, [500, 150], [540, 450]);
  pre = await answer(page, "300");
  d = (await shapes(page)).at(-1);
  check("縦向きのドラッグは垂直の寸法になる", d.dimAngle === 90, JSON.stringify(d));
  check("初期値は垂直方向の長さ(300)", /^300/.test(pre), pre);
  ln = await lineOf(page);
  check("寸法線は垂直", ln && Math.abs(ln.a[0] - ln.b[0]) < 0.01, JSON.stringify(ln));
  // 端点を動かすと、軸方向の長さで測り直す
  const hs = page.locator('.handle[data-kind="v"][data-idx="1"]');
  if (await hs.count()) {
    const b = await hs.first().boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 + 50, { steps: 6 });
    await page.mouse.up();
    d = (await shapes(page)).at(-1);
    check("端点を動かすと垂直方向の長さで数値が直る(350)", d.text === "350" && d.dimAngle === 90, JSON.stringify(d));
    const lnM = await lineOf(page);
    check("端点を動かしても寸法線の位置はそのまま", lnM && Math.abs(lnM.a[0] - ln.a[0]) < 0.05, JSON.stringify([ln, lnM]));
    ln = lnM;
  } else check("端点ハンドルがある", false);
  // 寸法線の位置ハンドルを動かしても垂直のまま
  const oh = page.locator('.handle[data-kind="off"]');
  const ob = await oh.boundingBox();
  await page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2);
  await page.mouse.down();
  await page.mouse.move(ob.x + ob.width / 2 + 40, ob.y + ob.height / 2, { steps: 6 });
  await page.mouse.up();
  const ln2 = await lineOf(page);
  check("寸法線の位置を動かしても垂直のまま、40pt 右へ", ln2 && Math.abs(ln2.a[0] - ln2.b[0]) < 0.01 && Math.abs(ln2.a[0] - ln.a[0] - 40) < 1.5, JSON.stringify([ln, ln2]));
  await page.screenshot({ path: `${SHOT}/shot-dimaxis-pc.png` });

  // 自由角度オン → ナナメ寸法(従来)
  await page.evaluate(() => window.__apdf.editor.setSelection(null));
  await tool(page, "dim");
  await setChk(page, "dimFree", true);
  check("自由角度のオンが保存される", await page.evaluate(() => JSON.parse(localStorage.getItem("apdf_defaults_v1")).dimFree === true));
  await drag(page, 0, [100, 350], [400, 430]);
  pre = await answer(page, "x");
  d = (await shapes(page)).at(-1);
  check("自由角度オンではナナメの寸法(dimAngle なし)", d.dimAngle === undefined && d.off === 24, JSON.stringify(d));
  check("初期値は2点間の長さ(310)", /^310/.test(pre), pre);
  // 選んだ寸法のチェックを外すと水平・垂直に切り替わる
  await setChk(page, "dimFree", false);
  d = (await shapes(page)).at(-1);
  check("選んだ寸法を水平に切り替えられる", d.dimAngle === 0, JSON.stringify(d));
  await setChk(page, "dimFree", true);
  d = (await shapes(page)).at(-1);
  check("選んだ寸法を自由角度に戻せる", d.dimAngle === undefined, JSON.stringify(d));
  check("ツールの設定は選んだ寸法の切り替えで変わらない", await page.evaluate(() => window.__apdf.editor.dimFree === true));
  await page.evaluate(() => window.__apdf.editor.setSelection(null));
  await tool(page, "dim");
  await setChk(page, "dimFree", false);
  check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
  await env.close();
}

/* ---------------- iPhone / iPad(指でドラッグ) ---------------- */
for (const [name, dev] of [["iPhone", "iPhone 13"], ["iPad", "iPad Pro 11"]]) {
  const env = await launch({ mobile: true });
  await env.page.close();
  const ctx = await env.browser.newContext({ ...devices[dev] });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(env.base);
  await register(page, `dimaxis${name}`);
  await openPdf(page, "tests/fixtures/sample.pdf");
  await page.evaluate(() => window.__apdf.editor.setTool("dim"));
  await page.waitForTimeout(100);
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const r = await page.evaluate(() => { const S = window.__apdf; const b = S.editor.els.get(S.model.pages[0].id).svg.getBoundingClientRect(); return [b.left, b.top]; });
  const swipe = async (x0, y0, x1, y1) => {
    await touch("touchStart", x0, y0);
    for (let i = 1; i <= 12; i++) await touch("touchMove", x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * i) / 12);
    await touch("touchEnd");
  };
  await swipe(r[0] + 40, r[1] + 120, r[0] + 260, r[1] + 160);
  await answer(page, "1");
  let d = (await shapes(page)).at(-1);
  check(`${name}: 指で横にドラッグ → 水平の寸法`, d?.dimAngle === 0, JSON.stringify(d));
  await page.evaluate(() => { window.__apdf.editor.setSelection(null); window.__apdf.editor.setTool("dim"); });
  await swipe(r[0] + 300, r[1] + 100, r[0] + 330, r[1] + 300);
  await answer(page, "2");
  d = (await shapes(page)).at(-1);
  check(`${name}: 指で縦にドラッグ → 垂直の寸法`, d?.dimAngle === 90, JSON.stringify(d));
  // 設定パネル(寸法線のアイコン2回目 or 選択中のパネル)に「自由角度」が出て押せる
  const box = await page.locator('#props [data-k="dimFree"]').first();
  const visible = (await box.count()) && (await box.isVisible());
  check(`${name}: 選んだ寸法の設定に「自由角度」が出る`, !!visible);
  if (visible) {
    await box.tap();
    d = (await shapes(page)).at(-1);
    check(`${name}: タップでナナメ(自由角度)に切り替わる`, d.dimAngle === undefined, JSON.stringify(d));
  }
  await page.screenshot({ path: `${SHOT}/shot-dimaxis-${name}.png` });
  check(`${name}: コンソールエラーなし`, errors.length === 0, errors.join("\n"));
  await ctx.close();
  await env.close();
}

const { pass, fail } = summary();
console.log(`dimaxis: ${pass} pass / ${fail} fail`);
process.exit(fail ? 1 : 0);
