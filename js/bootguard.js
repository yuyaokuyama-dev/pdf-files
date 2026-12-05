// 落ちてすぐ読み込み直し、を繰り返さないための見張り。
// iPhone/iPad の Safari はメモリが足りなくなるとページを強制的に読み込み直す。読み込み直しのあと
// 前回のファイル・ページ・倍率をそのまま開き直すと、同じ所でまたメモリが尽きて、
// 「"…"で問題が繰り返し起きました」と黒い画面で止まってしまう。
// そこで「画面に出ている間に、起動から間もなく終わった(=落ちた)」を数え、続いたら段階的に控えめに開く。
//   level 0: 通常(前回のページ・位置・倍率に戻す)
//   level 1: ページだけ戻し、倍率は幅に合わせる。描く画像も小さめにする
//   level 2: ファイルを自動では開かない(タブ・履歴から自分で開く)
// 画面を隠したとき(別のアプリへ切り替え・タブを閉じる・再読み込み)は正常な終わり方として数えない。

export const BOOT_KEY = "apdf_boot_v1";
export const STABLE_MS = 60_000; // 起動からこれだけ動き続けたら「安定」とみなし、数え直す
export const MAX_LEVEL = 2;

/** 前回の記録から今回の level を決める(純粋関数。テスト用に分けてある) */
export function nextLevel(prev) {
  if (!prev || !prev.live || prev.stable) return 0;
  return Math.min(MAX_LEVEL, (Number(prev.level) || 0) + 1);
}

/**
 * 起動時に1回呼ぶ。{ level, markStable(), simulateCrash() }
 * storage は localStorage 互換(テストで差し替え可)
 */
export function startBootGuard({ storage = globalThis.localStorage, win = globalThis.window, doc = globalThis.document, stableMs = STABLE_MS } = {}) {
  const read = () => {
    try {
      return JSON.parse(storage.getItem(BOOT_KEY) || "null");
    } catch {
      return null;
    }
  };
  const prev = read();
  const level = nextLevel(prev);
  const rec = { live: true, stable: false, level, at: Date.now() };
  let crashing = false; // 動作確認用: 正常な終わり方の記録をしない(落ちたのと同じ状態にする)
  const write = () => {
    if (crashing) return;
    try {
      storage.setItem(BOOT_KEY, JSON.stringify(rec));
    } catch {}
  };
  write();
  const markStable = () => {
    if (rec.stable) return;
    rec.stable = true;
    rec.level = 0;
    write();
  };
  const timer = setTimeout(markStable, stableMs);
  timer?.unref?.(); // (Node のテストで終了を待たせない)
  // 画面を離れた=落ちたのではない。戻ってきたら、また見張る
  win?.addEventListener?.("pagehide", () => { rec.live = false; write(); });
  doc?.addEventListener?.("visibilitychange", () => {
    rec.live = !doc.hidden;
    write();
  });
  return {
    level,
    markStable,
    simulateCrash() {
      crashing = true;
      clearTimeout(timer);
      try {
        storage.setItem(BOOT_KEY, JSON.stringify({ ...rec, live: true, stable: false }));
      } catch {}
    },
  };
}
