// 印刷: 編集内容(手書き・図形・文字・寸法・署名・印影・写真)を焼き込んだページを印刷する。
// ・パソコン(Windows の Chrome / Edge / Firefox など): 各ページを画像にして印刷用の領域に並べ、window.print() で印刷する。
//   用紙の大きさ・向きはページごとに合わせる(@page の名前付きページ)。A4の図面はA4用紙に実寸で出る。
// ・iPhone / iPad: 編集内容を焼き込んだPDFを作り、共有メニュー(「プリント」)で印刷する。
//   iOS の Safari は @page の用紙指定を守らず、画像の並べ方によってはページが分かれるため、PDFのまま渡す方が確実。
// ページ範囲の読み取りと印刷用CSSの組み立ては DOM に依存しないので node でテストする(tests/print.test.mjs)。

/** 全角の数字・記号を半角にそろえる(日本語入力のまま「1-3、5」と打っても通るように) */
const normalizeRangeText = (s) => String(s ?? "")
  .replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  .replace(/[-\u2010-\u2015\u2212\u30FC\u301C\uFF0D~\uFF5E]/g, "-")
  .replace(/[\u3001\u3002\uFF0C,.\s]+/g, ",");

/**
 * 「1-3, 5, 8-」のようなページ範囲を、0始まりのページ番号の配列にする(重複は除き、指定した順のまま)。
 * 「8-」は8ページ目から最後まで、「-3」は最初から3ページ目まで。
 * 読めないときは { error: "…" }、読めたら { pages: [...] }
 */
export function parsePageRange(text, total) {
  const s = normalizeRangeText(text);
  const parts = s.split(",").filter(Boolean);
  if (!parts.length) return { error: "印刷するページを入力してください(例: 1-3, 5)" };
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    const m = part.match(/^(\d*)(-?)(\d*)$/);
    if (!m || (!m[1] && !m[3])) return { error: `「${part}」はページ番号として読めません(例: 1-3, 5)` };
    const a = m[1] ? +m[1] : 1;
    const b = m[2] ? (m[3] ? +m[3] : total) : a;
    if (a < 1 || b < 1 || a > total || b > total) return { error: `ページは 1〜${total} の範囲で指定してください(「${part}」)` };
    const step = a <= b ? 1 : -1;
    for (let i = a; step > 0 ? i <= b : i >= b; i += step) {
      if (seen.has(i)) continue;
      seen.add(i);
      out.push(i - 1);
    }
  }
  return { pages: out };
}

/** ページの大きさ(pt)ごとに名前を付ける。同じ大きさのページは同じ用紙設定を使う */
export function sheetSizes(pages) {
  const names = new Map();
  const list = [];
  const keys = pages.map((p) => {
    const w = Math.round(p.w * 100) / 100;
    const h = Math.round(p.h * 100) / 100;
    const k = `${w}x${h}`;
    if (!names.has(k)) {
      names.set(k, `pfsheet${names.size}`);
      list.push({ name: names.get(k), w, h });
    }
    return names.get(k);
  });
  return { list, keys };
}

/**
 * 印刷用のCSS。画面では印刷用の領域を隠し、印刷のときはアプリ画面を隠して印刷用の領域だけを出す。
 * 用紙はページの大きさ・向きに合わせ、余白なし(@page margin 0)。ページごとに大きさが違うときは名前付きページで切り替える。
 */
export function buildPrintCss(pages) {
  const { list } = sheetSizes(pages);
  const first = list[0] || { w: 595.28, h: 841.89 };
  const pageRules = list.map((s) => `@page ${s.name} { size: ${s.w}pt ${s.h}pt; margin: 0; }`).join("\n");
  // 高さをほんの少し(0.5pt)だけ小さくして、端数で白紙のページが1枚増えるのを防ぐ(画像は上を基準に置くので縮尺は変わらない)
  const sheetRules = list.map((s) => `#printRoot .pf-sheet.${s.name} { page: ${s.name}; width: ${s.w}pt; height: ${Math.max(1, s.h - 0.5)}pt; }`).join("\n");
  return `@page { size: ${first.w}pt ${first.h}pt; margin: 0; }
${pageRules}
@media screen { #printRoot { display: none !important; } }
@media print {
  html, body { height: auto !important; min-height: 0 !important; overflow: visible !important; background: #fff !important; }
  body > *:not(#printRoot) { display: none !important; }
  #printRoot { display: block !important; margin: 0; padding: 0; }
  #printRoot .pf-sheet { position: relative; overflow: hidden; margin: 0; padding: 0; break-after: page; page-break-after: always; break-inside: avoid; }
  #printRoot .pf-sheet:last-child { break-after: auto; page-break-after: auto; }
  #printRoot .pf-sheet img { display: block; width: 100%; height: auto; }
${sheetRules}
}`;
}

/** iPhone / iPad(iPadOS の Safari はパソコン版を名乗るので、タッチ対応の Mac として見分ける) */
export function isIOSLike(nav = globalThis.navigator) {
  if (!nav) return false;
  const ua = nav.userAgent || "";
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (nav.maxTouchPoints || 0) > 1);
}

/* ---------------- ここから下はブラウザ用(DOM を使う) ---------------- */

let urls = [];

/** 前回の印刷用の領域を片付ける */
export function cleanupPrint() {
  document.getElementById("printRoot")?.remove();
  document.getElementById("printStyle")?.remove();
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
}

/**
 * 印刷用の領域を作る。items: [{ w, h, render: () => Promise<Uint8Array(JPEG)> }]
 * すべての画像を読み込み終えてから返す(読み込み前に印刷すると白紙になるため)。
 */
export async function buildPrintRoot(items, { onProgress } = {}) {
  cleanupPrint();
  const style = document.createElement("style");
  style.id = "printStyle";
  style.textContent = buildPrintCss(items);
  document.head.appendChild(style);
  const root = document.createElement("div");
  root.id = "printRoot";
  root.setAttribute("aria-hidden", "true");
  const { keys } = sheetSizes(items);
  document.body.appendChild(root);
  try {
    for (let i = 0; i < items.length; i++) {
      onProgress?.(i / items.length, `ページ ${i + 1}/${items.length} を準備中`);
      const bytes = await items[i].render();
      const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
      urls.push(url);
      const sheet = document.createElement("div");
      sheet.className = `pf-sheet ${keys[i]}`;
      const img = new Image();
      img.alt = "";
      img.src = url;
      sheet.appendChild(img);
      root.appendChild(sheet);
      await (img.decode ? img.decode().catch(() => {}) : new Promise((r) => { img.onload = img.onerror = r; }));
    }
  } catch (e) {
    cleanupPrint();
    throw e;
  }
  onProgress?.(1, "印刷の準備ができました");
  return root;
}

/** 印刷画面を出す。閉じたら(afterprint)片付ける */
export function startPrint() {
  const done = () => {
    window.removeEventListener("afterprint", done);
    // 印刷画面を閉じた直後に消すと、ブラウザによっては印刷データを作り終える前に消えてしまうので少し待つ
    setTimeout(cleanupPrint, 1000);
  };
  window.addEventListener("afterprint", done);
  window.print();
}
