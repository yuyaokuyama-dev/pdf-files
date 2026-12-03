// ペンの低遅延化(iPad + Apple Pencil 向け)。ブラウザのままでネイティブアプリの書き心地に近づける工夫を、
// 設定で1つずつ入れたり切ったりできるようにしてある(どれが効いたか比べられるように)。
//
// - predict  : Pencil の先読み点(getPredictedEvents)で、線の先端を少し先まで描く。指を離したら実際の点だけで確定する
// - canvas   : 書いている途中の線を、SVG ではなく canvas に「増えた分だけ」描き足す(低遅延モード desynchronized を要求)
// - sync     : 入力イベントが来たその場で描く(次の画面更新 rAF を待たない)
// - raw      : pointerrawupdate(画面更新を待たずに届く入力)で点を受け取る。対応ブラウザだけ
// - hud      : 1画ごとに、入力の頻度・1回あたりの点数・先読み点の数・描画時間を画面に出す(比較用)

import { mid } from "./geometry.js";

export const PEN_LATENCY_DEFAULTS = Object.freeze({ predict: true, canvas: true, sync: true, raw: true, hud: false });

/** 保存された設定(足りない項目は既定値)を返す */
export function normalizePenLatency(o) {
  const r = { ...PEN_LATENCY_DEFAULTS };
  for (const k of Object.keys(r)) if (o && typeof o[k] === "boolean") r[k] = o[k];
  return r;
}

/** この端末のブラウザが、それぞれの仕組みに対応しているか */
export function penLatencySupport(win = globalThis) {
  const PE = win.PointerEvent;
  let desync = false;
  try {
    const c = win.document?.createElement("canvas");
    const ctx = c?.getContext("2d", { desynchronized: true });
    desync = !!ctx?.getContextAttributes?.().desynchronized;
  } catch {}
  return {
    predict: !!PE && "getPredictedEvents" in PE.prototype,
    coalesced: !!PE && "getCoalescedEvents" in PE.prototype,
    raw: "onpointerrawupdate" in win,
    desync,
  };
}

/**
 * 途中の線を canvas に描く係。点列は確定時の SVG(geometry.js の smoothPath)と同じ形
 * (点の中点を通る二次ベジェ、最後は直線)で描くので、指を離して SVG に置き換わっても線の形は変わらない。
 * - base: 確定した区間を描き足すだけの canvas(消さない)
 * - tip : まだ形が決まらない末尾(最後の中点→最後の点)と先読み点。毎回その部分だけ消して描き直す
 */
export class CanvasPenDraft {
  /**
   * @param wrap  ページの要素(position: relative)
   * @param page  { w, h }(pt)
   * @param view  描く範囲 { x, y, x1, y1 }(pt)。拡大時は画面に見える範囲だけにする
   * @param zoom  画面の倍率(1pt が何 CSS px か)
   * @param style { color, width, opacity }
   */
  constructor(wrap, page, view, zoom, style, dpr = 1, maxPixels = 12e6) {
    const w = view.x1 - view.x, h = view.y1 - view.y;
    let k = zoom * dpr; // 1pt あたりの canvas 画素
    if (w * h * k * k > maxPixels) k = Math.sqrt(maxPixels / (w * h));
    this.view = view;
    this.k = k;
    this.lw = style.width ?? 2;
    this.n = 1; // 次に描く二次ベジェの番号(pts[n] を制御点に、pts[n] と pts[n+1] の中点まで)
    this.tipBox = null;
    this.els = [];
    this.ctx = [];
    for (const cls of ["pen-draft-base", "pen-draft-tip"]) {
      const c = document.createElement("canvas");
      c.className = `pen-draft ${cls}`;
      c.width = Math.max(1, Math.round(w * k));
      c.height = Math.max(1, Math.round(h * k));
      const st = c.style;
      st.left = `${(view.x / page.w) * 100}%`;
      st.top = `${(view.y / page.h) * 100}%`;
      st.width = `${(w / page.w) * 100}%`;
      st.height = `${(h / page.h) * 100}%`;
      if (style.opacity != null && style.opacity < 1) st.opacity = String(style.opacity); // 重なりで濃くならないよう、透明度は層ごとにかける
      const ctx = c.getContext("2d", { desynchronized: true });
      ctx.setTransform(k, 0, 0, k, -view.x * k, -view.y * k);
      ctx.strokeStyle = style.color || "#e11d48";
      ctx.lineWidth = this.lw;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      wrap.append(c);
      this.els.push(c);
      this.ctx.push(ctx);
    }
    this.desync = !!this.ctx[0].getContextAttributes?.().desynchronized;
  }

  /** pts: 実際の点(確定に使う点列そのもの)、pred: 先読み点(確定には使わない) */
  draw(pts, pred = []) {
    const [base, tip] = this.ctx;
    if (!pts.length) return;
    if (pts.length >= 3) {
      if (this.n < pts.length - 1) {
        base.beginPath();
        const s = this.n === 1 ? pts[0] : mid(pts[this.n - 1], pts[this.n]);
        base.moveTo(s[0], s[1]);
        for (; this.n < pts.length - 1; this.n++) {
          const m = mid(pts[this.n], pts[this.n + 1]);
          base.quadraticCurveTo(pts[this.n][0], pts[this.n][1], m[0], m[1]);
        }
        base.stroke();
      }
    }
    // 末尾: 最後の中点(点が2つ以下なら始点)から最後の点まで直線、その先に先読み点
    const from = pts.length >= 3 ? mid(pts[pts.length - 2], pts[pts.length - 1]) : pts[0];
    const tail = [from, ...pts.slice(pts.length >= 3 ? -1 : 1), ...pred];
    if (this.tipBox) {
      const b = this.tipBox;
      tip.clearRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of tail) {
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }
    const pad = this.lw + 2 / this.k;
    this.tipBox = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
    tip.beginPath();
    tip.moveTo(tail[0][0], tail[0][1]);
    if (tail.length === 1) tip.lineTo(tail[0][0] + 0.01, tail[0][1]); // 1点だけでも丸い点を出す
    for (let i = 1; i < tail.length; i++) tip.lineTo(tail[i][0], tail[i][1]);
    tip.stroke();
  }

  remove() {
    for (const c of this.els) {
      c.width = c.height = 0; // iOS は canvas の画素を早めに返さないとメモリ上限に当たる
      c.remove();
    }
    this.els = [];
  }
}

/** 1画ぶんの計測(HUD 用) */
export function createPenStats() {
  return { t0: performance.now(), t1: 0, events: 0, pts: 0, pred: 0, predEvents: 0, draws: 0, drawMs: 0, maxDrawMs: 0 };
}

export function summarizePenStats(s) {
  const sec = Math.max(0.001, ((s.t1 || performance.now()) - s.t0) / 1000);
  return {
    rate: Math.round(s.events / sec),
    ptsPerEvent: s.events ? +(s.pts / s.events).toFixed(1) : 0,
    predPerEvent: s.predEvents ? +(s.pred / s.predEvents).toFixed(1) : 0,
    drawMs: s.draws ? +(s.drawMs / s.draws).toFixed(2) : 0,
    maxDrawMs: +s.maxDrawMs.toFixed(1),
  };
}
