// 履歴(この端末)の件数の上限。
// 元のファイル・Googleドライブに保存済みのものは、新しい順に HISTORY_LIMIT 件まで残し、それより古いものから消す。
// まだ保存していないもの(未保存)は、端末内の一時保存が唯一のデータなので、上限に数えず消さない。
// 開いているファイル(タブ・別ウィンドウ)は、保存済みで古くても消さない(閉じたあとの整理で消える)。
export const HISTORY_LIMIT = 30;

/** 消す履歴の id 一覧を返す。recents: 履歴の記録、keep: 消さない id(開いているファイルなど) */
export function historyToPrune(recents, { limit = HISTORY_LIMIT, keep = [] } = {}) {
  const protect = new Set(keep);
  const saved = recents.filter((r) => !r.unsaved).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return saved.slice(limit).filter((r) => !protect.has(r.id)).map((r) => r.id);
}
