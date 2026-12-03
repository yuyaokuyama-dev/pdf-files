// 幾何ユーティリティ(DOM非依存・node でテスト可能)
// 座標系: ページ表示座標(pt, 左上原点, y下向き)

export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const f = (n) => Math.round(n * 100) / 100;

/** 多角形の符号付き面積(y下向き座標で >0 なら画面上 時計回り) */
export function signedArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

export function bbox(pts) {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function rectPoints(p0, p1) {
  return [
    [p0[0], p0[1]],
    [p1[0], p0[1]],
    [p1[0], p1[1]],
    [p0[0], p1[1]],
  ];
}

/** 四角の辺 i(rectPoints の i→i+1)が、画面で上(t)・右(r)・下(b)・左(l)のどれか */
export function rectEdgeSides(p0, p1) {
  const top = p0[1] <= p1[1];
  const right = p1[0] >= p0[0];
  return [top ? "t" : "b", right ? "r" : "l", top ? "b" : "t", right ? "l" : "r"];
}

/** 非表示の辺を辺の番号ごとの真偽で返す。ひとつも隠していなければ null */
export function rectHiddenEdges(shape) {
  if (!shape.hide?.length) return null;
  const f = rectEdgeSides(shape.pts[0], shape.pts[1]).map((s) => shape.hide.includes(s));
  return f.some(Boolean) ? f : null;
}

/** 見える辺を、つながるものごとの折れ線にまとめる(4辺とも見えるなら閉じた1本) */
export function rectRuns(pts, hidden) {
  if (!hidden) return [{ pts, closed: true }];
  const start = hidden.indexOf(true);
  const runs = [];
  let cur = null;
  for (let k = 1; k <= 4; k++) {
    const i = (start + k) % 4;
    if (hidden[i]) {
      cur = null;
      continue;
    }
    if (!cur) runs.push((cur = { pts: [pts[i]], closed: false }));
    cur.pts.push(pts[(i + 1) % 4]);
  }
  return runs;
}

/** 直線(開いたパス) */
export function linePath(pts) {
  return pts.map((p, i) => `${i ? "L" : "M"}${f(p[0])} ${f(p[1])}`).join(" ");
}

export function polygonPath(pts) {
  return linePath(pts) + " Z";
}

export function ellipsePath(p0, p1) {
  const x = Math.min(p0[0], p1[0]);
  const y = Math.min(p0[1], p1[1]);
  const w = Math.abs(p1[0] - p0[0]);
  const h = Math.abs(p1[1] - p0[1]);
  const rx = w / 2;
  const ry = h / 2;
  const cx = x + rx;
  const cy = y + ry;
  if (rx < 0.01 || ry < 0.01) return `M${f(x)} ${f(y)}`;
  return `M${f(cx - rx)} ${f(cy)} A${f(rx)} ${f(ry)} 0 1 0 ${f(cx + rx)} ${f(cy)} A${f(rx)} ${f(ry)} 0 1 0 ${f(cx - rx)} ${f(cy)} Z`;
}

/* ---------- 円弧(正円の一部) ----------
 * c: 中心、a: 始点(中心からの距離が半径、向きが始まりの角度)、
 * sweep: 開き角(度)。画面上で時計回りに測る(90=1/4円, 180=半円, 270=3/4円)。
 * 半径は1つだけなので、どう操作しても楕円にはならない。 */
export const ARC_MIN = 1;
export const ARC_MAX = 359;
export const clampSweep = (s) => Math.min(ARC_MAX, Math.max(ARC_MIN, Number.isFinite(+s) ? +s : 180));
const rad = (d) => (d * Math.PI) / 180;
const onCircle = (c, r, t) => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];

export function arcGeometry(c, a, sweep = 180) {
  const r = dist(c, a);
  const s = clampSweep(sweep);
  const t0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  const t1 = t0 + rad(s);
  return { c, r, sweep: s, t0, t1, a: [a[0], a[1]], b: onCircle(c, r, t1), mid: onCircle(c, r, t0 + rad(s) / 2) };
}

/** 円弧のパス。r1/r2: 半径の直線①(中心→始点)・直線②(中心→終点)も描く */
export function arcPath(c, a, sweep = 180, { r1 = false, r2 = false } = {}) {
  const g = arcGeometry(c, a, sweep);
  if (g.r < 0.01) return `M${f(c[0])} ${f(c[1])}`;
  const large = g.sweep > 180 ? 1 : 0;
  let d = r1 ? `M${f(c[0])} ${f(c[1])} L${f(g.a[0])} ${f(g.a[1])}` : `M${f(g.a[0])} ${f(g.a[1])}`;
  d += ` A${f(g.r)} ${f(g.r)} 0 ${large} 1 ${f(g.b[0])} ${f(g.b[1])}`;
  if (r2) d += ` L${f(c[0])} ${f(c[1])}`;
  if (r1 && r2) d += " Z";
  return d;
}

/** 円弧の外接枠(端点 + 弧が通る上下左右の頂点 + 直線を出していれば中心) */
export function arcBounds(c, a, sweep = 180, { r1 = false, r2 = false } = {}) {
  const g = arcGeometry(c, a, sweep);
  const pts = [g.a, g.b];
  for (let k = Math.ceil(g.t0 / (Math.PI / 2)); k * (Math.PI / 2) <= g.t1; k++) pts.push(onCircle(c, g.r, k * (Math.PI / 2)));
  if (r1 || r2) pts.push(c);
  return bbox(pts);
}

/** 点 q の向き(中心から見た角度)。始点からの時計回りの角度(0〜360度) */
export function arcAngleOf(c, a, q) {
  const t0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  const t = Math.atan2(q[1] - c[1], q[0] - c[0]);
  return ((((t - t0) * 180) / Math.PI) % 360 + 360) % 360;
}

/** 中心のまわりに点を回す(度, 時計回り) */
export function rotateAbout(p, c, deg) {
  const t = rad(deg);
  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  return [c[0] + dx * Math.cos(t) - dy * Math.sin(t), c[1] + dx * Math.sin(t) + dy * Math.cos(t)];
}

/**
 * 雲マーク(リビジョンクラウド)。頂点列(閉多角形)の各辺を、ピッチ(円弧1つ分の弦長の目安)で
 * 分割し、外側に膨らむ円弧でつなぐ。
 */
export function cloudPath(pts, pitch = 16) {
  if (pts.length < 3) return linePath(pts);
  pitch = Math.max(1, pitch);
  const sweep = signedArea(pts) > 0 ? 1 : 0; // 外側へ膨らむ向き
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const L = dist(a, b);
    if (L < 0.01) continue;
    const n = Math.min(1000, Math.max(1, Math.round(L / pitch)));
    const chord = L / n;
    const r = chord * 0.62;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const x = a[0] + (b[0] - a[0]) * t;
      const y = a[1] + (b[1] - a[1]) * t;
      d += ` A${f(r)} ${f(r)} 0 0 ${sweep} ${f(x)} ${f(y)}`;
    }
  }
  return d + " Z";
}

/** 矢じり(塗りつぶし三角形)の3点。先端は tip、dir は軸方向(from→tip) */
export function arrowHead(from, tip, size) {
  const ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const s = size;
  const w = Math.PI / 10; // 矢じりの開き(片側18°)。鋭角ぎみ
  return [
    [tip[0], tip[1]],
    [tip[0] - s * Math.cos(ang - w), tip[1] - s * Math.sin(ang - w)],
    [tip[0] - s * Math.cos(ang + w), tip[1] - s * Math.sin(ang + w)],
  ];
}

/** 矢じりの大きさ(pt)。個別指定(headSize)が無い従来の図形は、線の太さに比例した大きさのまま */
/** 寸法の補助線・引出線の太さ。主線より太くならないようにし、細い線(0.1など)にも合わせる */
export const thinWidth = (width) => Math.min(width, Math.max(0.6, width * 0.6));
export const arrowSizeOf = (shape, width) => shape.headSize ?? Math.max(10, (width ?? shape.style?.width ?? 1) * 4.5);

/** 矢印の線分(軸)は矢じりの根元までにして、先が太く見えないようにする */
export function arrowShaft(p0, p1, size) {
  const L = dist(p0, p1);
  if (L < 0.01) return [p0, p1];
  const k = Math.max(0, L - size * 0.8) / L;
  return [p0, [p0[0] + (p1[0] - p0[0]) * k, p0[1] + (p1[1] - p0[1]) * k]];
}

/**
 * 寸法の向きと長さ。angle(度, 画面で時計回り)が null なら2点を結ぶ向き(自由角度)。
 * 数値なら その向き(0=水平, 90=垂直)へ投影した長さを測る。u は p0→p1 側を向く単位ベクトル
 */
export function dimFrame(p0, p1, angle = null) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  if (angle == null) {
    const L = Math.hypot(dx, dy);
    return { L, ux: L ? dx / L : 1, uy: L ? dy / L : 0 };
  }
  const a = ((angle % 360) + 360) % 360;
  const t = (a * Math.PI) / 180;
  const cx = a % 180 === 0 ? (a === 0 ? 1 : -1) : a % 90 === 0 ? 0 : Math.cos(t);
  const cy = a % 180 === 0 ? 0 : a % 90 === 0 ? (a === 90 ? 1 : -1) : Math.sin(t);
  const proj = dx * cx + dy * cy;
  const s = proj < 0 ? -1 : 1;
  return { L: Math.abs(proj), ux: cx * s, uy: cy * s };
}

/** 寸法図形の測った長さ(pt)。水平・垂直の寸法はその向きの長さ */
export const dimLength = (sh) => dimFrame(sh.pts[0], sh.pts[1], sh.dimAngle ?? null).L;

/** 2点のドラッグの向きに近いほうの軸(0=水平, 90=垂直) */
export const nearestAxis = (p0, p1) => (Math.abs(p1[0] - p0[0]) >= Math.abs(p1[1] - p0[1]) ? 0 : 90);

/** 角度を [0,180) にそろえる(寸法の向きは表裏を区別しない) */
export const normDimAngle = (a) => {
  const v = ((Math.round(a * 1e6) / 1e6) % 180 + 180) % 180;
  return v;
};

/**
 * 寸法線の幾何。p0,p1: 測点、off: 法線方向へのオフセット(pt)。
 * opts.endStyle: "dot"(黒丸) | "arrow"(矢印)  opts.endSize: 端部のサイズ(pt)  opts.textOff: 寸法値を動かしたときの移動量
 * 文字は常に寸法線の「上側」(文字の向きから見て寸法線が文字の下に来る側)に置く。縦寸法は下から上へ読む向き。
 * 返り値: 補助線2本・寸法線・端部・文字位置と角度・引き出し線
 */
export function dimensionGeometry(p0, p1, off, size = 12, opts = {}) {
  const { endStyle = "arrow", endSize = 6, textOff = null, oneEnd = false, ul = false, textW = 0, angle = null } = opts;
  const { L, ux, uy } = dimFrame(p0, p1, angle);
  const nx = -uy;
  const ny = ux;
  let a0, a1, e0, e1, s0, s1;
  if (angle == null) {
    // 自由角度(平行寸法): 2点を結ぶ線に平行
    const sgn = off >= 0 ? 1 : -1;
    a0 = [p0[0] + nx * off, p0[1] + ny * off];
    a1 = [p1[0] + nx * off, p1[1] + ny * off];
    const ext = endStyle === "dot" ? 0 : 4 * sgn; // 補助線は寸法線より少し突き出す(黒丸のときは突き出さない)
    e0 = [a0[0] + nx * ext, a0[1] + ny * ext];
    e1 = [a1[0] + nx * ext, a1[1] + ny * ext];
    const gap = 2 * sgn; // 測点から少し離して始める
    s0 = [p0[0] + nx * gap, p0[1] + ny * gap];
    s1 = [p1[0] + nx * gap, p1[1] + ny * gap];
  } else {
    // 水平・垂直(回転寸法): 寸法線は angle の向き。位置は2点の中間から off だけ法線方向。補助線の長さは点ごとに違う
    const c0 = p0[0] * nx + p0[1] * ny;
    const c1 = p1[0] * nx + p1[1] * ny;
    const at = (c0 + c1) / 2 + off;
    const side = (p, d) => {
      const sg = d >= 0 ? 1 : -1;
      const a = [p[0] + nx * d, p[1] + ny * d];
      const ext = endStyle === "dot" ? 0 : 4 * sg;
      const e = [a[0] + nx * ext, a[1] + ny * ext];
      const s = Math.abs(d) > 2 ? [p[0] + nx * 2 * sg, p[1] + ny * 2 * sg] : a;
      return [a, e, s];
    };
    [a0, e0, s0] = side(p0, at - c0);
    [a1, e1, s1] = side(p1, at - c1);
  }
  // 文字の角度は [-90, 90) に正規化(縦は -90° = 下から上へ読む)
  let ang = (Math.atan2(uy, ux) * 180) / Math.PI;
  if (ang >= 90) ang -= 180;
  if (ang < -90) ang += 180;
  const r = (ang * Math.PI) / 180;
  const up = [Math.sin(r), -Math.cos(r)]; // 文字の「上」方向(常に寸法線の文字側)
  const m = mid(a0, a1);
  const moved = textOff && (textOff[0] || textOff[1]);
  const base = moved ? [m[0] + textOff[0], m[1] + textOff[1]] : m;
  const textPos0 = [base[0] + up[0] * size * 0.6, base[1] + up[1] * size * 0.6];
  let leader = null;
  if (moved) {
    // 引き出し線: 寸法線の中央 → 移動した寸法値の下端
    leader = [m, base];
  }
  // 引出線の先にアンダーラインを引き、その上に(水平に)寸法値をのせる。引出線ツールと同じ形
  let underline = null;
  let textPos = textPos0;
  let textAngle = ang;
  if (moved && ul) {
    const W = Math.max(textW, size) + 2 * size * 0.35;
    if (Math.abs(ang) > 45) {
      // 縦の寸法: 文字も縦(下から上)のまま、縦のアンダーラインの左にのせる
      const dir = base[1] >= leader[0][1] ? 1 : -1;
      underline = [base, [base[0], base[1] + dir * W]];
      textPos = [base[0] - size * 0.6, base[1] + (dir * W) / 2];
      textAngle = -90;
    } else {
      const dir = base[0] >= leader[0][0] ? 1 : -1;
      underline = [base, [base[0] + dir * W, base[1]]];
      textPos = [base[0] + (dir * W) / 2, base[1] - size * 0.6];
      textAngle = 0;
    }
  }
  const es = Math.max(0.5, endSize);
  const ends = [];
  if (endStyle === "dot") {
    const rad = es / 2; // 寸法が狭くても、設定どおりの大きさで表示する
    for (const c of [a0, a1]) ends.push({ type: "dot", c, r: rad });
  } else {
    const hs = Math.min(es * 2, L / 3);
    ends.push({ type: "arrow", poly: arrowHead(a1, a0, hs) }, { type: "arrow", poly: arrowHead(a0, a1, hs) });
  }
  if (oneEnd) ends.splice(0, 1); // 半径寸法: 円周側(p1)の端部だけ
  return {
    ext0: [s0, e0],
    ext1: [s1, e1],
    line: [a0, a1],
    ends,
    head0: ends[0]?.poly,
    head1: ends[1]?.poly,
    textPos,
    textAngle,
    underline,
    textBase: base,
    textUp: up,
    leader,
    length: L,
  };
}

/** 図形の寸法線オプション(未設定の既存データは従来どおり矢印) */
export const dimOpts = (sh, textW) => ({ angle: sh.dimAngle ?? null, endStyle: sh.endStyle ?? "arrow", endSize: sh.endSize ?? (sh.size || 12) / 2, textOff: sh.textOff ?? null, oneEnd: !!sh.one, ul: !!sh.ul, textW: textW ?? String(sh.text ?? "").length * (sh.size || 12) * 0.6 });

/* ---------- 縮尺・計測 ---------- */

/** 基準2点 p0,p1 の実寸 real(単位 unit) から縮尺を作る。ptsPerUnit = ページ上のpt / 実寸1単位 */
export function makeScale(p0, p1, real, unit = "mm") {
  const d = dist(p0, p1);
  if (!(real > 0) || d < 0.01) return null;
  return { ptsPerUnit: d / real, unit };
}

/** 用紙サイズ(mm・長辺×短辺)。縮尺を「用紙 + 1/n」で決めるときに使う */
export const PAPERS = [
  { id: "A0", label: "A0", long: 1189, short: 841 },
  { id: "A1", label: "A1", long: 841, short: 594 },
  { id: "A2", label: "A2", long: 594, short: 420 },
  { id: "A3", label: "A3", long: 420, short: 297 },
  { id: "A4", label: "A4", long: 297, short: 210 },
  { id: "A5", label: "A5", long: 210, short: 148 },
  { id: "B3", label: "B3", long: 515, short: 364 },
  { id: "B4", label: "B4", long: 364, short: 257 },
];
const PT_PER_MM = 72 / 25.4;

/** ページの大きさに最も近い用紙(長辺・短辺が各5%以内)。なければ null */
export function guessPaper(pageW, pageH) {
  const long = Math.max(pageW, pageH) / PT_PER_MM;
  const short = Math.min(pageW, pageH) / PT_PER_MM;
  return PAPERS.find((p) => Math.abs(p.long - long) / p.long < 0.05 && Math.abs(p.short - short) / p.short < 0.05) || null;
}

/**
 * 「このページは paper 用紙で、縮尺は 1/denom」から縮尺を作る。
 * paper が null ならページの大きさそのものを用紙とみなす。実寸の単位は mm。
 * 用紙の長辺がページの長辺にあたる(A4のPDFにA3図面を縮小して入れた場合も合う)。
 */
export function scaleFromPaper(pageW, pageH, paper, denom) {
  if (!(denom > 0)) return null;
  const longPt = Math.max(pageW, pageH);
  const paperLongMm = paper ? paper.long : longPt / PT_PER_MM;
  return { ptsPerUnit: longPt / paperLongMm / denom, unit: "mm", paper: paper ? paper.id : null, denom };
}

export function measure(p0, p1, scale) {
  if (!scale) return null;
  return dist(p0, p1) / scale.ptsPerUnit;
}

export function formatLength(v, unit = "mm") {
  if (v == null || Number.isNaN(v)) return "";
  const digits = unit === "m" ? 3 : unit === "cm" ? 2 : v >= 100 ? 0 : 1;
  const s = v.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
  return `${s} ${unit}`;
}

/* ---------- 当たり判定 ---------- */

export function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function pointInPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ---------- ペンの平滑化 ---------- */

/**
 * 入力点の指数移動平均 + 近接点の間引き。リアルタイム描画向け。
 * 間引きは「平滑化する前の」動きの大きさで決める。平滑化後の動き(元の動きの 1-smoothing 倍)で決めると、
 * 小さく書いたときに点がまばらになり、しかも点が指の手前で止まるので、小さな字ほど角が丸まり縮んで崩れる
 */
export function createPenFilter({ smoothing = 0.55, minDist = 0.6 } = {}) {
  let last = null;
  return {
    add(p) {
      if (!last) {
        last = [p[0], p[1]];
        return [last[0], last[1]];
      }
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < minDist) return null;
      const x = last[0] + (p[0] - last[0]) * (1 - smoothing);
      const y = last[1] + (p[1] - last[1]) * (1 - smoothing);
      last = [x, y];
      return [x, y];
    },
    reset() {
      last = null;
    },
  };
}

/** 点列 → 滑らかな二次ベジェのパス(中点法) */
export function smoothPath(pts) {
  if (!pts.length) return "";
  if (pts.length === 1) {
    const [x, y] = pts[0];
    return `M${f(x)} ${f(y)} L${f(x + 0.01)} ${f(y)}`;
  }
  if (pts.length === 2) return linePath(pts);
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const m = mid(pts[i], pts[i + 1]);
    d += ` Q${f(pts[i][0])} ${f(pts[i][1])} ${f(m[0])} ${f(m[1])}`;
  }
  const last = pts[pts.length - 1];
  d += ` L${f(last[0])} ${f(last[1])}`;
  return d;
}

/**
 * smoothPath を、点が末尾に足されていく間(ペンで書いている最中)に少しずつ作る。
 * 返す関数に同じ配列(点を足したもの)を渡すと smoothPath(pts) と同じ文字列を返すが、作るのは増えた分だけ
 */
export function smoothPathBuilder() {
  let first = null;
  let body = "";
  let n = 0; // 次に作る Q の番号(pts[n] を制御点に、pts[n] と pts[n+1] の中点まで)
  return (pts) => {
    if (pts.length < 3) {
      first = null;
      return smoothPath(pts);
    }
    if (pts[0] !== first || n > pts.length - 1) {
      first = pts[0];
      body = `M${f(pts[0][0])} ${f(pts[0][1])}`;
      n = 1;
    }
    for (; n < pts.length - 1; n++) {
      const m = mid(pts[n], pts[n + 1]);
      body += ` Q${f(pts[n][0])} ${f(pts[n][1])} ${f(m[0])} ${f(m[1])}`;
    }
    const last = pts[pts.length - 1];
    return `${body} L${f(last[0])} ${f(last[1])}`;
  };
}

/** 手書き署名など: 点が少ない・短い線でも見えるよう、点列を簡略化(Douglas-Peucker) */
export function simplify(pts, eps = 0.4) {
  if (pts.length < 3) return pts.slice();
  const keep = new Array(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let max = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(pts[i], pts[s], pts[e]);
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (max > eps && idx > -1) {
      keep[idx] = true;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** 線種。dash: false/"" = 実線, true/"dash" = 破線, "dashdot" = 一点鎖線, "dashdot2" = 二点鎖線 */
export const DASH_TYPES = [
  { id: "", label: "実線" },
  { id: "dash", label: "破線" },
  { id: "dashdot", label: "一点鎖線" },
  { id: "dashdot2", label: "二点鎖線" },
];
export const normDash = (d) => (d === true ? "dash" : d || "");
/** 線の太さに応じた点線パターン(pt)。実線は null */
export function dashArray(dash, width = 1) {
  const w = Math.max(width, 1); // 細い線でもパターンが潰れないように
  switch (normDash(dash)) {
    case "dash": return [3 * w, 2 * w];
    case "dashdot": return [6 * w, 1.5 * w, 1 * w, 1.5 * w];
    case "dashdot2": return [6 * w, 1.5 * w, 1 * w, 1.5 * w, 1 * w, 1.5 * w];
    default: return null;
  }
}

/** 線分ab と線分cd の最短距離(交差していれば0) */
export function segmentDistance(a, b, c, d) {
  const cr = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cr(c, d, a), d2 = cr(c, d, b), d3 = cr(a, b, c), d4 = cr(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(distToSegment(a, c, d), distToSegment(b, c, d), distToSegment(c, a, b), distToSegment(d, a, b));
}

/**
 * 部分消しゴム: 折れ線 pts のうち、消しゴムの軌跡(線分ab を半径Rでなぞった範囲)に入る部分を取り除く。
 * 触れていなければ null、触れていれば残った断片(点列)の配列を返す(全部消えたら空配列)。
 * 境界は二分探索で求めるので、消しゴムの円の形どおりに切れる。
 */
export function eraseStroke(pts, a, b, R) {
  const inside = (p) => distToSegment(p, a, b) <= R;
  if (pts.length === 1) return inside(pts[0]) ? [] : null;
  const step = Math.max(R / 4, 0.25);
  const out = [];
  let cur = [];
  let touched = false;
  const flush = () => {
    if (cur.length >= 2) out.push(cur);
    cur = [];
  };
  // 外→内 / 内→外 の境界点を求める
  const edge = (p, q, pIn) => {
    let lo = 0, hi = 1;
    for (let k = 0; k < 12; k++) {
      const m = (lo + hi) / 2;
      const x = [p[0] + (q[0] - p[0]) * m, p[1] + (q[1] - p[1]) * m];
      if (inside(x) === pIn) lo = m; else hi = m;
    }
    const m = pIn ? hi : lo;
    return [p[0] + (q[0] - p[0]) * m, p[1] + (q[1] - p[1]) * m];
  };
  let prevIn = inside(pts[0]);
  if (prevIn) touched = true;
  else cur.push(pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i];
    if (segmentDistance(p, q, a, b) > R) {
      // この区間は消しゴムに触れない(両端とも外側)
      cur.push(q);
      prevIn = false;
      continue;
    }
    const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step));
    let s0 = p;
    for (let k = 1; k <= n; k++) {
      const s1 = k === n ? q : [p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n];
      const in1 = inside(s1);
      if (in1) touched = true;
      if (!prevIn && in1) {
        cur.push(edge(s0, s1, false));
        flush();
      } else if (prevIn && !in1) {
        cur.push(edge(s0, s1, true), s1);
      } else if (!in1 && k === n) {
        cur.push(s1);
      }
      prevIn = in1;
      s0 = s1;
    }
  }
  flush();
  return touched ? out : null;
}

/* ---------- 作図コマンド用 ---------- */

/** 3点を通る円の中心と半径。一直線上なら null */
export function circleThrough(a, b, c) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { c: [ux, uy], r: Math.hypot(a[0] - ux, a[1] - uy) };
}

/**
 * 円弧を「始点 a → 終点 b → 途中の点 m」の3点から作る。
 * 画面上で時計回りに測る開き角(sweep)の円弧として { pts: [中心, 始点], sweep } を返す。一直線上なら null
 */
export function arcThrough(a, b, m) {
  const k = circleThrough(a, b, m);
  if (!k) return null;
  const tau = Math.PI * 2;
  const ang = (p) => Math.atan2(p[1] - k.c[1], p[0] - k.c[0]);
  const cw = (from, to) => (((to - from) % tau) + tau) % tau; // from から時計回りに to までの角
  const ab = cw(ang(a), ang(b));
  const am = cw(ang(a), ang(m));
  const toDegC = (r) => clampSweep((r * 180) / Math.PI);
  if (am < ab) return { pts: [k.c, a], sweep: toDegC(ab) }; // a から時計回りに m を通って b へ
  return { pts: [k.c, b], sweep: toDegC(cw(ang(b), ang(a))) }; // 向きが逆なら b から a へ
}

/** 正n角形の頂点(中心 c、頂点の1つ v が決める向きと大きさ) */
export function regularPolygonPts(c, v, n) {
  const N = Math.max(3, Math.min(64, Math.round(n) || 3));
  const r = dist(c, v);
  const t0 = Math.atan2(v[1] - c[1], v[0] - c[0]);
  return Array.from({ length: N }, (_, i) => {
    const t = t0 + (i * Math.PI * 2) / N;
    return [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  });
}

/** 楕円(外接の対角2点)を頂点列にする(雲マークへの変換用) */
export function ellipsePolygonPts(p0, p1, n = 24) {
  const cx = (p0[0] + p1[0]) / 2;
  const cy = (p0[1] + p1[1]) / 2;
  const rx = Math.abs(p1[0] - p0[0]) / 2;
  const ry = Math.abs(p1[1] - p0[1]) / 2;
  return Array.from({ length: n }, (_, i) => {
    const t = (i * Math.PI * 2) / n;
    return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
  });
}
