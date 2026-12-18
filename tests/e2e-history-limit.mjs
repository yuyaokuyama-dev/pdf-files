// E2E: 履歴は保存済みを30件まで(古いものから消す)。未保存・開いているファイルは消さない
import { launch, register, openPdf, check, summary } from "./e2e-lib.mjs";

const env = await launch();
const { page, errors } = env;
await page.goto(env.base);
await register(page, "histlimit01");
await page.waitForFunction(() => window.__apdf.historyReady === true); // 起動時の片づけが終わってから試す
const res = await page.evaluate(async () => {
  const S = window.__apdf;
  const put = async (id, t, unsaved) => {
    await S.store.put("projects", { id: "src:src-" + id, bytes: new Uint8Array([1]) });
    await S.store.put("projects", { id, sources: [{ id: "src-" + id, name: id }], meta: { projectId: id, name: id } });
    await S.store.put("recents", { id, name: id + ".pdf", updatedAt: t, pages: 1, unsaved });
  };
  for (let i = 0; i < 34; i++) await put("s" + i, 1000 + i, false); // 保存済み34件(s0 が一番古い)
  for (let i = 0; i < 40; i++) await put("u" + i, 10 + i, true);    // 未保存40件(保存済みより古い)
  await S.trackOpen("s1"); // 開いているファイル(古いが消さない)
  await S.pruneHistory();
  const ids = (await S.store.getAll("recents")).map((r) => r.id);
  const projects = (await S.store.getAll("projects")).map((p) => p.id);
  return { ids, projects };
});
const has = (id) => res.ids.includes(id);
check("保存済みの古いものから消える", !has("s0") && !has("s2") && !has("s3"), res.ids.filter((x) => x.startsWith("s")).join(","));
check("保存済みの新しい30件は残る(開いているものも30件に数える)", Array.from({ length: 30 }, (_, i) => "s" + (i + 4)).every(has) && res.ids.filter((x) => x.startsWith("s")).length === 31);
check("開いているファイルは古くても残る", has("s1"));
check("未保存は全部残る(上限に数えない)", Array.from({ length: 40 }, (_, i) => "u" + i).every(has));
check("消した履歴の端末内データ(PDF本体・注釈)も消える", !res.projects.includes("s0") && !res.projects.includes("src:src-s0"));

// ファイルを開いて履歴に加わると、上限を超えた古いものが消える
await openPdf(page, "tests/fixtures/sample.pdf");
await page.waitForFunction(async () => !(await window.__apdf.store.get("recents", "s4")) && (await window.__apdf.store.getAll("recents")).length === 71, null, { timeout: 20000 }).catch(() => {});
const after = await page.evaluate(async () => (await window.__apdf.store.getAll("recents")).map((r) => r.id));
check("新しく開くと、保存済みの一番古いものが消える", !after.includes("s4") && after.includes("s5") && after.includes("s1") && after.length === 71, String(after.length) + " missing:" + ["s1", ...Array.from({ length: 29 }, (_, i) => "s" + (i + 5))].filter((x) => !after.includes(x)).join(",") + " new:" + after.filter((x) => !/^[su]\d+$/.test(x)).join(","));

// 履歴の画面に上限の説明が出る
await page.evaluate(() => document.querySelector("#emptyHistory").click());
await page.waitForSelector("#hLocal");
const note = await page.locator("#hLocal .note").last().textContent();
check("履歴の画面に上限の説明が出る", /新しい30件/.test(note) && /未保存/.test(note), note);
check("コンソールエラーなし", errors.length === 0, errors.join("\n"));
await env.close();
const r = summary();
console.log(`history-limit: ${r.pass} pass / ${r.fail} fail`);
process.exit(r.fail ? 1 : 0);
