// E2E: ペンで書いた線が、指/ペンを離した瞬間に形を変えない(描画中の線 = 確定後の線)
import { launch, register, openPdf, setZoom1, tool, shapes, toScreen, check, summary } from "./e2e-lib.mjs";

const env = await launch();
const { page, errors } = env;
await page.goto(env.base);
await register(page);
await openPdf(page, "tests/fixtures/sample.pdf");
await setZoom1(page);
await tool(page, "pen");

// この試験は SVG の下書き(従来の描き方)を確かめる。canvas の下書きと予測描画は e2e-penlatency.mjs で確かめる
await page.evaluate(() => window.__apdf.editor.setPenLatency({ canvas: false, predict: false }));

/** 手書きの小さな文字のような線(ぐるっと回る「の」の字)を書き、離す直前の下書きの path と確定後の path を返す */
async function writeGlyph(cx, cy, r) {
  const pts = [];
  for (let i = 0; i <= 80; i++) {
    const t = (i / 80) * Math.PI * 2.6;
    const rr = r * (0.35 + 0.65 * (i / 80));
    pts.push([cx + Math.cos(t) * rr, cy + Math.sin(t) * rr]);
  }
  const [sx, sy] = await toScreen(page, 0, pts[0][0], pts[0][1]);
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (const p of pts) {
    const [x, y] = await toScreen(page, 0, p[0], p[1]);
    await page.mouse.move(x, y);
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const draftD = await page.evaluate(() => document.querySelector(".draft .shape-pen path[fill='none']")?.getAttribute("d") || "");
  await page.mouse.up();
  const sh = (await shapes(page)).at(-1);
  const finalD = await page.evaluate((id) => document.querySelector(`.layer [data-id="${id}"] path[fill="none"], [data-id="${id}"] path[fill="none"]`)?.getAttribute("d") || "", sh.id);
  return { draftD, finalD, sh };
}

for (const r of [6, 30]) {
  const { draftD, finalD, sh } = await writeGlyph(150 + r * 4, 200, r);
  check(`半径${r}pt の手書き: 下書きの線が描かれている`, draftD.length > 20, draftD.slice(0, 40));
  check(`半径${r}pt の手書き: 確定後の線は下書きと同じ形`, draftD === finalD, `draft=${draftD.length}文字 final=${finalD.length}文字 pts=${sh.pts.length}`);
}

check("JSエラーなし", errors.length === 0, errors.join("\n"));
await env.close?.();
const s = summary();
process.exit(s.fail ? 1 : 0);
