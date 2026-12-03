// E2E: iPhoneでは機能アイコンの1回目のタップで設定パネルを開かず、同じアイコンの2回目で開く。PCは従来どおり選ぶと開く
import { launch, register, openPdf, check, summary, devices } from "./e2e-lib.mjs";

const shown = (page) => page.evaluate(() => !document.querySelector("#props").hidden);
let fails = 0;
{
  const env = await launch({ mobile: true });
  const { page, errors } = env;
  await page.goto(env.base);
  await register(page, "toolset01");
  await openPdf(page, "tests/fixtures/sample.pdf");
  await page.tap('.tool[data-tool="pen"]');
  check("iPhone: ペンを1回押すとツールは選ばれる", await page.evaluate(() => window.__apdf.editor.tool === "pen"));
  check("iPhone: 1回目では設定パネルは開かない", !(await shown(page)));
  await page.tap('.tool[data-tool="pen"]');
  check("iPhone: 同じペンをもう一度押すと設定パネルが開く", await shown(page));
  await page.tap('.tool[data-tool="pen"]');
  check("iPhone: さらにもう一度押すと閉じる", !(await shown(page)));
  await page.tap('.tool[data-tool="pen"]');
  await page.tap('.tool[data-tool="rect"]');
  check("iPhone: 別のツールに切り替えると、パネルは閉じたまま", !(await shown(page)) && (await page.evaluate(() => window.__apdf.editor.tool === "rect")));
  await page.tap('.tool[data-tool="rect"]');
  check("iPhone: 四角も2回目で開く", await shown(page));
  check("iPhone: コンソールエラーなし", errors.length === 0, errors.join("\n"));
  await env.close();
}
{
  // iPhoneで「デスクトップ用Webサイトを表示」などで画面幅が800pxを超えていても、iPhoneなら2回目で開く
  const env = await launch({ mobile: true });
  await env.page.close();
  const ctx2 = await env.browser.newContext({ ...devices["iPhone 13"], viewport: { width: 980, height: 1700 } });
  const page = await ctx2.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(env.base);
  await register(page, "toolset03");
  await openPdf(page, "tests/fixtures/sample.pdf");
  await page.tap('.tool[data-tool="pen"]');
  check("iPhone(幅980px): ペンを1回押しても設定パネルは開かない", (await page.evaluate(() => window.__apdf.editor.tool === "pen")) && !(await shown(page)));
  await page.tap('.tool[data-tool="pen"]');
  check("iPhone(幅980px): 2回目で開く", await shown(page));
  check("iPhone(幅980px): エラーなし", errors.length === 0, errors.join("\n"));
  await env.close();
}
{
  const env = await launch();
  const { page, errors } = env;
  await page.goto(env.base);
  await register(page, "toolset02");
  await openPdf(page, "tests/fixtures/sample.pdf");
  await page.click('.tool[data-tool="pen"]');
  check("PC: ペンを選ぶと従来どおり設定パネルが開く", await shown(page));
  await page.click('.tool[data-tool="pen"]');
  check("PC: もう一度押しても開いたまま", await shown(page));
  check("PC: コンソールエラーなし", errors.length === 0, errors.join("\n"));
  await env.close();
}
const s = summary();
console.log(`toolsettings: ${s.pass} pass / ${s.fail} fail`);
process.exit(s.fail ? 1 : 0);
