# PDF Files
ブラウザ(Windows / iPhone)で動く PDF エディタ(PWA)。ビルド不要。アカウント(Builds共通)のみ Vercel のサーバー関数(`api/`)を使用。

主な機能: ペン(なめらか)/ 線・円・四角・矢印・雲・テキスト・多角形(移動・削除・頂点編集)/ 印影・署名 /
開いているファイルのタブ(作業画面の外へドラッグで別ウィンドウに分けて並べて表示・同じファイルは二重に開かない)/ アプリを閉じると全て履歴へ(未保存は端末内に一時保存し、履歴から元のファイルへ上書き保存)/ PDFを作業画面にドロップで新しいタブ・ページ一覧にドロップでページ追加 /
ページ削除・並べ替え(ページ一覧でドラッグ・Ctrl+クリックで複数選択)/ ページをデスクトップなどへドラッグしてその場所に保存(Chrome/Edge)/ 書き出しは保存先を選べる(最初は今のファイルと同じ場所) / カメラ挿入 / 寸法線 / 縮尺設定と2点計測 / 容量最適化して書き出し /
Google Drive 保存・履歴 / Gmail 送信 / 印刷(編集内容を反映・ページ範囲指定)/ オフライン / メールアドレスID・パスワード管理(Buildsと共通の共有アカウント)。

- 使い方マニュアル: [manual.html](manual.html)(公開URLの `/manual.html` でも見られます。インストール・更新・アンインストールの手順も掲載)。
  アプリのユーザーメニュー「マニュアルをダウンロード(PDF)」で配る `manual.pdf` は、manual.html を直したら `node scripts/make-manual-pdf.mjs` で作り直す(古いままだと CI が失敗します)
- セットアップ: [SETUP.md](SETUP.md)
- テスト: `node --test tests/geometry.test.mjs tests/auth.test.mjs tests/google.test.mjs`、E2E は `node tests/e2e-*.mjs`(Playwright 必要)
- 制限: ID/パスワードは端末内のみ(同期なし)/ パスワード付きPDF非対応 / 「最小」最適化はテキスト選択不可 /
  ロゴのフォント(TimeBurner)はEULAのためアウトライン化のみ同梱
- ライセンス: 本体は非公開ライセンス([LICENSE](LICENSE))。同梱OSSの一覧と全文は `licenses.html`(設定 → オープンソースライセンス)
