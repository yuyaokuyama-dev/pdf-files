// アプリ本体: 認証 → エディタ起動 → ファイル操作 / Google連携 / オフライン対応
import * as pdfjs from "../vendor/pdf.min.mjs";
import * as auth from "./account.js";
import { openStore, uid } from "./store.js";
import { historyToPrune, HISTORY_LIMIT } from "./history.js";
import { DocModel, A4 } from "./model.js";
import { Editor } from "./editor.js";
import { Thumbs } from "./thumbs.js";
import { Props } from "./props.js";
import { LayerPanel } from "./layerpanel.js";
import { exportPdf, LEVELS } from "./export.js";
import { pageOf, readEdit } from "./editdata.js";
import { buildDxf } from "./dxf.js";
import { extractVectorPaths } from "./pdfvec.js";
import { Toolbar, GROUPS } from "./toolbar.js";
import { initKeypad } from "./keypad.js";
import { initPanMargin } from "./panmargin.js";
const MODIFY_CMDS = new Set(GROUPS.find((g) => g.id === "modify").commands.map((c) => c.id));
import { textMetrics, serializeOverlay } from "./render.js";
import * as G from "./google.js";
import { APP_VERSION, APP_DATE } from "./version.js";
import { browseDrive } from "./drivebrowse.js";
import { startBootGuard } from "./bootguard.js";
import { parsePageRange, isIOSLike, buildPrintRoot, startPrint, cleanupPrint } from "./print.js";
import { makeScale, formatLength, PAPERS, guessPaper, scaleFromPaper } from "./geometry.js";
import { fileToDataUrl, downscaleToDataUrl, stampFromImage, makeHankoDataUrl, loadImage, renderPageJpeg } from "./raster.js";
import { createPad } from "./pad.js";
import { icon } from "./icons.js";
import { SHORTCUT_GROUPS, SHORTCUT_LABEL, DEFAULT_SHORTCUTS, MAX_CODE_LEN, normalizeCode, resolveShortcuts, diffFromDefault, checkShortcuts } from "./shortcuts.js";
import { TabBar, createWindowSync, sideBySideFeatures } from "./tabs.js";
import { canPickHandle, contentKey, pickPdfWithHandle, isSameFile, ensureWritable, writeToHandle } from "./filekey.js";
import { PEN_LATENCY_DEFAULTS, normalizePenLatency, penLatencySupport } from "./penlatency.js";
import { $, esc, toast, busy, dialog, confirmDialog, alertDialog, promptDialog, showMenu, showBanner, hideBanner, fmtBytes, fmtDate } from "./ui.js";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.mjs", import.meta.url).href;
const PDF_OPTS = {
  // iPhone/iPad では、PDFの中の大きな画像(図面のスキャンなど)を約800万画素までに縮めて読み込む。
  // 元の大きさのまま展開すると1枚で数百MBになり、Safari がページごと読み込み直してしまう
  ...(isIOSLike() ? { canvasMaxAreaInBytes: 32 * 1024 * 1024 } : {}),
  cMapUrl: new URL("../vendor/cmaps/", import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL("../vendor/standard_fonts/", import.meta.url).href,
  wasmUrl: new URL("../vendor/wasm/", import.meta.url).href,
};

// 読み→書きが重なると取りこぼすので、順番に1件ずつ実行する
let docsQueue = Promise.resolve();
const serial = (fn) => (docsQueue = docsQueue.then(fn, fn));
const S = { user: null, store: null, model: null, editor: null, thumbs: null, props: null, settings: { level: "small", palm: false, notify: false, sticky: true, uiSize: "auto" }, savedSrc: new Set(), inHistory: new Set(), openDocs: [], deferredInstall: null,
  // タブ(このウィンドウで開いているファイル)と、別ウィンドウで開いた場合の対象ファイル
  tabs: [], tabNames: new Map(), editedIds: new Set(), tabBar: null, win: null, winId: uid(), popupDoc: new URLSearchParams(location.search).get("doc") };
window.__apdf = S; // 動作確認用
// 落ちてすぐ読み込み直し、が続いていないか(bootguard.js)。続いていたら控えめに開く
S.boot = startBootGuard();
S.safeView = S.boot.level >= 1;
S.exportPdf = exportPdf;
S.G = G;
S.openSettings = () => openSettings(); // 動作確認用

/* =========================================================
 * PDF 読み込み
 * ======================================================= */
async function loadPdf(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), ...PDF_OPTS });
  try {
    return await task.promise;
  } catch (e) {
    if (e?.name === "PasswordException") throw new Error("パスワード付きPDFは開けません。パスワードを解除したPDFを開いてください");
    if (e?.name === "InvalidPDFException") throw new Error("PDFとして読み込めませんでした(壊れているか、PDFではありません)");
    throw e;
  }
}
const getPdfPage = async (page) => {
  if (!page.srcId) return null;
  const src = S.model.sources.get(page.srcId);
  return src ? pageOf(src.pdf, page.srcIndex + 1) : null;
};

/* =========================================================
 * 起動・認証
 * ======================================================= */
/** アプリ側から読み込み直す(更新・ログアウトなど)。編集は端末内に保存済みなので、ブラウザの「離れますか?」は出さない */
function reloadApp() {
  S.leaving = true;
  location.reload();
}
async function boot() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW", e));
    // 新しい版が届いても、開いている画面は古い版のまま動く(次に開くまで直らないように見える)。届いたら再読み込みを促す
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || !$("#toolHint")) return;
      showHint("新しいバージョンが届きました。再読み込みすると反映されます", 0, [
        { label: "再読み込み", primary: true, onClick: async () => { try { await saveProjectNow(); } catch {} reloadApp(); } },
        { label: "あとで", onClick: () => showHint("") },
      ]);
    });
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    S.deferredInstall = e;
  });
  await auth.init();
  wireAuth();
  const u = auth.currentUser();
  if (u) {
    await enterApp(u);
    // 共有アカウントはサーバー側の有効性を確認(オフラインなら確認せず続行)
    auth.verifySession().then((ok) => {
      if (!ok) {
        auth.logout();
        alert("ログインの有効期限が切れました。もう一度ログインしてください。");
        reloadApp();
      }
    });
  } else showAuth();
}

function showAuth() {
  $("#app").hidden = true;
  $("#auth").hidden = false;
  if (!globalThis.crypto?.subtle) {
    $("#authMsg").textContent = "この環境ではログイン機能を使えません。https:// または localhost で開いてください。";
  }
}

function wireAuth() {
  let mode = "login";
  const shared = auth.mode() === "shared";
  const setMode = (m) => {
    mode = m;
    $("#tabLogin").classList.toggle("on", m === "login");
    $("#tabRegister").classList.toggle("on", m === "register");
    $("#authPw2Row").hidden = m !== "register";
    $("#authNameRow").hidden = !(shared && m === "register");
    $("#authForgot").hidden = !(shared && m === "login");
    $("#authSubmit").textContent = m === "login" ? "ログイン" : "登録してはじめる";
    $("#authPw").autocomplete = m === "login" ? "current-password" : "new-password";
    $("#authMsg").textContent = "";
  };
  $("#authIdLabel").textContent = shared ? "メールアドレス" : "ID(メールアドレスなど)";
  $("#authHint").textContent = shared
    ? "アカウントは共有サーバー(Buildsと共通)に保存されます。一度ログインすれば、オフラインでも使えます。"
    : "アカウントはこの端末内に安全に保存されます(サーバーへは送信しません)。";
  $("#tabLogin").onclick = () => setMode("login");
  $("#tabRegister").onclick = () => setMode("register");
  $("#authForgot").onclick = () => forgotPasswordDialog($("#authId").value.trim());
  if (!auth.hasAnyUser()) setMode("register");
  else setMode("login");
  $("#authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#authMsg");
    msg.textContent = "";
    const id = $("#authId").value.trim();
    const pw = $("#authPw").value;
    const btn = $("#authSubmit");
    btn.disabled = true;
    try {
      if (mode === "register") {
        if (pw !== $("#authPw2").value) throw new Error("確認用パスワードが一致しません");
        await auth.register(id, pw, $("#authName").value);
      }
      const uid = await auth.login(id, pw, { remember: $("#authRemember").checked });
      $("#authPw").value = $("#authPw2").value = "";
      await enterApp(uid);
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

/** パスワードの再設定(確認コードは管理者が発行して本人に伝える。Builds互換の表示方式のときは画面に出る) */
async function forgotPasswordDialog(email = "") {
  const display = auth.resetMode() === "display";
  await dialog({
    title: "パスワードの再設定",
    body: `<p class="note">${display
      ? "メールアドレスを入れて「コードを表示」を押し、表示された6桁のコードで再設定します。"
      : "確認コードは<b>管理者が発行</b>します。管理者からコードを受け取ったら、下に入力してください。"}</p>
      <label class="field">メールアドレス<input type="text" inputmode="email" id="fpEmail" autocapitalize="off" value="${esc(email)}"></label>
      ${display ? `<button type="button" class="btn" id="fpReq">コードを表示</button><p id="fpShown" class="note"></p>` : ""}
      <label class="field">確認コード(6桁)<input type="text" inputmode="numeric" id="fpCode" maxlength="6" autocomplete="one-time-code"></label>
      <label class="field">新しいパスワード(8文字以上)<input type="password" id="fpPw" autocomplete="new-password"></label>
      <p id="fpMsg" class="msg" role="alert"></p>`,
    onOpen: (d) => {
      d.querySelector("#fpReq")?.addEventListener("click", async () => {
        try {
          const r = await auth.requestReset(d.querySelector("#fpEmail").value);
          d.querySelector("#fpShown").textContent = r.resetCode ? `確認コード: ${r.resetCode}(30分有効)` : r.notice || "";
        } catch (e) {
          d.querySelector("#fpMsg").textContent = e.message;
        }
      });
    },
    buttons: [{ label: "キャンセル", value: null }, { label: "再設定してログイン", value: true, primary: true, action: async (d) => {
      const msg = d.querySelector("#fpMsg");
      msg.textContent = "";
      try {
        const uid = await auth.confirmReset(d.querySelector("#fpEmail").value, d.querySelector("#fpCode").value, d.querySelector("#fpPw").value);
        d.querySelector("#fpPw").value = "";
        await enterApp(uid);
        toast("パスワードを再設定しました");
        return true;
      } catch (e) {
        msg.textContent = e.message;
        return false;
      }
    } }],
  });
}

/** 管理者: 利用者の確認コードを発行 */
async function issueResetDialog() {
  const email = await promptDialog({ title: "再設定コードの発行", label: "コードを発行するアカウントのメールアドレス", placeholder: "name@example.com", ok: "発行" });
  if (!email) return;
  try {
    const r = await auth.issueReset(email);
    await dialog({ title: "確認コード", body: `<p><b style="font-size:28px;letter-spacing:4px">${esc(r.resetCode)}</b></p><p class="note">${esc(r.email)} 用・30分有効。本人に直接伝えてください(5回間違えると無効になります)。</p>` });
  } catch (e) {
    toast(e.message, { error: true });
  }
}

/* ---------- 「このアプリで開く」(Windows等: インストール後、PDFをダブルクリック/右クリック→プログラムから開く) ---------- */
const launchPending = [];
function flushLaunch() {
  if (!S.user || !S.editor || !launchPending.length) return;
  const files = launchPending.splice(0);
  (async () => {
    try {
      await openLocalFile(files[0].file, files[0].handle);
      if (files.length > 1) await addPdfFiles(files.slice(1).map((f) => f.file));
    } catch (e) {
      console.error("open launched file failed", e);
      toast(openErrorText(e), { error: true });
    }
  })();
}
if ("launchQueue" in window) {
  window.launchQueue.setConsumer(async (p) => {
    if (!p.files?.length) return;
    for (const h of p.files) launchPending.push({ file: await h.getFile(), handle: h });
    flushLaunch(); // ログイン前なら、ログイン後に enterApp から開く
  });
}

/** このタブ(ブラウザのタブ・アプリのウィンドウ)で既に使っていたか = 再読み込みか。閉じると消える sessionStorage で判定 */
function sessionResumed(user) {
  const k = "apdf_session_v1";
  try {
    const was = sessionStorage.getItem(k) === user.toLowerCase();
    sessionStorage.setItem(k, user.toLowerCase());
    return was;
  } catch {
    return false;
  }
}

/** 操作ボタンの大きさ(auto: iPadなど大きいタッチ画面では「大」) */
function applyUiSize() {
  let v = S.settings.uiSize || "auto";
  if (v === "auto") v = matchMedia("(pointer: coarse)").matches && Math.min(innerWidth, innerHeight) >= 600 ? "large" : "normal";
  document.documentElement.dataset.ui = v;
}

async function enterApp(user) {
  S.user = user;
  S.store = openStore(user);
  S.settings = { ...S.settings, ...(await S.store.getSetting("settings", {})) };
  $("#auth").hidden = true;
  $("#app").hidden = false;
  if (!S.editor) initUI();
  if (!S.model) setDoc(new DocModel()); // 前回の続きを開くまでの間も操作できるように
  S.editor.setPalm(S.settings.palm);
  S.editor.setPenLatency(S.settings.penLat);
  S.editor.sticky = S.settings.sticky !== false;
  if (S.settings.snap) S.editor.aid.setConfig(S.settings.snap);
  applyShortcuts();
  S.editor.on("shortcut-buffer", showKeyBuffer);
  S.editor.on("snap-config", (cfg) => {
    S.settings.snap = cfg;
    S.store.setSetting("settings", S.settings);
  });
  applyUiSize();
  S.openDocs = (await S.store.getSetting("openDocs", [])) || [];
  for (const r of await S.store.getAll("recents")) {
    S.tabNames.set(r.id, r.name);
    if (r.edited) S.editedIds.add(r.id);
  }
  G.preloadGoogle();
  S.win = createWindowSync({ user, winId: S.winId, getIds: () => S.tabs, onRemoteChange: remoteWindowChange, onFocusRequest: () => window.focus(), onRequest: remoteRequest });
  await S.win.ready;
  const elsewhere = (id) => S.win.heldElsewhere(id);
  // アプリを閉じて開き直したときは、タブも含めて全て閉じた状態から始める(閉じたファイルは「履歴から開く」へ)。
  // ページの再読み込み(同じタブの中)では前回のタブを開き直す
  const resumed = !S.popupDoc && sessionResumed(user);
  if (!S.popupDoc && !resumed) {
    // 別のウィンドウでまだ開いているものと、待っている間に開いたものだけ残す
    // 起動の片づけも、ファイルを開いたときの登録(trackOpen)と順番に実行する(読み→書きの間に割り込まれると登録が消える)
    await serial(async () => {
      S.openDocs = ((await S.store.getSetting("openDocs", [])) || []).filter((id) => elsewhere(id) || S.tabs.includes(id));
      await S.store.setSetting("openDocs", S.openDocs);
    });
    await S.store.setSetting("lastProject", null);
  }
  if (!S.popupDoc) await pruneHistory();
  S.historyReady = true; // 動作確認用: 起動時の片づけ(開いているファイル・履歴の整理)が終わった
  // 別ウィンドウ(タブを外へドラッグ)ならそのファイルだけ、再読み込みなら前回の続きを開く
  const opened = S.tabs; // 待っている間に開いたファイル
  S.tabs = S.popupDoc ? [] : S.openDocs.filter((id) => S.tabNames.has(id) && !elsewhere(id));
  for (const id of opened) if (!S.tabs.includes(id)) S.tabs.push(id);
  const last = S.popupDoc || (resumed ? await S.store.getSetting("lastProject", null) : null);
  let restored = S.model.pages.length > 0;
  // 読み込み直しが続いたときは、ファイルを自動では開かない(開くとまた同じ所で落ちる)。タブや履歴から開ける
  const skipAuto = S.boot.level >= 2 && !S.popupDoc;
  if (skipAuto && (last || S.tabs.length)) {
    showBanner("前回、表示中に問題が起きて何度も読み込み直されたため、ファイルを自動では開きませんでした。上のタブか「履歴から開く」から開けます(大きく拡大していた場合は、幅に合わせた倍率で開きます)。", [{ label: "閉じる" }]);
  }
  for (const id of restored || skipAuto ? [] : [last, ...S.tabs.slice().reverse()]) {
    if (!id || elsewhere(id)) continue;
    try {
      restored = await openProject(id, { silent: true });
    } catch (e) {
      console.warn("restore failed", e);
    }
    if (restored || S.popupDoc) break;
  }
  if (!restored) setDoc(new DocModel());
  renderTabs();
  refreshUnsavedNote();
  updateNet();
  refreshQueueBadge();
  if (G.isConfigured() && navigator.onLine) G.preload?.();
  flushLaunch();
}

/* =========================================================
 * UI 初期化
 * ======================================================= */
const TOOLS = [
  { id: "select", icon: "select", label: "選択" },
  { id: "marquee", icon: "marquee", label: "範囲選択", hint: "ドラッグで範囲選択(右へ=囲んだものだけ、左へ=触れたものも)。図形をタップで追加でき、ドラッグでまとめて動かせます" },
  { id: "lasso", icon: "lasso", label: "投げ縄", hint: "なぞって囲むと、囲みの中に完全に入る図形を選びます" },
  { id: "hand", icon: "hand", label: "移動" },
  { sep: true },
  { id: "pen", icon: "pen", label: "ペン", hint: "指・ペン・マウスでなめらかに手書きできます" },
  { id: "eraser", icon: "eraser", label: "消しゴム", hint: "ペンで書いた線をなぞって消します。消し方(線ごと・なぞった部分)と大きさは右のパネルで変更できます" },
  { id: "line", icon: "line", label: "線", hint: "ドラッグで線を引きます(Shiftで45°刻み)" },
  { id: "arrow", icon: "arrow", label: "矢印", hint: "ドラッグで矢印を引きます" },
  { id: "rect", icon: "rect", label: "四角", hint: "ドラッグで四角を描きます" },
  { id: "ellipse", icon: "ellipse", label: "丸", hint: "ドラッグで丸(楕円)を描きます。パネルで「円(中心→半径)」にもできます" },
  { id: "arc", icon: "arc", label: "円弧", hint: "中心から外へドラッグして半径と始まりの向きを決めます。パネルで「3点」に切り替えると、通る3点をタップして描けます" },
  { id: "polygon", icon: "polygon", label: "多角形", hint: "角をタップして点を打ち、最初の点をタップまたは「完了」で閉じます。パネルでポリライン(開いた線)・正多角形にも切り替えられます" },
  { id: "polyline", icon: "polyline", label: "ポリライン", hint: "タップで点を足して連続した線を描きます。「完了」・Enter・ダブルタップで開いたまま確定、最初の点をタップするか「閉じる」で閉じます(Ctrlでスナップ、Shiftで直交、Altで極トラッキング)" },
  { id: "cloud", icon: "cloud", label: "雲", hint: "ドラッグで雲マークを描きます。ピッチは右のパネルで変更" },
  { id: "text", icon: "text", label: "文字", hint: "入れたい場所をタップして文字を入力します" },
  { sep: true },
  { id: "leader", icon: "leader", label: "引出線", hint: "指す所から文字の位置までドラッグします(先は矢印・黒丸・なし(線のみ)から選べます)。離すと文字を入れる画面が出ます。空のままなら文字なしの引出線です" },
  { id: "dim", icon: "dim", label: "寸法線", hint: "測りたい2点をドラッグ → 数値を入力します" },
  { id: "calib", icon: "calib", label: "縮尺設定", hint: "実際の長さが分かる2点をドラッグ → 実寸を入力して縮尺を設定。右のパネルから、用紙と縮尺(1/100など)を数値で設定することもできます" },
  { id: "measure", icon: "measure", label: "計測", hint: "2点をドラッグすると、設定した縮尺で長さを計測します" },
  { sep: true },
  { id: "sign", icon: "sign", label: "署名", hint: "署名したい範囲を四角でドラッグ(タップでも可)" },
  { id: "stamp", icon: "stamp", label: "印影", hint: "押したい位置をタップします" },
  { id: "modify", icon: "modify", label: "修正", action: true },
  { id: "camera", icon: "camera", label: "写真", action: true },
];

function initUI() {
  const inj = (id, name, size = 22) => ($(id).innerHTML = icon(name, size));
  inj("#btnUndo", "undo");
  inj("#btnRedo", "redo");
  inj("#btnZoomOut", "minus");
  inj("#btnZoomIn", "plus");
  inj("#btnUser", "user");
  $("#emptyOpen").innerHTML = `${icon("folder", 18)}PDFを開く`;
  $("#emptyDrive").innerHTML = `${icon("drive", 18)}Googleドライブから開く`;
  $("#emptyBlank").innerHTML = `${icon("blank", 18)}白紙から作成`;
  $("#emptyCamera").innerHTML = `${icon("camera", 18)}撮影して作成`;
  $("#emptyHistory").innerHTML = `${icon("history", 18)}履歴から開く`;
  // 名前表示
  const dn = document.createElement("button");
  dn.id = "docName";
  dn.className = "docname";
  dn.title = "ファイル名を変更";
  $(".topbar .logo").after(dn);
  dn.onclick = renameDoc;

  S.tabBar = new TabBar({
    el: $("#tabbar"),
    onSelect: (id) => switchDoc(id),
    onClose: (id) => closeTab(id),
    onPopOut: (id) => popOutDoc(id),
    onReorder: (ids) => { S.tabs = ids; renderTabs(); },
  });
  S.editor = new Editor({ model: new DocModel(), viewer: $("#viewer"), pagesEl: $("#pages"), getPdfPage });
  S.editor.setLowMemory(S.safeView); // 読み込み直しが続いたあとは、描く画像を小さめにする
  S.thumbs = new Thumbs({
    el: $("#thumbs"),
    editor: S.editor,
    getPdfPage,
    onAdd: (anchor) => addPageMenu(anchor),
    onExport: (ids) => exportPages(ids),
    getWin: () => S.winId,
    onForeign: (payload, index, move) => insertForeignPages(payload, index, move),
    makePdf: (ids) => buildPagesPdf(ids),
    pdfKey: (ids) => pagesPdfKey(ids),
  });
  S.layerPanel = new LayerPanel({
    el: $("#layers"),
    editor: S.editor,
    onToast: toast,
    onConfirm: confirmDialog,
    onClose: () => $("#btnLayers").classList.remove("on"),
  });
  initKeypad({ editor: S.editor });
  initPanMargin({ viewer: $("#viewer"), pagesEl: $("#pages") });
  S.props = new Props({
    el: $("#props"),
    editor: S.editor,
    getStamps,
    onPickStamp: pickStamp,
    onManageStamps: manageStamps,
    onStampWidth: setStampWidth,
    onToast: toast,
    compact: compactProps,
  });

  buildTools();
  wireEditorEvents();
  wireTopbar();
  wireDrop();
  wirePaste();
  wireNetwork();
  $("#viewer").addEventListener("pointerdown", panStart);
  window.addEventListener("pagehide", () => { saveView(); saveProjectNow(); });
  window.addEventListener("beforeunload", (e) => {
    if (S.leaving || S.popupDoc || !hasEditedOpen()) return; // 別ウィンドウを閉じるとファイルは元のウィンドウに戻るので聞かない
    e.preventDefault();
    e.returnValue = ""; // 古いブラウザ向け
  });
  document.addEventListener("visibilitychange", () => document.hidden && (saveView(), saveProjectNow()));
}

/** ショートカットの設定を、キー入力の判定とツールバーの表示(ボタンの説明)に反映する */
function applyShortcuts() {
  S.shortcutMap = resolveShortcuts(S.settings.shortcuts);
  S.editor?.setShortcuts(S.shortcutMap);
  S.toolbar?.render();
}
/** 複数文字のショートカットを打っている途中の文字を、画面の下に小さく出す */
function showKeyBuffer(buf) {
  let el = document.getElementById("keyBuf");
  if (!el) {
    el = document.createElement("div");
    el.id = "keyBuf";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = buf.toUpperCase();
  el.hidden = !buf;
}

/** ツールバーの「ページ」「レイヤー」ボタン。ツールバーを作り直すたび(基本パレットの変更など)に付け直す */
function wirePanelButtons() {
  const pages = $("#btnPages");
  const layers = $("#btnLayers");
  if (!pages || !layers) return;
  pages.onclick = () => {
    const t = $("#thumbs");
    t.hidden = !t.hidden;
    pages.classList.toggle("on", !t.hidden);
    if (!t.hidden) S.thumbs.refresh(true);
  };
  layers.onclick = () => {
    S.layerPanel.setOpen(!S.layerPanel.open);
    layers.classList.toggle("on", S.layerPanel.open);
  };
  pages.classList.toggle("on", !!$("#thumbs") && !$("#thumbs").hidden);
  layers.classList.toggle("on", !!S.layerPanel?.open);
}

function buildTools() {
  const nav = $("#tools");
  S.toolbar = new Toolbar({
    nav,
    tools: TOOLS,
    icon,
    getPalette: () => S.settings.palette,
    setPalette: (list) => {
      S.settings.palette = list;
      S.store.setSetting("settings", S.settings);
    },
    onRender: () => {
      if (!S.toolbar) return;
      wirePanelButtons();
      highlightTools();
    },
    onCommand: (name) => (MODIFY_CMDS.has(name) ? modifyCommand(name) : S.editor.startCommand(name)),
    isDisabled: (c) => (c.need === "sel" && !S.editor.selectedIds().length) || (c.need === "sel2" && S.editor.selectedIds().length < 2),
    getShortcut: (id) => S.shortcutMap?.[id],
    onPick: (id, b) => {
      if (id === "camera") return photoMenu(b);
      // iPhoneなど狭い画面: 1回目はツールを選ぶだけ。選択中のツールをもう一度押すと設定(色・太さなど)を開く/閉じる
      const ed = S.editor;
      if (compactProps() && id === ed.tool && !ed.returnTool) return S.props.toggle();
      if (id === "stamp") return enterStampTool();
      S.editor.setTool(id);
    },
  });
  highlightTools();
}
/** 設定パネルを画面下に出す狭い画面(iPhoneなど・css/app.css の max-width: 800px)か。横向きのiPhoneも含める */
function compactProps() {
  if (matchMedia("(max-width: 800px)").matches) return true;
  // iPhoneは「デスクトップ用Webサイトを表示」や横向きで画面幅が800pxを超えることがあるため、端末の画面の大きさでも判定する
  const coarse = matchMedia("(pointer: coarse)").matches;
  return /iPhone|iPod/.test(navigator.userAgent) || (coarse && Math.min(screen.width, screen.height, innerWidth, innerHeight) < 600);
}
/** いま選んでいるツールを光らせる(作成直後の調整中は、戻り先のツールを光らせたままにする) */
function highlightTools() {
  const ed = S.editor;
  if (!ed) return;
  S.toolbar.highlight(ed.returnTool || ed.tool);
}

/** 引出線の文字を入れる・直す */
async function leaderEdit({ pageId, shapeId, isNew }) {
  const ed = S.editor;
  const f = ed.model.findShape(shapeId);
  if (!f) return;
  const r = await promptDialog({ title: "引出線の文字", label: "文字(空欄なら文字なしの引出線)", value: f.shape.text || "", placeholder: "例: 1 / 仕上げ材", ok: "決定" });
  if (r == null) return;
  if (r !== (f.shape.text || "")) ed.model.mutate(() => (f.shape.text = r));
}

/** 「修正」グループのコマンド。図形を選ぶ必要があるもの・数値を聞くものはここで扱う */
async function modifyCommand(name) {
  const ed = S.editor;
  const page = ed.model.page(ed.curPageId) || ed.model.pages[0];
  const sc = page?.scale;
  const k = sc?.ptsPerUnit || 1;
  const unit = sc?.unit || "pt";
  const ask = async (title, label, v) => {
    const r = await promptDialog({ title, label: `${label}(${unit})`, value: String(v), type: "number", inputmode: "decimal", ok: "決定" });
    const n = Number(r);
    return r == null || !Number.isFinite(n) || n < 0 ? null : n;
  };
  const mv = S.modv || (S.modv = { radius: 10, d1: 10, d2: 10 });
  if (name === "fillet") {
    const r = await ask("フィレット", "半径(0なら角をそろえるだけ)", mv.radius);
    if (r == null) return;
    mv.radius = r;
    return ed.startCommand("fillet", { radius: r * k });
  }
  if (name === "roundall") {
    const r = await ask("角を全部丸める", "半径", mv.radius);
    if (r == null) return;
    mv.radius = r;
    return ed.roundSelectedCorners(r * k);
  }
  if (name === "chamfer") {
    const d = await ask("面取り", "角からの距離", mv.d1);
    if (d == null) return;
    mv.d1 = d;
    return ed.startCommand("chamfer", { d1: d * k, d2: d * k });
  }
  if (name === "mirrorcopy") return ed.startCommand("mirror", { keep: true });
  if (name === "mirrormove") return ed.startCommand("mirror", { keep: false });
  if (name === "join") return ed.joinSelected();
  if (name === "explode") return ed.explodeSelected();
  ed.startCommand(name);
}

function showHint(text, ms = 4200, actions = []) {
  const h = $("#toolHint");
  if (!text && !actions.length) return void (h.hidden = true);
  h.innerHTML = text ? `<span>${esc(text)}</span>` : "";
  for (const a of actions) {
    const b = document.createElement("button");
    b.className = "btn" + (a.primary ? " primary" : "");
    b.textContent = a.label;
    b.onclick = a.onClick;
    h.appendChild(b);
  }
  h.hidden = false;
  clearTimeout(showHint.t);
  if (ms) showHint.t = setTimeout(() => (h.hidden = true), ms);
}

function wireEditorEvents() {
  const ed = S.editor;
  ed.on("tool", (t) => {
    // 作成直後の調整中は、戻り先のツールを光らせたままにする
    highlightTools();
    $("#btnLayers")?.classList.toggle("on", !!S.layerPanel?.open);
    // ツールを押したときの説明文は出さない(使い方は取扱説明書へ)。多角形・ポリラインは操作に必要な「完了」などのボタンだけ出す
    if (ed.returnTool) showHint("");
    else if (t === "polygon") showHint("", 0, polygonButtons());
    else if (t === "polyline") showHint("", 0, polylineButtons());
    else showHint("");
  });
  const polygonButtons = () => [{ label: "完了", primary: true, onClick: () => ed.finishPolygon() }, { label: "取消", onClick: () => ed.cancelPolygon() }];
  const polylineButtons = () => [{ label: "完了", primary: true, onClick: () => ed.finishPolygon() }, { label: "閉じる", onClick: () => ed.finishPolygon(true) }, { label: "取消", onClick: () => ed.cancelPolygon() }];
  ed.on("polygon-state", (n) => {
    if (ed.tool === "polyline" && n === 0) return showHint("", 0, polylineButtons());
    if (ed.tool !== "polygon") return;
    if (n === 0) showHint("", 0, polygonButtons());
  });
  ed.on("zoom", (z) => ($("#btnZoomFit").textContent = `${Math.round(z * 100)}%`));
  ed.on("view", scheduleSaveView);
  ed.on("toast", (o) => toast(o.text, o));
  ed.on("leader-edit", leaderEdit);
  ed.on("cmd", (c) => (c ? showHint(c.text, 0, [...(c.done ? [{ label: "完了", primary: true, onClick: () => ed.finishCommand() }] : []), { label: "中止", onClick: () => ed.cancelCommand() }]) : showHint("")));
  ed.on("sign-request", signRequest);
  ed.on("dim-request", dimRequest);
  ed.on("dim-edit", dimEdit);
  ed.on("calib-request", calibRequest);
  ed.on("scale-preset", scalePresetDialog);
  ed.on("need-scale", () => {
    toast("先に「縮尺設定」で、実際の長さが分かる2点を指定するか、用紙と縮尺を数値で設定してください");
    ed.setTool("calib");
  });
  ed.on("need-stamp", () => manageStamps());
  ed.on("lock-request", async () => {
    const ok = await confirmDialog(
      "この印影を編集できないようにします。\n\n・アプリ内では動かしたり消したりできなくなります(ロック解除は書き出す前なら可能)\n・PDFに書き出すと、この印影があるページは1枚の画像になり、他のPDFソフトでも印影だけを消したり動かしたりできなくなります\n・画像化したページは文字の選択・検索ができなくなります",
      { ok: "ロックする" },
    );
    if (ok) {
      S.editor.setLocked(true);
      S.props.refresh();
      toast("ロックしました");
    }
  });
  ed.on("pages", () => updateEmpty());
  ed.on("page", () => updateScaleBox());
  wireScaleBox();
  highlightTools();
}

function wireTopbar() {
  const ed = S.editor;
  $("#btnUndo").onclick = () => S.model.undo();
  $("#btnRedo").onclick = () => S.model.redo();
  $("#btnZoomIn").onclick = () => ed.zoomBy(1.25);
  $("#btnZoomOut").onclick = () => ed.zoomBy(0.8);
  $("#btnZoomFit").onclick = () => ed.fitWidth();
  wirePanelButtons();
  $("#btnFile").onclick = (e) => fileMenu(e.currentTarget);
  $("#btnSave").onclick = (e) => saveMenu(e.currentTarget);
  // Ctrl+P(Mac は ⌘+P): ブラウザの印刷ではなく、編集内容を反映した印刷を出す
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "p") return;
    if ($("#app").hidden || !S.model.pages.length) return;
    e.preventDefault();
    if (!document.querySelector("#dialogs dialog")) printDoc();
  }, true);
  $("#btnUser").onclick = (e) => userMenu(e.currentTarget);
  $("#emptyOpen").onclick = openPicker;
  $("#emptyHistory").onclick = openHistory;
  $("#emptyDrive").onclick = openFromDrive;
  $("#emptyBlank").onclick = () => newBlank();
  $("#emptyCamera").onclick = () => capturePhoto().then((p) => p && newDocFromImage(p));
  $("#fileOpen").onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (f) await openLocalFileSafe(f);
  };
  $("#fileAdd").onchange = async (e) => {
    const fs = [...e.target.files];
    e.target.value = "";
    if (fs.length) await addPdfFiles(fs);
  };
}

function updateUndoRedo() {
  $("#btnUndo").disabled = !S.model.canUndo;
  $("#btnRedo").disabled = !S.model.canRedo;
  updateScaleBox();
}
/** 元に戻す・やり直しの隣の「1/○○」: 表示中のページの縮尺を映す(縮尺が未設定・実寸合わせのときは空) */
function viewPage() {
  return S.model.page(S.editor.curPageId) || S.model.pages[0] || null;
}
function updateScaleBox() {
  const page = S.model.pages.length ? viewPage() : null;
  $("#scaleBox").hidden = !page;
  const input = $("#scaleDen");
  if (page && document.activeElement !== input) input.value = page.scale?.denom ?? "";
}
function wireScaleBox() {
  const input = $("#scaleDen");
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    else if (e.key === "Escape") {
      input.value = viewPage()?.scale?.denom ?? "";
      input.blur();
    }
  });
  input.addEventListener("change", () => {
    const page = viewPage();
    if (!page) return;
    const den = parseFloat(input.value);
    if (!(den > 0)) {
      if (input.value !== "") toast("縮尺は0より大きい数字を入力してください", { error: true });
      input.value = page.scale?.denom ?? "";
      return;
    }
    const paper = (page.scale?.paper && PAPERS.find((p) => p.id === page.scale.paper)) || guessPaper(page.w, page.h);
    S.model.mutate(() => (page.scale = scaleFromPaper(page.w, page.h, paper, den)));
    toast(`縮尺を 1/${den} に設定しました`);
  });
}
function updateEmpty() {
  const has = S.model.pages.length > 0;
  $("#empty").hidden = has;
  $("#pages").hidden = !has;
  $("#docName").textContent = has ? S.model.meta.name : "";
  $("#docName").hidden = !has;
  if (has) S.tabNames.set(S.model.meta.projectId, S.model.meta.name);
  else refreshUnsavedNote();
  renderTabs();
}
/** 空の画面に「保存していないファイルがあります」と出す */
async function refreshUnsavedNote() {
  const el = $("#emptyUnsaved");
  if (!el || !S.store) return;
  const n = (await S.store.getAll("recents")).filter((r) => r.unsaved).length;
  el.hidden = !n;
  el.textContent = n ? `保存していないファイルが${n}件あります。「履歴から開く」の一覧から元のファイルに保存できます。` : "";
}

/* =========================================================
 * ドキュメントの切り替え・保存(端末内の自動保存)
 * ======================================================= */
let thumbTimer = 0;
/* ---------- 表示位置の記憶 ----------
 * ファイルごとに、開いていたページ・位置・倍率を端末に覚えておき、開き直したときにそこへ戻す。
 * iPhone/iPad の Safari はメモリが足りなくなるとページを読み込み直すことがあり、そのときも1ページ目に戻らない。
 * 読み込み直しの直前でも残るよう、localStorage に同期で書く */
const VIEW_KEY = "apdf_view_v1";
const VIEW_KEEP = 50;
function loadViews() {
  try {
    return JSON.parse(localStorage.getItem(VIEW_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
function saveView() {
  const id = S.model?.meta?.projectId;
  if (!S.viewReady || !id || !S.model.pages.length) return;
  const v = S.editor.getView();
  if (!v) return;
  const all = loadViews();
  delete all[id]; // 新しいものを後ろに(古いものから消す)
  all[id] = v;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - VIEW_KEEP))) delete all[k];
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(all));
  } catch {}
}
let viewTimer = 0;
function scheduleSaveView() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(saveView, 250);
}
S.getSavedView = (id) => loadViews()[id] || null; // 動作確認用

function setDoc(model, { fit = true } = {}) {
  if (saveTimer && S.model && S.model !== model) saveProjectNow(); // 切り替える前のファイルの未保存の変更を保存
  if (S.model !== model) {
    clearTimeout(viewTimer);
    saveView(); // 切り替える前のファイルの表示位置を覚える
    S.viewReady = false;
  }
  S.model = model;
  if (model.pages.length) {
    trackOpen(model.meta.projectId);
    addTab(model.meta.projectId, model.meta.name);
  }
  model.onChange(() => {
    model.meta.unsaved = true; // 元のファイルにまだ保存していない(端末内には自動保存される)
    model.meta.edited = true; // 書き込み(編集)があった。閉じるときに保存するか確認する
    S.editedIds.add(model.meta.projectId);
    updateUndoRedo();
    scheduleSave();
    // ページ一覧の縮小画は、ペンで続けて書いている間は毎画描き直さず、手が止まってからまとめて更新する
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(() => S.model === model && S.thumbs.refresh(), 250);
  });
  S.editor.setModel(model);
  S.props.bindModel();
  S.layerPanel.bindModel();
  S.editor.pendingStamp = null;
  updateEmpty();
  updateUndoRedo();
  $("#thumbs").hidden || S.thumbs.refresh(true);
  if (fit && model.pages.length) {
    requestAnimationFrame(() => {
      if (S.model !== model) return;
      // 前に開いていた位置があればそこへ戻す(なければ幅に合わせる)
      let v = loadViews()[model.meta.projectId];
      if (v && S.safeView) {
        // 読み込み直しが続いたあと: 同じ倍率に戻すとまた落ちるので、ページだけ戻して幅に合わせる
        S.editor.fitWidth();
        v = { ...v, x: 0, y: Math.max(0, v.y - 40), zoom: S.editor.zoom };
      }
      if (!S.editor.setView(v)) S.editor.fitWidth();
      S.viewReady = true;
    });
  } else S.viewReady = true;
  S.editor.setTool("select");
}

/* ---------- 開いているファイル(切り替え) ---------- */
// 一覧は別ウィンドウと共有しているので、書き込む直前に読み直す
function trackOpen(id) {
  return serial(async () => {
  if (!id || !S.store) return;
  S.openDocs = (await S.store.getSetting("openDocs", [])) || [];
  if (S.openDocs.includes(id)) return;
  S.openDocs.push(id);
  await S.store.setSetting("openDocs", S.openDocs);
  });
}
function untrackOpen(id) {
  return serial(async () => {
    if (!S.store) return;
    S.openDocs = ((await S.store.getSetting("openDocs", [])) || []).filter((x) => x !== id);
    await S.store.setSetting("openDocs", S.openDocs);
  });
}
S.trackOpen = trackOpen; // 動作確認用
S.untrackOpen = untrackOpen;

/* ---------- タブ ---------- */
function renderTabs() {
  S.tabBar?.render({ ids: S.tabs, names: S.tabNames, current: S.model?.pages.length ? S.model.meta.projectId : null });
}
function addTab(id, name) {
  if (name) S.tabNames.set(id, name);
  if (!S.tabs.includes(id)) {
    S.tabs.push(id);
    S.win?.announce();
  }
  renderTabs();
}
function removeTab(id) {
  S.tabs = S.tabs.filter((x) => x !== id);
  S.win?.announce();
  renderTabs();
}
/** 表示中のファイルをタブから外したあと、隣のタブ(無ければ空の画面)を表示する */
async function showNeighbor(id) {
  const i = S.tabs.indexOf(id);
  const rest = S.tabs.filter((x) => x !== id);
  const next = rest[Math.min(Math.max(i, 0), rest.length - 1)];
  removeTab(id);
  let opened = false;
  if (next) {
    try { opened = await openProject(next, { silent: true }); } catch { /* 開けなければ空の状態へ */ }
  }
  if (!opened) setDoc(new DocModel());
  if (!S.popupDoc) S.store.setSetting("lastProject", opened ? next : null);
}
/* ---------- 閉じるときの保存確認 ----------
 * 書き込み(編集)をして元のファイルに保存していないときだけ「保存しますか?」と聞く。
 * 書き込みが無ければ聞かずにそのまま閉じる。保存しないで閉じても、編集データは端末内に残り「履歴から開く」から開ける */
function markEdited(id, on) {
  if (on) S.editedIds.add(id);
  else S.editedIds.delete(id);
}
const isEdited = (id) => (id === S.model.meta.projectId && S.model.pages.length ? !!S.model.meta.edited : S.editedIds.has(id));
/** "save" | "discard" | null(キャンセル) */
function askSaveBeforeClose(name) {
  return dialog({
    title: "保存しますか?",
    body: `<p>「${esc(name)}」は編集後、まだ保存していません。<br>閉じる前に保存しますか?</p><p class="note">「保存しないで閉じる」を選んでも、編集内容は端末内に残り「履歴から開く」から開けます。</p>`,
    buttons: [
      { label: "キャンセル", value: null },
      { label: "保存しないで閉じる", value: "discard", id: "closeDiscard" },
      { label: "保存", value: "save", primary: true, id: "closeSave" },
    ],
  });
}
/** 閉じてよければ true。編集があれば保存するか確認し、「保存」なら保存できたときだけ閉じる */
async function confirmClose(id) {
  if (!isEdited(id)) return true;
  if (S.win?.heldElsewhere(id)) return true; // 別のウィンドウで開いているものは、そちらで確認する
  const name = id === S.model.meta.projectId ? S.model.meta.name : S.tabNames.get(id) || "このファイル";
  const ans = await askSaveBeforeClose(name);
  if (ans === "save") return saveOriginal(id);
  return ans === "discard";
}
// ブラウザのタブ・ウィンドウを閉じる/アプリを終了するとき: ブラウザの決まった確認(文言は変えられない)を出す
function hasEditedOpen() {
  if (S.model?.pages.length && S.model.meta.edited) return true;
  return S.tabs.some((id) => S.editedIds.has(id) && !S.win?.heldElsewhere(id));
}

/** タブの×: 端末内の編集データは残したまま閉じる(履歴からまた開ける) */
async function closeTab(id) {
  if (id === S.model.meta.projectId) await saveProjectNow();
  if (!(await confirmClose(id))) return;
  if (!S.tabs.includes(id) && id !== S.model.meta.projectId) return; // 確認中に閉じられていた
  if (id === S.model.meta.projectId) {
    await saveProjectNow();
    await showNeighbor(id);
  } else removeTab(id);
  await untrackOpen(id);
}
/** すべて閉じる: タブも含めて全て閉じる。編集データは端末内に残り「履歴から開く」から開ける */
async function closeAll() {
  await saveProjectNow();
  // 書き込みのあるファイルを1つずつ確認する(どれかでキャンセルしたら閉じない)
  for (const id of [...new Set([...S.tabs, ...(S.model.pages.length ? [S.model.meta.projectId] : [])])]) {
    if (!isEdited(id)) continue;
    if (id !== S.model.meta.projectId && S.tabs.includes(id)) {
      try { await switchDoc(id); } catch {} // どのファイルのことか分かるよう、表示してから聞く
    }
    if (!(await confirmClose(id))) return;
  }
  await saveProjectNow();
  const ids = [...new Set([...S.tabs, ...(S.model.pages.length ? [S.model.meta.projectId] : [])])];
  S.tabs = [];
  S.win?.announce();
  for (const id of ids) await untrackOpen(id);
  setDoc(new DocModel());
  if (!S.popupDoc) await S.store.setSetting("lastProject", null);
  toast("すべて閉じました。「履歴から開く」からまた開けます");
}

/* ---------- 元のファイルへ保存 ---------- */
function saveOriginalLabel(meta) {
  if (realHandle(meta.fileHandle)) return "上書き保存(元のファイル)";
  if (meta.driveId) return "上書き保存(Googleドライブの元のファイル)";
  return "保存(保存先を選ぶ)";
}
/**
 * 元のファイルに上書き保存する(履歴の「保存」ボタン・保存メニュー)。
 * 元の場所: PCで開いたファイル → そのファイル / Googleドライブ → Driveのファイル。
 * 場所が分からないファイル(iPhone・白紙など)は保存先を選ぶ(選べない環境では端末に保存・共有)。
 */
async function saveOriginal(id) {
  const isCur = id === S.model.meta.projectId && S.model.pages.length > 0;
  if (isCur) await saveProjectNow();
  const rec = await S.store.get("recents", id);
  if (!rec) return false;
  if (!isCur && S.win?.heldElsewhere(id)) {
    toast("別のウィンドウで開いているファイルです。そのウィンドウで保存してください", { error: true });
    return false;
  }
  // 1. 保存先の準備(ボタンを押した直後に許可を求める)
  let handle = realHandle(rec.fileHandle);
  const driveId = handle ? null : rec.driveId;
  let how;
  try {
    if (handle) {
      if (!(await ensureWritable(handle))) {
        toast("ファイルへの書き込みが許可されませんでした", { error: true });
        return false;
      }
      how = "handle";
    } else if (driveId) {
      if (!(await ensureGoogle())) return false;
      await G.getToken();
      how = "drive";
    } else if (typeof window.showSaveFilePicker === "function") {
      handle = await window.showSaveFilePicker({ suggestedName: rec.name, types: PDF_TYPES, id: SAVE_PICKER_ID });
      how = "saveas";
    } else how = "deliver";
  } catch (e) {
    if (e?.name !== "AbortError") toast(e.message || "保存できませんでした", { error: true });
    return false;
  }
  // 2. PDFを作って書き込む(元のファイルなので画質優先)
  const b = busy("保存しています…");
  let m;
  try {
    m = isCur ? S.model : await loadProjectModel(id);
    if (!m) throw new Error("この端末に編集データがありません");
    if (m === S.model) S.editor.finishTextEdit?.();
    const res = await exportPdf(m, { level: "standard", embedEdit: true, editImages: !!S.settings.editImages, onProgress: (p, msg) => b.update(p, msg) });
    const patch = { unsaved: false, edited: false };
    if (how === "handle" || how === "saveas") {
      await writeToHandle(handle, res.bytes);
      patch.fileHandle = handle; // 別の場所に保存した場合は、次からそこに上書きする
      patch.fileKey = await contentKey(res.bytes);
    } else if (how === "drive") {
      await G.uploadPdf({ name: m.meta.name, bytes: res.bytes, fileId: driveId });
    } else {
      b.close();
      if ((await deliverFile(res.bytes, m.meta.name)) === "cancel") return false;
    }
    await patchProjectMeta(m, patch);
    toast(how === "handle" || how === "drive" ? `「${m.meta.name}」を元のファイルに上書き保存しました` : `「${m.meta.name}」を保存しました`);
    refreshUnsavedNote();
    return true;
  } catch (e) {
    console.error(e);
    toast(`保存できませんでした: ${e.message}`, { error: true });
    return false;
  } finally {
    b.close();
  }
}
/** 保存状態などを、表示中ならモデルに、閉じているファイルなら端末内の保存データに書き込む */
async function patchProjectMeta(m, patch) {
  Object.assign(m.meta, patch);
  if (m === S.model) await saveProjectNow();
  else {
    const pr = await S.store.get("projects", m.meta.projectId);
    if (pr) await S.store.put("projects", { ...pr, meta: { ...pr.meta, ...patch } });
    const r = await S.store.get("recents", m.meta.projectId);
    if (r) await S.store.put("recents", { ...r, ...patch });
    if ("edited" in patch) markEdited(m.meta.projectId, !!patch.edited);
  }
  if (patch.unsaved === false) await pruneHistory(); // 保存済みが1件増えたので、上限を超えた古い履歴を消す
}
/** 履歴の件数を整理する: 保存済みは新しい順に30件まで残して古いものから消す。未保存・開いているファイルは消さない(history.js) */
let pruning = Promise.resolve();
function pruneHistory() {
  pruning = pruning.then(pruneHistoryNow); // 重なって呼ばれても1回ずつ順に
  return pruning;
}
async function pruneHistoryNow() {
  if (!S.store) return;
  try {
    const openDocs = (await S.store.getSetting("openDocs", [])) || [];
    const keep = [...openDocs, ...S.tabs];
    if (S.model?.pages.length) keep.push(S.model.meta.projectId);
    const ids = historyToPrune(await S.store.getAll("recents"), { keep }).filter((id) => !S.win?.heldElsewhere(id));
    for (const id of ids) {
      await deleteProjectData(id);
      S.tabNames.delete(id);
    }
  } catch (e) {
    console.warn("prune history failed", e);
  }
}
S.pruneHistory = pruneHistory; // 動作確認用

/** タブを外へドラッグ → このウィンドウから外して、別ウィンドウで開く */
async function popOutDoc(id) {
  const why = popOutBlocked();
  if (why) return alertDialog(why);
  const isCur = id === S.model.meta.projectId;
  if (isCur) await saveProjectNow(); // 新しいウィンドウは端末内の保存データから開くので先に保存
  const url = `${location.pathname}?doc=${encodeURIComponent(id)}`;
  const w = window.open(url, `apdf-${id}`, sideBySideFeatures());
  if (!w) {
    showHint("ポップアップがブロックされました。アドレスバーの表示から、このサイトのポップアップを許可してください", 6000);
    return;
  }
  if (isCur) await showNeighbor(id);
  else removeTab(id);
}
/** 別ウィンドウで開けない環境なら、その理由(開ける場合は空) */
function popOutBlocked() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const phone = /iPhone|iPod|Android.+Mobile/.test(ua);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (!S.win.supported) return "このブラウザでは別ウィンドウで開けません。ブラウザを最新にしてください。";
  if (phone) return "スマートフォンでは画面を左右に並べられないため、別ウィンドウでは開けません。\n上のタブで切り替えて見比べてください。";
  if (ios && standalone) return "ホーム画面に追加したアプリでは別ウィンドウを開けません。\nSafariでこのアプリを開くと、別ウィンドウ(Safariのタブ)で開いて Split View で左右に並べられます。";
  return "";
}
/** 別ウィンドウの開閉: 閉じられたウィンドウのファイルは、このウィンドウのタブに戻す */
function remoteWindowChange({ type, ids }) {
  if (type === "held") {
    // 別ウィンドウで開いたファイルは、表示中でなければこのウィンドウのタブから外す
    const cur = S.model?.meta.projectId;
    const drop = S.tabs.filter((id) => ids.includes(id) && id !== cur);
    if (drop.length) {
      S.tabs = S.tabs.filter((id) => !drop.includes(id));
      S.win.announce();
      renderTabs();
    }
  } else if (type === "bye" && !S.popupDoc) {
    setTimeout(async () => {
      S.openDocs = (await S.store.getSetting("openDocs", [])) || [];
      for (const r of await S.store.getAll("recents")) S.tabNames.set(r.id, r.name);
      for (const id of ids) if (S.openDocs.includes(id) && !S.win.heldElsewhere(id) && S.tabNames.has(id) && !S.tabs.includes(id)) S.tabs.push(id);
      S.win.announce();
      renderTabs();
    }, 300); // 閉じたウィンドウの最後の自動保存を待つ
  }
}
async function deleteProjectData(id) {
  // 端末内のデータが一部読めない(NotFoundError など)ときも、消せるものは消して先へ進む
  const tryDo = async (what, fn) => {
    try {
      return await fn();
    } catch (e) {
      console.warn("delete project data:", what, id, e);
    }
  };
  const pr = await tryDo("read", () => S.store.get("projects", id));
  for (const src of pr?.sources || []) await tryDo("src", () => S.store.del("projects", "src:" + src.id));
  await tryDo("project", () => S.store.del("projects", id));
  await tryDo("recent", () => S.store.del("recents", id));
  untrackOpen(id);
}
async function switchDoc(id) {
  if (id === S.model.meta.projectId) return;
  const b = busy("切り替えています…");
  try {
    await saveProjectNow();
    await openProject(id);
  } catch (err) {
    toast(err.message, { error: true });
  } finally {
    b.close();
  }
}
/** 保存しないで閉じる: このファイルの端末内データ(自動保存分)を破棄して閉じる。Googleドライブに保存済みのファイルは消えない */
async function discardDoc(id) {
  const isCur = id === S.model.meta.projectId;
  const name = isCur ? S.model.meta.name : (await S.store.get("recents", id))?.name || "このファイル";
  const ok = await confirmDialog(`「${name}」を保存しないで閉じますか?\n端末内の編集内容は破棄され、履歴にも残りません。\n(Googleドライブに保存済みのファイルは消えません)`, { ok: "保存しないで閉じる", danger: true });
  if (!ok) return false;
  clearTimeout(saveTimer);
  saveTimer = 0;
  await deleteProjectData(id);
  if (isCur) await showNeighbor(id);
  else removeTab(id);
  toast("閉じました");
  return true;
}
async function openDocsDialog() {
  await saveProjectNow();
  const cur = S.model.pages.length ? S.model.meta.projectId : null;
  const recs = new Map((await S.store.getAll("recents")).map((r) => [r.id, r]));
  const ids = S.openDocs.filter((id) => recs.has(id));
  await dialog({
    title: "開いているファイル",
    width: "min(560px, 96vw)",
    body: ids.length
      ? `<div class="list">${ids.map((id) => { const r = recs.get(id); return `<div class="item"><img src="${r.thumb || "icons/icon-192.png"}" alt=""><div class="meta"><div class="name">${esc(r.name)}${id === cur ? "(表示中)" : S.win?.heldElsewhere(id) ? "(別ウィンドウ)" : ""}</div><div class="sub">${r.pages}ページ ・ ${fmtDate(r.updatedAt)}</div></div>${id === cur ? "" : `<button class="btn" data-sw="${id}">表示</button>`}<button class="btn danger icon" data-x="${id}" aria-label="保存しないで閉じる" title="保存しないで閉じる">${icon("trash", 18)}</button></div>`; }).join("")}</div><p class="note">ゴミ箱ボタンは「保存しないで閉じる」です。閉じたくないファイルは、そのままにしておけば裏に残ります。</p>`
      : '<p class="note">開いているファイルはありません。</p>',
    buttons: [{ label: "閉じる", value: true, primary: true }],
    onOpen: (d, close) => {
      d.addEventListener("click", async (e) => {
        const sw = e.target.closest("[data-sw]");
        const x = e.target.closest("[data-x]");
        if (sw) { close(true); switchDoc(sw.dataset.sw); }
        else if (x) {
          close(true);
          await discardDoc(x.dataset.x);
        }
      });
    },
  });
}

let saveTimer = 0;
let saveWarned = false;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  saveTimer = setTimeout(saveProjectNow, 1200);
}
async function saveProjectNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  const m = S.model;
  if (!m || !S.store || !m.pages.length) return;
  const thumb = S.thumbs.firstThumbDataUrl(); // 待っている間に表示が別のファイルに変わっても、このファイルの画像を使う
  try {
    const data = m.serialize();
    for (const s of data.sources) {
      if (!S.savedSrc.has(m.meta.projectId + s.id)) {
        await S.store.put("projects", { id: "src:" + s.id, bytes: s.bytes });
        S.savedSrc.add(m.meta.projectId + s.id);
      }
    }
    data.sources = data.sources.map((s) => ({ id: s.id, name: s.name }));
    await S.store.put("projects", data);
    await S.store.put("recents", { id: m.meta.projectId, name: m.meta.name, driveId: m.meta.driveId, updatedAt: Date.now(), pages: m.pages.length, thumb,
      fileKey: m.meta.fileKey || null, fileHandle: m.meta.fileHandle || null, unsaved: !!m.meta.unsaved, edited: !!m.meta.edited });
    markEdited(m.meta.projectId, !!m.meta.edited);
    // 履歴に新しく加わったときは、上限を超えた古い履歴を消す(描いている間の自動保存では毎回は調べない)
    if (!S.inHistory.has(m.meta.projectId)) {
      S.inHistory.add(m.meta.projectId);
      if (!m.meta.unsaved) pruneHistory();
    }
    S.tabNames.set(m.meta.projectId, m.meta.name);
    if (!S.popupDoc) await S.store.setSetting("lastProject", m.meta.projectId); // 別ウィンドウは「前回の続き」を書き換えない
  } catch (e) {
    console.warn("autosave failed", e);
    if (!saveWarned) {
      saveWarned = true;
      toast("端末内への自動保存に失敗しました(空き容量を確認してください)", { error: true });
    }
  }
}

async function openProject(id, { silent = false, srcBytes = null } = {}) {
  if (S.win?.heldElsewhere(id)) {
    // 同じファイルを2つのウィンドウで編集すると保存が上書きし合うので、開いているウィンドウを前に出す
    S.win.requestFocus(id);
    if (!silent) toast("このファイルは別のウィンドウで開いています");
    return false;
  }
  const m = await loadProjectModel(id, { srcBytes });
  if (!m) {
    if (!silent) toast("この端末に編集データがありません", { error: true });
    return false;
  }
  setDoc(m);
  return true;
}
/**
 * 端末内の編集データから DocModel を作る(表示はしない)。無ければ null。
 * srcBytes: 元のファイルの中身(分かっていれば)。端末内のPDF本体が読めないときに使う
 */
async function loadProjectModel(id, { srcBytes = null } = {}) {
  let data;
  try {
    data = await S.store.get("projects", id);
  } catch (e) {
    console.warn("project read failed", id, e);
    throw new Error("この端末の編集データを読み込めませんでした(ブラウザの保存データが壊れている可能性があります)。元のPDFを「PDFを開く」から開き直してください");
  }
  if (!data) return null;
  const missing = [];
  for (const s of data.sources) {
    let rec = null;
    try {
      rec = await S.store.get("projects", "src:" + s.id);
    } catch (e) {
      // Chrome/Edge は大きなデータを別ファイルに置くため、それが消えると NotFoundError になる
      console.warn("source read failed", s.id, e);
    }
    if (rec?.bytes) {
      s.bytes = rec.bytes;
      S.savedSrc.add(id + s.id);
    } else missing.push(s);
  }
  if (missing.length) await recoverSources(id, data, missing, srcBytes);
  return DocModel.restore(data, loadPdf);
}

const BROKEN_SRC = "この端末に保存していたPDF本体を読み込めませんでした。元のPDFを「PDFを開く」から開き直してください";
/**
 * 端末内のPDF本体(ソース)が読めないとき、元のファイルから読み直して、端末内に残っている編集内容を重ねる。
 * 元のファイルに当たるのは最初に取り込んだPDFだけ(後から追加したPDFは戻せない)。
 */
async function recoverSources(id, data, missing, srcBytes) {
  const s = missing[0];
  if (missing.length > 1 || s !== data.sources[0]) throw new Error(BROKEN_SRC);
  let rec = null;
  try {
    rec = await S.store.get("recents", id);
  } catch {}
  const bytes = srcBytes || (await recoverSourceBytes(rec, data.meta?.name || rec?.name || s.name));
  if (!bytes) throw new Error(BROKEN_SRC);
  const pdf = await loadPdf(bytes);
  const need = Math.max(0, ...data.pages.filter((p) => p.srcId === s.id).map((p) => p.srcIndex + 1));
  if (pdf.numPages < need) throw new Error("選んだPDFは元のファイルとページ数が違うため、編集内容を重ねられませんでした");
  // このアプリで保存したPDF(編集用データ入り)なら、PDF内の図形は隠して端末内の編集内容を表示する(二重にならない)
  const edit = await readEdit(pdf);
  if (edit && edit.pages.length === pdf.numPages) s.edit = true;
  else delete s.edit;
  s.bytes = bytes;
  try {
    // 次からは普通に開けるように、読み直したPDF本体を保存し直す
    await S.store.put("projects", { id: "src:" + s.id, bytes });
    S.savedSrc.add(id + s.id);
    await S.store.put("projects", { ...data, sources: data.sources.map(({ bytes: _b, ...x }) => x) });
  } catch (e) {
    console.warn("recovered source save failed", e);
  }
  toast("端末内のPDF本体が読めなかったため、元のPDFから読み直して編集内容を復元しました");
}
/** 元のPDFの中身を取り直す: 覚えている場所(PC) → Googleドライブ → 選んでもらう。取れなければ null */
async function recoverSourceBytes(rec, name) {
  const h = realHandle(rec?.fileHandle);
  if (h) {
    try {
      const o = { mode: "read" };
      if ((await h.queryPermission?.(o)) === "granted" || (await h.requestPermission?.(o)) === "granted") {
        return new Uint8Array(await (await h.getFile()).arrayBuffer());
      }
    } catch (e) {
      console.warn("recover from handle failed", e); // 元のファイルが移動・削除された
    }
  }
  if (rec?.driveId && G.isConfigured() && navigator.onLine) {
    try {
      return (await G.downloadFile(rec.driveId)).bytes;
    } catch (e) {
      console.warn("recover from drive failed", e);
    }
  }
  const ok = await dialog({
    title: "元のPDFを選んでください",
    body: `<p>「${esc(name)}」のPDF本体を、この端末の保存データから読み込めませんでした。書き込んだ注釈などの編集内容は残っています。</p><p class="note">元のPDFファイルを選ぶと、そのPDFに編集内容を重ねて開きます。</p>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "元のPDFを選ぶ", value: true, primary: true }],
  });
  if (!ok) return null;
  const f = await pickOnePdf();
  return f ? new Uint8Array(await f.arrayBuffer()) : null;
}
/** PDFを1つ選んでもらう(キャンセルは null) */
async function pickOnePdf() {
  if (canPickHandle()) {
    try {
      return (await pickPdfWithHandle())?.file || null;
    } catch (e) {
      console.warn("showOpenFilePicker", e);
    }
  }
  return new Promise((resolve) => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "application/pdf,.pdf";
    inp.onchange = () => resolve(inp.files?.[0] || null);
    inp.addEventListener("cancel", () => resolve(null));
    inp.click();
  });
}

async function newDocFromBytes(bytes, name, meta = {}) {
  const b = busy("PDFを読み込み中…");
  try {
    const pdf = await loadPdf(bytes);
    const m = new DocModel();
    m.meta.name = name.replace(/\s+/g, " ");
    Object.assign(m.meta, meta);
    await m.addSource({ name, bytes, pdf });
    setDoc(m);
    await saveProjectNow();
    return m;
  } catch (e) {
    toast(e.message || "PDFを開けませんでした", { error: true });
    return null;
  } finally {
    b.close();
  }
}

/** 「PDFを開く」: ファイルの場所が分かる環境(PCのChrome/Edge)では場所付きで選ぶ */
async function openPicker() {
  if (!canPickHandle()) return $("#fileOpen").click();
  let r;
  try {
    r = await pickPdfWithHandle();
  } catch (e) {
    console.warn("showOpenFilePicker", e);
    return $("#fileOpen").click(); // 選ぶ画面が使えなければ従来の選び方
  }
  // 開く途中の失敗は、選び直させずに理由を表示する(以前はここで握りつぶされ、何も起きないように見えた)
  if (r) await openLocalFileSafe(r.file, r.handle);
}
/** 端末のファイルを開く。失敗したら必ずエラーを表示する */
async function openLocalFileSafe(file, handle = null) {
  try {
    await openLocalFile(file, handle);
  } catch (e) {
    console.error("open file failed", e);
    toast(openErrorText(e), { error: true });
  }
}
const openErrorText = (e) => `ファイルを開けませんでした${e?.message ? ": " + e.message : (e?.name ? ` (${e.name})` : "")}`;

const realHandle = (h) => (typeof FileSystemFileHandle !== "undefined" && h instanceof FileSystemFileHandle ? h : null);

/**
 * 端末のファイルを開く。同じファイル(場所、分からなければ中身で判定)が既に開いていれば、
 * 新しいタブを作らずにそのタブを表示する。handle: ファイルの場所(取れた場合)
 */
async function openLocalFile(file, handle = null) {
  handle = realHandle(handle);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fileKey = await contentKey(bytes);
  let shown = false;
  try {
    shown = await showSameFile({ handle, key: fileKey, bytes });
  } catch (e) {
    // 履歴との照合・古い履歴の片づけに失敗しても、ファイルは新しく開く(端末内の保存データが壊れている場合など)
    console.warn("same-file check failed", e);
  }
  if (shown) return;
  if (/^image\//.test(file.type)) {
    const p = await prepPhoto(file);
    newDocFromImage(p, file.name.replace(/\.[^.]+$/, "") + ".pdf", { fileKey }); // 画像はPDFで上書きできないので場所は持たない(保存は別名で)
    return;
  }
  await newDocFromBytes(bytes, file.name.toLowerCase().endsWith(".pdf") ? file.name : file.name + ".pdf", { fileKey, fileHandle: handle });
}

/**
 * 開こうとしているファイルが、開いているタブ・別ウィンドウ・履歴にあれば、それを表示して true。
 * 無ければ false(新しく開く)。
 */
async function showSameFile(target) {
  if (!S.store || (!target.handle && !target.key)) return false;
  let hit = null;
  const recents = await S.store.getAll("recents");
  // 場所の比較は1件ずつ待つと遅いので、まとめて調べる(返ってこないものは filekey.js で打ち切る)
  const same = await Promise.all(recents.map((r) => isSameFile(r, target)));
  recents.forEach((r, i) => {
    if (!same[i]) return;
    if (!hit || S.tabs.includes(r.id) || S.win?.heldElsewhere(r.id)) hit = r; // 開いているものを優先
  });
  if (!hit) return false;
  if (S.tabs.includes(hit.id) || hit.id === S.model.meta.projectId) {
    await switchDoc(hit.id);
    toast(`「${hit.name}」はすでに開いています`);
    return true;
  }
  if (S.win?.heldElsewhere(hit.id)) {
    S.win.requestFocus(hit.id);
    toast("このファイルは別のウィンドウで開いています");
    return true;
  }
  // 閉じて履歴にあるファイル
  let useLocal = hit.fileKey && hit.fileKey === target.key; // 中身が前回と同じ → 履歴の編集データ(注釈を編集できる状態)で開く
  if (!useLocal && hit.unsaved) {
    // 場所は同じだが、ファイルが外で書き換えられている。未保存の編集があるので選んでもらう
    const c = await dialog({
      title: "どちらを開きますか?",
      body: `<p>「${esc(hit.name)}」には、まだ保存していない<b>編集中の内容</b>(${fmtDate(hit.updatedAt)})があります。</p><p class="note">ファイルはその後に別のアプリなどで書き換えられています。「ファイルの最新を開く」を選ぶと、編集中の内容は破棄されます。</p>`,
      buttons: [{ label: "キャンセル", value: null }, { label: "ファイルの最新を開く", value: "file" }, { label: "編集中の内容を開く", value: "local", primary: true }],
    });
    if (!c) return true;
    useLocal = c === "local";
  }
  if (useLocal) {
    const b = busy("開いています…");
    try {
      await saveProjectNow();
      // 中身が前回と同じファイルなので、端末内のPDF本体が読めなければこのファイルで補う
      if (await openProject(hit.id, { silent: true, srcBytes: hit.fileKey === target.key ? target.bytes : null })) {
        if (hit.unsaved) toast("保存していない編集中の内容で開きました");
        return true;
      }
    } catch (e) {
      // 端末内の編集データが壊れていて開けない: ファイルをそのまま開けるようにする
      console.warn("open local data failed", e);
      b.close();
      const go = await confirmDialog(`「${hit.name}」の端末内の編集データを読み込めませんでした。\nファイルをそのまま開きますか?(保存していない編集内容は戻せません)`, { ok: "ファイルを開く" });
      if (!go) return true;
    } finally {
      b.close();
    }
  }
  await deleteProjectData(hit.id); // 古い履歴は新しく開くものに置き換える
  return false;
}

async function addPdfFiles(files, atIndex) {
  const m = S.model;
  if (!m.pages.length) return openLocalFile(files[0]);
  const b = busy("ページを追加中…");
  try {
    let at = atIndex ?? m.indexOf(S.editor.curPageId) + 1;
    const before = m.snapshot();
    for (const f of files) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const pdf = await loadPdf(bytes);
      const added = await m.addSource({ name: f.name, bytes, pdf }, at);
      at += added.length;
    }
    m.commit(before);
    toast(`${files.length}個のPDFのページを追加しました`);
  } catch (e) {
    toast(e.message, { error: true });
  } finally {
    b.close();
  }
}

function newBlank(landscape = false) {
  const m = new DocModel();
  m.meta.name = "白紙.pdf";
  m.meta.unsaved = true;
  m.pages.push({ id: "p" + uid(), srcId: null, srcIndex: 0, rot: 0, baseRot: 0, w: landscape ? A4.h : A4.w, h: landscape ? A4.w : A4.h, shapes: [], scale: null });
  setDoc(m);
  saveProjectNow();
}

async function renameDoc() {
  const v = await promptDialog({ title: "ファイル名", label: "ファイル名", value: S.model.meta.name.replace(/\.pdf$/i, ""), ok: "変更" });
  if (!v || !v.trim()) return;
  S.model.meta.name = v.trim().replace(/[\\/:*?"<>|]/g, "_") + ".pdf";
  updateEmpty();
  scheduleSave();
}

/* ---------- ドラッグ&ドロップ ---------- */
// 作業画面へのドロップ: 新しいタブで開く / 左のページ一覧へのドロップ: その位置にページとして追加
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

/** ページ一覧の挿入位置。index: 挿入するページ番号(0=先頭)、y: 表示する線の画面Y */
function thumbSlot(clientY) {
  const els = [...document.querySelectorAll("#thumbs .thumb")];
  if (!els.length) return null;
  let index = els.length;
  for (let i = 0; i < els.length; i++) {
    const r = els[i].getBoundingClientRect();
    if (clientY < r.top + r.height / 2) {
      index = i;
      break;
    }
  }
  const rBefore = index > 0 ? els[index - 1].getBoundingClientRect() : null;
  const rAfter = index < els.length ? els[index].getBoundingClientRect() : null;
  const y = rBefore && rAfter ? (rBefore.bottom + rAfter.top) / 2 : rAfter ? rAfter.top - 5 : rBefore.bottom + 5;
  const ref = rAfter || rBefore;
  return { index, y, left: ref.left, width: ref.width };
}

/** ドロップしたファイルを、1つずつ新しいタブで開く */
async function openDroppedFiles(files, handles = []) {
  const ok = files.map((f, i) => ({ f, h: handles[i]?.kind === "file" ? handles[i] : null })).filter(({ f }) => isPdf(f) || /^image\//.test(f.type));
  if (!ok.length) return toast("PDFファイルをドロップしてください", { error: true });
  for (const { f, h } of ok) {
    try {
      await openLocalFile(f, h);
    } catch (e) {
      console.error("open dropped file failed", e);
      toast(openErrorText(e), { error: true });
    }
  }
}

/* =========================================================
 * クリップボードの画像を貼り付け(PCの Print Screen / Win+Shift+S など)
 * ======================================================= */
function wirePaste() {
  document.addEventListener("paste", (e) => {
    const t = e.target;
    const tag = (t?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || t?.isContentEditable) return;
    if (document.querySelector("dialog[open]")) return;
    const dt = e.clipboardData;
    if (!dt) return;
    const file = [...(dt.items || [])].find((it) => it.kind === "file" && /^image\//.test(it.type))?.getAsFile() || [...(dt.files || [])].find((f) => /^image\//.test(f.type));
    if (!file) return; // 画像でなければ何もしない(図形のコピー&ペーストなど他の動きを邪魔しない)
    e.preventDefault();
    pasteImageBlob(file);
  });
}

/** メニューから: クリップボードを読んで画像があれば貼り付ける */
async function pasteFromClipboard() {
  if (!navigator.clipboard?.read) return alertDialog("このブラウザではメニューからの貼り付けに対応していません。Ctrl+V(Macは⌘V)で貼り付けてください。");
  let blob = null;
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((ty) => /^image\//.test(ty));
      if (type) {
        blob = await item.getType(type);
        break;
      }
    }
  } catch (err) {
    return alertDialog("クリップボードを読み取れませんでした。ブラウザの許可を確認するか、Ctrl+V(Macは⌘V)で貼り付けてください。");
  }
  if (!blob) return toast("クリップボードに画像がありません");
  pasteImageBlob(blob);
}

async function pasteImageBlob(blob) {
  let r;
  try {
    const url = await fileToDataUrl(blob);
    r = await downscaleToDataUrl(url, 2400, 0.92);
  } catch (err) {
    return toast("画像を読み込めませんでした");
  }
  const p = { url: r.url, aspect: r.w / r.h };
  if (!S.model.pages.length) {
    newDocFromImage(p, "スクリーンショット.pdf");
    return toast("貼り付けた画像から新しい書類を作りました");
  }
  const imgId = S.model.addImage(p.url);
  S.editor.placePastedImage(imgId, p.aspect, r.w, r.h);
  toast("画像を貼り付けました。ドラッグで移動、角で拡大縮小できます");
}

function wireDrop() {
  const v = $("#viewer");
  const th = $("#thumbs");
  const line = document.createElement("div");
  line.className = "drop-line";
  line.hidden = true;
  document.body.appendChild(line);
  const hideLine = () => (line.hidden = true);

  // ファイルを持ってきたら、ページを追加できるようにページ一覧を出しておく
  document.addEventListener("dragenter", (e) => {
    if (!hasFiles(e) || !S.model.pages.length || !th.hidden) return;
    th.hidden = false;
    $("#btnPages").classList.add("on");
    S.thumbs.refresh(true);
  });

  ["dragenter", "dragover"].forEach((t) => v.addEventListener(t, (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    v.classList.add("drop");
  }));
  v.addEventListener("dragleave", (e) => {
    if (e.target === v || !v.contains(e.relatedTarget)) v.classList.remove("drop");
  });
  v.addEventListener("drop", async (e) => {
    v.classList.remove("drop");
    const f = [...(e.dataTransfer?.files || [])];
    if (!f.length) return;
    // ファイルの場所(重複して開かない判定用)。イベント中に取り出す必要がある(Chrome/Edge のみ)
    const hs = [...(e.dataTransfer.items || [])].filter((i) => i.kind === "file").map((i) => i.getAsFileSystemHandle?.()?.catch(() => null) ?? null);
    e.preventDefault();
    await openDroppedFiles(f, hs.length === f.length ? await Promise.all(hs) : []);
  });

  ["dragenter", "dragover"].forEach((t) => th.addEventListener(t, (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation(); // ページ並べ替え用の処理には渡さない
    const slot = S.model.pages.length ? thumbSlot(e.clientY) : null;
    th.classList.toggle("drop", !slot);
    if (slot) {
      Object.assign(line.style, { top: `${slot.y - 2}px`, left: `${slot.left}px`, width: `${slot.width}px` });
      line.hidden = false;
    } else hideLine();
  }, true));
  th.addEventListener("dragleave", (e) => {
    if (e.target === th || !th.contains(e.relatedTarget)) {
      th.classList.remove("drop");
      hideLine();
    }
  });
  th.addEventListener("drop", async (e) => {
    th.classList.remove("drop");
    hideLine();
    const f = [...(e.dataTransfer?.files || [])];
    if (!f.length) return;
    e.preventDefault();
    e.stopPropagation();
    const pdfs = f.filter(isPdf);
    if (!pdfs.length) return toast("ページとして追加できるのはPDFファイルです", { error: true });
    const slot = thumbSlot(e.clientY);
    await addPdfFiles(pdfs, slot ? slot.index : undefined);
  }, true);
  document.addEventListener("dragend", hideLine);
}

/* 「移動」ツール: マウスのドラッグでスクロール */
function panStart(e) {
  if (S.editor.tool !== "hand" || e.pointerType === "touch" || e.button !== 0) return;
  const v = $("#viewer");
  const x0 = e.clientX, y0 = e.clientY, sl = v.scrollLeft, st = v.scrollTop;
  v.style.cursor = "grabbing";
  const mv = (ev) => {
    v.scrollLeft = sl - (ev.clientX - x0);
    v.scrollTop = st - (ev.clientY - y0);
  };
  const up = () => {
    v.style.cursor = "";
    window.removeEventListener("pointermove", mv);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", mv);
  window.addEventListener("pointerup", up);
}

/* =========================================================
 * メニュー
 * ======================================================= */
function fileMenu(anchor) {
  showMenu(anchor, [
    { label: "PDFを開く(この端末)", icon: "folder", onClick: openPicker },
    { label: "Googleドライブから開く", icon: "drive", onClick: openFromDrive },
    { label: "履歴から開く", icon: "history", onClick: openHistory },
    { label: `開いているファイル(${Math.max(S.openDocs.length, S.model.pages.length ? 1 : 0)})…`, icon: "folder", onClick: openDocsDialog },
    { label: "別ウィンドウで開く(並べて表示)", icon: "pages", onClick: () => popOutDoc(S.model.meta.projectId), disabled: !S.model.pages.length },
    { label: "すべて閉じる(履歴へ)", icon: "history", onClick: closeAll, disabled: !S.tabs.length && !S.model.pages.length },
    { label: "保存しないで閉じる", icon: "trash", onClick: () => discardDoc(S.model.meta.projectId), disabled: !S.model.pages.length },
    { sep: true },
    { label: "白紙から新規作成", icon: "blank", onClick: () => newBlank() },
    { label: "写真・スキャンから新規作成", icon: "camera", onClick: () => capturePhoto().then((p) => p && newDocFromImage(p)) },
    { label: "別のPDFのページを追加", icon: "plus", onClick: () => $("#fileAdd").click(), disabled: !S.model.pages.length },
    { sep: true },
    { label: "印影の登録・管理", icon: "stamp", onClick: manageStamps },
    { label: "ホーム画面に追加(インストール)", icon: "download", onClick: installHelp },
  ]);
}

function saveMenu(anchor) {
  const has = S.model.pages.length > 0;
  showMenu(anchor, [
    { label: saveOriginalLabel(S.model.meta), icon: "download", onClick: () => saveOriginal(S.model.meta.projectId), disabled: !has },
    { label: "別名で保存(保存先を選ぶ)…", icon: "download", onClick: saveAs, disabled: !has },
    { label: S.model.meta.driveId ? "Googleドライブに保存(上書き/別名)" : "Googleドライブに保存", icon: "drive", onClick: saveToDrive, disabled: !has },
    { label: "PDFを端末に保存(最適化)", icon: "download", onClick: downloadPdf, disabled: !has },
    { label: "DXFで書き出す(描いた図形・CAD用)", icon: "download", onClick: exportDxf, disabled: !has },
    { label: "画像・SVGで書き出す(ページ単位)", icon: "download", onClick: exportPageImage, disabled: !has },
    { label: "Gmailでメール送信", icon: "mail", onClick: mailPdf, disabled: !has },
    { label: isIOSLike() ? "印刷…" : "印刷…(Ctrl+P)", icon: "print", onClick: printDoc, disabled: !has },
    { sep: true },
    { label: "ファイル名を変更", icon: "text", onClick: renameDoc, disabled: !has },
  ], { align: "right" });
}

function userMenu(anchor) {
  showMenu(anchor, [
    { header: `ログイン中: ${auth.currentProfile()?.displayName ? auth.currentProfile().displayName + " (" + S.user + ")" : S.user}` },
    { label: "設定", icon: "settings", onClick: openSettings },
    { label: "マニュアルをダウンロード(PDF)", icon: "download", onClick: downloadManual },
    { label: "履歴", icon: "history", onClick: openHistory },
    { label: "使い方・ホーム画面に追加", icon: "info", onClick: installHelp },
    ...(auth.isAdmin() ? [{ label: "再設定コードの発行(管理者)", icon: "settings", onClick: issueResetDialog }] : []),
    { sep: true },
    { label: "ログアウト", icon: "logout", onClick: async () => {
      await saveProjectNow();
      auth.logout();
      reloadApp();
    } },
  ], { align: "right" });
}

function addPageMenu(anchor) {
  showMenu(anchor, [
    { label: "白紙ページ(A4縦)", icon: "blank", onClick: () => S.model.insertBlank(S.model.indexOf(S.editor.curPageId) + 1) },
    { label: "白紙ページ(A4横)", icon: "blank", onClick: () => S.model.insertBlank(S.model.indexOf(S.editor.curPageId) + 1, { w: A4.h, h: A4.w }) },
    { label: "別のPDFから追加", icon: "folder", onClick: () => $("#fileAdd").click() },
    { label: "写真を新規ページに(カメラ)", icon: "camera", onClick: () => addPhotoPage("camera") },
    { label: "画像ファイルを新規ページに", icon: "image", onClick: () => addPhotoPage("file") },
  ]);
}

/* =========================================================
 * 写真・カメラ
 * ======================================================= */
async function prepPhoto(file) {
  const url = await fileToDataUrl(file);
  const r = await downscaleToDataUrl(url, 2400, 0.86);
  return { url: r.url, aspect: r.w / r.h };
}

function pickFile(inputId) {
  return new Promise((res) => {
    const input = $(inputId);
    const done = (e) => {
      input.removeEventListener("change", done);
      const f = e.target.files[0];
      e.target.value = "";
      res(f || null);
    };
    input.addEventListener("change", done);
    input.click();
  });
}

/** カメラ(スマホはOSのカメラ、PCはWebカメラ)で撮影 → { url, aspect } */
async function capturePhoto() {
  if (matchMedia("(pointer: coarse)").matches || !navigator.mediaDevices?.getUserMedia) {
    const f = await pickFile("#fileCamera");
    return f ? prepPhoto(f) : null;
  }
  return cameraDialog();
}

async function cameraDialog() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 2560 }, height: { ideal: 1440 } } });
  } catch {
    toast("カメラを使えませんでした。画像ファイルを選んでください", { error: true });
    const f = await pickFile("#fileImage");
    return f ? prepPhoto(f) : null;
  }
  let shot = null;
  await dialog({
    title: "カメラで撮影",
    width: "min(720px, 96vw)",
    body: `<video id="camV" autoplay playsinline muted style="width:100%;max-height:60dvh;background:#000;border-radius:10px"></video>`,
    buttons: [
      { label: "キャンセル", value: null },
      { label: "撮影", value: true, primary: true, action: (d) => {
        const v = d.querySelector("#camV");
        if (!v.videoWidth) return false;
        const c = document.createElement("canvas");
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        c.getContext("2d").drawImage(v, 0, 0);
        shot = c.toDataURL("image/jpeg", 0.9);
        return true;
      } },
    ],
    onOpen: (d) => {
      d.querySelector("#camV").srcObject = stream;
    },
  });
  stream.getTracks().forEach((t) => t.stop());
  if (!shot) return null;
  const r = await downscaleToDataUrl(shot, 2400, 0.86);
  return { url: r.url, aspect: r.w / r.h };
}

function photoMenu(anchor) {
  const has = S.model.pages.length > 0;
  showMenu(anchor, [
    { header: "現在のページに挿入(この上に手書き・図形で書き込めます)" },
    { label: "カメラで撮影して挿入", icon: "camera", onClick: () => insertPhoto("camera"), disabled: !has },
    { label: "画像ファイルを挿入", icon: "image", onClick: () => insertPhoto("file"), disabled: !has },
    { label: "クリップボードの画像を貼り付け(Ctrl+V)", icon: "image", onClick: pasteFromClipboard, disabled: !has },
    { header: "新しいページとして追加" },
    { label: "カメラで撮影してページ追加", icon: "camera", onClick: () => addPhotoPage("camera") },
    { label: "画像ファイルをページ追加", icon: "image", onClick: () => addPhotoPage("file") },
  ]);
}

async function getPhoto(src) {
  if (src === "camera") return capturePhoto();
  const f = await pickFile("#fileImage");
  return f ? prepPhoto(f) : null;
}

async function insertPhoto(src) {
  const p = await getPhoto(src);
  if (!p) return;
  const imgId = S.model.addImage(p.url);
  S.editor.placeImageCentered(S.editor.curPageId, imgId, p.aspect, 0.8);
  toast("写真を挿入しました。ペンや図形ツールで上から書き込めます");
}

function imagePage(aspect) {
  // 写真の縦横に合わせてA4縦/横を選ぶ
  const landscape = aspect > 1.15;
  return { w: landscape ? A4.h : A4.w, h: landscape ? A4.w : A4.h };
}

function photoPageShape(m, page, p) {
  const imgId = m.addImage(p.url);
  const margin = 0;
  let w = page.w - margin * 2;
  let h = w / p.aspect;
  if (h > page.h - margin * 2) {
    h = page.h - margin * 2;
    w = h * p.aspect;
  }
  const x = (page.w - w) / 2;
  const y = (page.h - h) / 2;
  return { id: "h" + uid(), type: "image", kind: "photo", imgId, aspect: p.aspect, pts: [[x, y], [x + w, y + h]], style: {} };
}

async function addPhotoPage(src) {
  const p = await getPhoto(src);
  if (!p) return;
  const m = S.model;
  if (!m.pages.length) return newDocFromImage(p);
  const sz = imagePage(p.aspect);
  const before = m.snapshot();
  const page = { id: "p" + uid(), srcId: null, srcIndex: 0, rot: 0, baseRot: 0, w: sz.w, h: sz.h, shapes: [], scale: null };
  page.shapes.push(photoPageShape(m, page, p));
  m.pages.splice(m.indexOf(S.editor.curPageId) + 1, 0, page);
  m.commit(before);
  S.editor.scrollToPage(page.id);
  toast("写真をページに追加しました");
}

function newDocFromImage(p, name = "写真.pdf", meta = {}) {
  const m = new DocModel();
  m.meta.name = name;
  m.meta.unsaved = true; // まだどこにも保存していない
  Object.assign(m.meta, meta);
  const sz = imagePage(p.aspect);
  const page = { id: "p" + uid(), srcId: null, srcIndex: 0, rot: 0, baseRot: 0, w: sz.w, h: sz.h, shapes: [], scale: null };
  page.shapes.push(photoPageShape(m, page, p));
  m.pages.push(page);
  setDoc(m);
  saveProjectNow();
  return m;
}

/* =========================================================
 * 署名・印影
 * ======================================================= */
async function loadSigs() {
  return (await S.store.getAll("sigs")).sort((a, b) => b.createdAt - a.createdAt);
}

async function signRequest({ pageId, rect }) {
  const saved = await loadSigs();
  let pad;
  let result = null;
  let chosen = null;
  const ok = await dialog({
    title: "署名",
    width: "min(840px, 96vw)",
    body: `<canvas class="pad" id="sigPad"></canvas>
      <div class="field"><div class="row"><span>色</span>${["#111827", "#1d4ed8", "#b91c1c"].map((c, i) => `<button type="button" class="sw${i ? "" : " on"}" data-c="${c}" style="background:${c}"></button>`).join("")}
      <span style="margin-left:8px">太さ</span><input type="range" id="sigW" min="1.5" max="8" step="0.5" value="3.5"></div></div>
      <div class="row" style="display:flex;gap:8px"><button type="button" class="btn" id="sigUndo">1つ戻す</button><button type="button" class="btn" id="sigClear">消去</button>
      <label class="check" style="margin-left:auto;display:flex;gap:6px;align-items:center"><input type="checkbox" id="sigSave" checked> この署名を保存</label></div>
      ${saved.length ? `<div class="field">保存した署名(タップで使用)<div class="stamp-tray" id="sigSaved">${saved.map((s) => `<button type="button" class="st" data-id="${s.id}"><img src="${s.url}" alt=""></button>`).join("")}</div></div>` : ""}
      <p class="note">枠内に指・ペン・マウスで署名してください。署名は「選択」ツールで移動・拡大縮小できます。</p>`,
    buttons: [
      { label: "キャンセル", value: null },
      { label: "署名を入れる", value: true, primary: true, action: (d) => {
        if (chosen) return true;
        if (pad.isEmpty()) {
          toast("署名を書いてください", { error: true });
          return false;
        }
        result = pad.toResult();
        if (d.querySelector("#sigSave").checked && result) S.store.put("sigs", { id: uid(), url: result.url, aspect: result.aspect, createdAt: Date.now() });
        return true;
      } },
    ],
    onOpen: (d) => {
      pad = createPad(d.querySelector("#sigPad"), { color: "#111827", width: 3.5 });
      d.querySelectorAll(".sw").forEach((b) => (b.onclick = () => {
        d.querySelectorAll(".sw").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        pad.setColor(b.dataset.c);
      }));
      d.querySelector("#sigW").oninput = (e) => pad.setWidth(+e.target.value);
      d.querySelector("#sigUndo").onclick = () => pad.undo();
      d.querySelector("#sigClear").onclick = () => pad.clear();
      d.querySelector("#sigSaved")?.addEventListener("click", (e) => {
        const b = e.target.closest(".st");
        if (!b) return;
        chosen = saved.find((s) => s.id === b.dataset.id);
        d.querySelector(".foot .btn.primary").click();
      });
    },
  });
  if (ok !== true) return;
  const r = chosen ? { url: chosen.url, aspect: chosen.aspect } : result;
  if (!r) return;
  const imgId = S.model.addImage(r.url);
  S.editor.placeImageInRect(pageId, imgId, r.aspect, rect, "signature");
}

async function getStamps() {
  const list = (await S.store.getAll("stamps")).sort((a, b) => a.createdAt - b.createdAt);
  return list.map((s) => ({ ...s, imgId: "st_" + s.id }));
}

const MM = 72 / 25.4; // 1mm = 2.835pt
const stampWidthPt = (s) => s.wPt || 64;

function pickStamp(s) {
  if (!S.model.images.has(s.imgId)) S.model.images.set(s.imgId, s.url);
  S.editor.setPendingStamp({ imgId: s.imgId, aspect: s.aspect, w: stampWidthPt(s), id: s.id });
  S.editor.setTool("stamp");
}

/** 印影の「押す大きさ」を保存し、選択中の印影にも反映する */
async function setStampWidth(id, wPt) {
  const s = (await S.store.getAll("stamps")).find((x) => x.id === id);
  if (!s) return;
  await S.store.put("stamps", { ...s, wPt });
  if (S.editor.pendingStamp?.id === id) S.editor.pendingStamp.w = wPt;
}

async function enterStampTool() {
  const stamps = await getStamps();
  if (!stamps.length) return manageStamps();
  const cur = S.editor.pendingStamp ? stamps.find((s) => s.imgId === S.editor.pendingStamp.imgId) : null;
  pickStamp(cur || stamps[0]);
}

/** 印影の登録・管理(写真から作成/文字から作成/手書き) */
async function manageStamps() {
  const render = async (d) => {
    const stamps = await getStamps();
    d.querySelector("#stList").innerHTML = stamps.length
      ? stamps.map((s) => `<div class="item"><img src="${s.url}" alt=""><div class="meta"><div class="name">${esc(s.name)}</div><div class="sub">${fmtDate(s.createdAt)}</div><label class="sub" style="display:flex;gap:4px;align-items:center">押す大きさ 幅<input type="number" data-w="${s.id}" min="3" max="200" step="0.5" value="${+(stampWidthPt(s) / MM).toFixed(1)}" style="width:64px;height:30px"> mm</label></div><button class="btn" data-use="${s.id}">使う</button><button class="btn danger icon" data-del="${s.id}" aria-label="削除">${icon("trash", 18)}</button></div>`).join("")
      : '<p class="note">まだ印影が登録されていません。下の方法で登録してください。</p>';
  };
  await dialog({
    title: "印影の登録・管理",
    body: `<div class="list" id="stList"></div>
      <div class="field"><b style="color:var(--ink)">新しい印影を登録</b></div>
      <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="stPhoto">${icon("camera", 18)}写真から作成</button>
        <button class="btn" id="stFile">${icon("image", 18)}画像ファイルから</button>
        <button class="btn" id="stText">${icon("text", 18)}名前から作成</button>
        <button class="btn" id="stDraw">${icon("pen", 18)}手書きで作成</button></div>
      <p class="note">白い紙に押した印影を明るい場所で撮影すると、背景が自動で透明になります。</p>`,
    buttons: [{ label: "閉じる", value: true, primary: true }],
    onOpen: async (d, close) => {
      await render(d);
      const save = async (url, name) => {
        const img = await loadImage(url);
        await S.store.put("stamps", { id: uid(), name, url, aspect: img.naturalWidth / img.naturalHeight, wPt: Math.round(18 * MM * 100) / 100, createdAt: Date.now() }); // 既定は幅18mm(後から変更可)
        await render(d);
        S.props.refresh();
        toast("印影を登録しました");
      };
      d.querySelector("#stList").addEventListener("change", async (e) => {
        const inp = e.target.closest("[data-w]");
        if (!inp) return;
        const mm = Math.min(200, Math.max(3, Number(inp.value) || 0));
        if (!mm) return;
        await setStampWidth(inp.dataset.w, mm * MM);
        inp.value = +mm.toFixed(1);
        toast(`この印影は幅 ${+mm.toFixed(1)}mm で押されます`);
      });
      d.querySelector("#stList").addEventListener("click", async (e) => {
        const use = e.target.closest("[data-use]");
        const del = e.target.closest("[data-del]");
        if (use) {
          const s = (await getStamps()).find((x) => x.id === use.dataset.use);
          close(true);
          if (s) pickStamp(s);
        } else if (del && (await confirmDialog("この印影を削除しますか?", { ok: "削除", danger: true }))) {
          await S.store.del("stamps", del.dataset.del);
          await render(d);
        }
      });
      const fromImage = async (file) => {
        if (!file) return;
        try {
          const src = await fileToDataUrl(file);
          const url = await stampPreviewDialog(src);
          if (url) await save(url, "印影 " + fmtDate(Date.now()));
        } catch (err) {
          toast(err.message, { error: true });
        }
      };
      d.querySelector("#stPhoto").onclick = async () => fromImage(await pickFile("#fileStampCamera"));
      d.querySelector("#stFile").onclick = async () => fromImage(await pickFile("#fileStamp"));
      d.querySelector("#stText").onclick = async () => {
        const url = await hankoTextDialog();
        if (url) await save(url.url, url.name);
      };
      d.querySelector("#stDraw").onclick = async () => {
        const r = await drawStampDialog();
        if (r) await save(r, "手書き印影");
      };
    },
  });
}

async function stampPreviewDialog(src) {
  let url = null;
  let th = 190;
  let color = "#d9261c";
  const regen = async (d) => {
    try {
      url = await stampFromImage(src, { threshold: th, recolor: color === "orig" ? null : color });
      d.querySelector("#spImg").src = url;
      d.querySelector("#spMsg").textContent = "";
    } catch (e) {
      url = null;
      d.querySelector("#spImg").removeAttribute("src");
      d.querySelector("#spMsg").textContent = e.message;
    }
  };
  const r = await dialog({
    title: "印影の確認",
    body: `<div style="background:repeating-conic-gradient(#e5e7eb 0 25%,#fff 0 50%) 0 0/16px 16px;border-radius:10px;display:grid;place-items:center;min-height:160px"><img id="spImg" alt="" style="max-width:100%;max-height:220px"></div>
      <p class="msg" id="spMsg"></p>
      <label class="field">背景を消す強さ<input type="range" id="spTh" min="80" max="240" value="190"></label>
      <div class="field"><div class="row"><span>色</span><button type="button" class="sw on" data-c="#d9261c" style="background:#d9261c"></button><button type="button" class="sw" data-c="#1d4ed8" style="background:#1d4ed8"></button><button type="button" class="sw" data-c="#111827" style="background:#111827"></button><button type="button" class="btn" data-c="orig" style="min-height:28px">元の色</button></div></div>`,
    buttons: [{ label: "やめる", value: null }, { label: "この印影を登録", value: true, primary: true, action: () => !!url }],
    onOpen: (d) => {
      regen(d);
      d.querySelector("#spTh").oninput = (e) => ((th = +e.target.value), regen(d));
      d.querySelectorAll("[data-c]").forEach((b) => (b.onclick = () => {
        d.querySelectorAll(".sw").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        color = b.dataset.c;
        regen(d);
      }));
    },
  });
  return r === true ? url : null;
}

async function hankoTextDialog() {
  let url = "";
  let name = "";
  let color = "#d9261c";
  const r = await dialog({
    title: "名前から印影を作成",
    body: `<label class="field">名前(最大4文字)<input type="text" id="hkText" maxlength="4" placeholder="例: 山田"></label>
      <div style="display:grid;place-items:center;background:#fff;border:1px solid var(--line);border-radius:10px;min-height:140px"><img id="hkImg" alt="" style="width:120px;height:120px"></div>
      <div class="field"><div class="row"><span>色</span><button type="button" class="sw on" data-c="#d9261c" style="background:#d9261c"></button><button type="button" class="sw" data-c="#b91c1c" style="background:#b91c1c"></button><button type="button" class="sw" data-c="#1d4ed8" style="background:#1d4ed8"></button></div></div>`,
    buttons: [{ label: "やめる", value: null }, { label: "登録", value: true, primary: true, action: () => !!url }],
    onOpen: (d) => {
      const upd = () => {
        const t = d.querySelector("#hkText").value.trim();
        name = t;
        url = t ? makeHankoDataUrl(t, color) : "";
        if (url) d.querySelector("#hkImg").src = url;
        else d.querySelector("#hkImg").removeAttribute("src");
      };
      d.querySelector("#hkText").oninput = upd;
      d.querySelectorAll(".sw").forEach((b) => (b.onclick = () => {
        d.querySelectorAll(".sw").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        color = b.dataset.c;
        upd();
      }));
      setTimeout(() => d.querySelector("#hkText").focus(), 30);
    },
  });
  return r === true ? { url, name: name + "(印)" } : null;
}

async function drawStampDialog() {
  let pad;
  let out = null;
  const r = await dialog({
    title: "手書きで印影を作成",
    body: `<canvas class="pad stamp" id="dsPad"></canvas>
      <div class="row" style="display:flex;gap:8px"><button type="button" class="btn" id="dsUndo">1つ戻す</button><button type="button" class="btn" id="dsClear">消去</button></div>`,
    buttons: [{ label: "やめる", value: null }, { label: "登録", value: true, primary: true, action: () => {
      if (pad.isEmpty()) return false;
      out = pad.toResult()?.url;
      return !!out;
    } }],
    onOpen: (d) => {
      pad = createPad(d.querySelector("#dsPad"), { color: "#d9261c", width: 4 });
      d.querySelector("#dsUndo").onclick = () => pad.undo();
      d.querySelector("#dsClear").onclick = () => pad.clear();
    },
  });
  return r === true ? out : null;
}

/* =========================================================
 * 寸法・縮尺
 * ======================================================= */
async function dimRequest({ create, length, scale }) {
  const suggest = scale ? formatLength(length / scale.ptsPerUnit, scale.unit).replace(/\s?(mm|cm|m)$/, "") : "";
  const v = await promptDialog({
    title: "寸法の数値を入力",
    label: "寸法(任意の数字・文字)",
    value: suggest,
    placeholder: "例: 3600",
    inputmode: "decimal",
    switchable: true,
    ok: "入力",
    note: scale ? "縮尺から計算した値を初期表示しています。自由に書き換えられます。" : "縮尺を設定していなくても、好きな数字を入力できます。",
  });
  if (v == null) return;
  create(v.trim());
}

async function dimEdit({ shape }) {
  const v = await promptDialog({ title: "寸法の文字を編集", label: "寸法", value: shape.text || "", inputmode: "decimal", switchable: true, ok: "変更" });
  if (v == null) return;
  S.editor.setSelection({ pageId: S.editor.model.findShape(shape.id).page.id, shapeId: shape.id });
  S.editor.updateSelected((s) => (s.text = v.trim()));
}

async function calibRequest({ pageId, p0, p1, length }) {
  let real = 0;
  let unit = "mm";
  let all = false;
  const ok = await dialog({
    title: "縮尺の設定",
    body: `<p>指定した2点の<b>実際の長さ</b>を入力してください。この長さを基準に、他の2点間の長さを計測できます。</p>
      <div class="field"><div class="row"><input type="number" id="clVal" inputmode="decimal" min="0" step="any" placeholder="例: 3600" style="flex:1;height:42px;font-size:18px"><select id="clUnit" style="height:42px;width:90px"><option>mm</option><option>cm</option><option>m</option></select></div></div>
      <label class="check" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="clAll"> 全ページに同じ縮尺を適用</label>
      <p class="note">図面上のこの2点の長さ: ${length.toFixed(1)} pt</p>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "設定", value: true, primary: true, action: (d) => {
      real = parseFloat(d.querySelector("#clVal").value);
      unit = d.querySelector("#clUnit").value;
      all = d.querySelector("#clAll").checked;
      if (!(real > 0)) {
        toast("0より大きい数字を入力してください", { error: true });
        return false;
      }
      return true;
    } }],
    onOpen: (d) => setTimeout(() => d.querySelector("#clVal").focus(), 30),
  });
  if (ok !== true) return;
  const sc = makeScale(p0, p1, real, unit);
  const m = S.model;
  const page = m.page(pageId);
  m.mutate(() => {
    page.scale = sc;
    if (all) m.pages.forEach((p) => (p.scale = { ...sc }));
    page.shapes.push({ id: "h" + uid(), type: "dim", calib: true, pts: [p0, p1], off: 24, size: S.editor.dimSize, text: `${real}${unit}(基準)`, style: { color: "#2563eb", width: 1.5, dash: false } });
  });
  toast("縮尺を設定しました。「計測」ツールで他の2点の長さを測れます");
  S.editor.setTool("measure");
}

/** 用紙サイズと縮尺(1/〇〇)を数値で入力して、ページの縮尺を設定する */
async function scalePresetDialog({ pageId }) {
  const m = S.model;
  const page = m.page(pageId);
  if (!page) return;
  const cur = page.scale || null;
  const guessed = cur?.paper ? PAPERS.find((p) => p.id === cur.paper) : guessPaper(page.w, page.h);
  const den0 = cur?.denom || 100;
  let result = null;
  const ok = await dialog({
    title: "用紙と縮尺で設定",
    body: `<p class="note">このページが何の用紙に、どの縮尺で作られた図面かを入力します。図面の実寸(mm)で寸法を入れたり、長さを計測できます。</p>
      <label class="field">用紙サイズ<select id="spPaper" style="height:42px"><option value="">PDFのページの大きさのまま</option>${PAPERS.map((p) => `<option value="${p.id}"${guessed?.id === p.id ? " selected" : ""}>${p.label}(${p.long}×${p.short}mm)</option>`).join("")}</select></label>
      <label class="field">縮尺 1 /<div class="row"><input type="number" id="spDen" inputmode="decimal" min="1" step="any" value="${den0}" style="flex:1;height:42px;font-size:18px"></div></label>
      <div class="actions" style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0">${[20, 50, 100, 200, 500].map((n) => `<button type="button" class="btn" data-den="${n}" style="min-height:32px;padding:0 10px">1/${n}</button>`).join("")}</div>
      <label class="check" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="spAll"> 全ページに同じ用紙・縮尺を適用</label>
      <p class="note" id="spInfo"></p>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "設定", value: true, primary: true, action: (d) => {
      const den = parseFloat(d.querySelector("#spDen").value);
      if (!(den > 0)) {
        toast("縮尺は0より大きい数字を入力してください", { error: true });
        return false;
      }
      result = { paper: PAPERS.find((p) => p.id === d.querySelector("#spPaper").value) || null, den, all: d.querySelector("#spAll").checked };
      return true;
    } }],
    onOpen: (d) => {
      const info = () => {
        const den = parseFloat(d.querySelector("#spDen").value);
        const paper = PAPERS.find((p) => p.id === d.querySelector("#spPaper").value) || null;
        const sc = scaleFromPaper(page.w, page.h, paper, den);
        d.querySelector("#spInfo").textContent = sc
          ? `このページの実寸: 約 ${Math.round(page.w / sc.ptsPerUnit).toLocaleString()} × ${Math.round(page.h / sc.ptsPerUnit).toLocaleString()} mm(用紙上の1mm = 実寸${den}mm)`
          : "";
      };
      d.addEventListener("input", info);
      d.addEventListener("change", info);
      d.querySelectorAll("[data-den]").forEach((b) => b.addEventListener("click", () => { d.querySelector("#spDen").value = b.dataset.den; info(); }));
      info();
      setTimeout(() => d.querySelector("#spDen").select(), 30);
    },
  });
  if (ok !== true || !result) return;
  m.mutate(() => {
    for (const p of result.all ? m.pages : [page]) p.scale = scaleFromPaper(p.w, p.h, result.paper, result.den);
  });
  toast(`縮尺を ${result.paper ? result.paper.label + " " : ""}1/${result.den} に設定しました`);
}

/* =========================================================
 * 書き出し(最適化)・端末保存
 * ======================================================= */
async function askExport({ title, ok = "作成", nameField = true, extraHtml = "", extraRead, onOpen }) {
  let out = null;
  const lv = S.settings.level;
  const r = await dialog({
    title,
    body: `${nameField ? `<label class="field">ファイル名<input type="text" id="exName" value="${esc(S.model.meta.name.replace(/\.pdf$/i, ""))}"></label>` : ""}
      ${extraHtml}
      <div class="field">ファイルサイズの最適化</div>
      <div class="opts">${Object.entries(LEVELS).map(([k, v]) => `<label class="opt"><input type="radio" name="exLv" value="${k}"${k === lv ? " checked" : ""}><div><b>${v.label}</b><span>${{
        standard: "元のPDFの内容を保ち、挿入した写真だけを適度に圧縮します。",
        small: "写真を強めに圧縮。通常はこれで十分軽くなります。",
        tiny: "全ページを画像にして最も軽くします。文字の選択・検索はできなくなります。",
      }[k]}</span></div></label>`).join("")}</div>`,
    buttons: [{ label: "キャンセル", value: null }, { label: ok, value: true, primary: true, action: (d) => {
      const name = nameField ? d.querySelector("#exName").value.trim() : S.model.meta.name;
      if (nameField && !name) {
        toast("ファイル名を入力してください", { error: true });
        return false;
      }
      out = { name: nameField ? name.replace(/[\\/:*?"<>|]/g, "_").replace(/\.pdf$/i, "") + ".pdf" : name, level: d.querySelector('input[name="exLv"]:checked').value, extra: extraRead?.(d) };
      return true;
    } }],
    onOpen,
  });
  if (r !== true) return null;
  S.settings.level = out.level;
  S.store.setSetting("settings", S.settings);
  return out;
}

async function runExport(level, opts = {}) {
  const b = busy("PDFを作成中…");
  try {
    S.editor.finishTextEdit?.();
    return await exportPdf(S.model, { level, ...opts, onProgress: (p, m) => b.update(p, m) });
  } catch (e) {
    console.error(e);
    toast(`PDFの作成に失敗しました: ${e.message}`, { error: true });
    return null;
  } finally {
    b.close();
  }
}

async function deliverFile(bytes, name, type = "application/pdf") {
  const file = new File([bytes], name, { type });
  const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent) || matchMedia("(pointer: coarse)").matches;
  if (mobile && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return "shared";
    } catch (e) {
      if (e?.name === "AbortError") return "cancel";
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "download";
}

const PDF_TYPES = [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }];
const SAVE_PICKER_ID = "pdffiles-save"; // 今のファイルの場所が分からないときは、前回選んだフォルダから始まる

/**
 * 保存先を選ぶ(Chrome/Edge のPC版)。最初に開くフォルダは、今のファイルを保存している場所。
 * 選んだファイル(ハンドル)を返す。キャンセルは "cancel"、選べない環境(iPhone・Safari・Firefox など)は null
 * (null のときは deliverFile で端末に保存・共有する)。ボタンを押した直後に呼ぶ(時間が経つと許可されない)。
 */
async function pickSaveTarget(name) {
  if (typeof window.showSaveFilePicker !== "function") return null;
  const opts = { suggestedName: name, types: PDF_TYPES, id: SAVE_PICKER_ID };
  const here = realHandle(S.model.meta.fileHandle);
  if (here) opts.startIn = here; // ファイルを渡すと、そのファイルがあるフォルダで開く
  try {
    return await window.showSaveFilePicker(opts);
  } catch (e) {
    if (e?.name === "AbortError") return "cancel";
    console.warn("showSaveFilePicker", e); // ドラッグの後などで選択画面を出せないときは、端末に保存する
    return null;
  }
}

/** 作ったPDFを、選んだ保存先(無ければ端末に保存・共有)へ。キャンセルは false */
async function writePicked(target, bytes, name) {
  if (target) {
    await writeToHandle(target, bytes);
    return true;
  }
  return (await deliverFile(bytes, name)) !== "cancel";
}

/** ページだけのPDFのファイル名(元の名前_p2.pdf / 元の名前_3ページ.pdf) */
function pagesPdfName(ids) {
  const m = S.model;
  const base = m.meta.name.replace(/\.pdf$/i, "").replace(/[\\/:*?"<>|]/g, "_");
  return `${base}_${ids.length === 1 ? `p${m.indexOf(ids[0]) + 1}` : `${ids.length}ページ`}.pdf`;
}
/** ページだけのPDFの中身が変わると変わる文字列(ドラッグ用に先に作ったPDFが古くないかの確認) */
function pagesPdfKey(ids) {
  const m = S.model;
  return JSON.stringify([m.meta.projectId, pagesPdfName(ids), S.settings.level, ids.map((id) => {
    const p = m.page(id);
    return p && [p.srcId, p.srcIndex, p.rot, p.w, p.h, p.shapes];
  })]);
}
/** 別ウィンドウからの頼みごと: 指定ページのPDFを渡す / 移動されたページを消す */
async function remoteRequest(msg) {
  const ids = (msg?.ids || []).filter((id) => S.model.page(id));
  if (!ids.length) return null;
  if (msg.k === "getpages") {
    S.editor.finishTextEdit?.();
    const { bytes, name } = await buildPagesPdf(ids);
    return { bytes, name };
  }
  if (msg.k === "delpages") {
    if (ids.length >= S.model.pages.length) return { ok: false }; // 全ページ移すとファイルが空になる → 残す
    S.model.deletePages(ids);
    return { ok: true };
  }
  return null;
}
/** 別ウィンドウのページ一覧からドラッグされたページを、この一覧の index 番目へ入れる(move なら元のファイルから外す) */
async function insertForeignPages(payload, index, move) {
  const b = busy("ページを取り込み中…");
  try {
    const res = await S.win.ask(payload.win, { k: "getpages", ids: payload.ids });
    if (!res?.bytes) return toast("ページを取り込めませんでした(元のウィンドウが閉じたか、応答がありません)", { error: true });
    const bytes = new Uint8Array(res.bytes);
    const pdf = await loadPdf(bytes);
    const m = S.model;
    const before = m.snapshot();
    const added = await m.addSource({ name: res.name, bytes, pdf }, Math.min(index, m.pages.length));
    m.commit(before);
    let msg = `${added.length}ページを追加しました`;
    if (move) {
      const r = await S.win.ask(payload.win, { k: "delpages", ids: payload.ids });
      msg += r?.ok ? "(元のファイルから移動)" : "(元のファイルが空になるため、移動ではなくコピーにしました)";
    } else msg += "(コピー。Shift を押しながら離すと移動)";
    toast(msg);
  } catch (e) {
    console.error(e);
    toast(e.message, { error: true });
  } finally {
    b.close();
  }
}

/** 指定したページだけのPDFを作る(画面表示なし) */
async function buildPagesPdf(ids, onProgress) {
  const m = S.model;
  const pages = ids.map((id) => m.page(id)).filter(Boolean);
  const name = pagesPdfName(pages.map((p) => p.id));
  const res = await exportPdf({ meta: { name }, pages, sources: m.sources, images: m.images, layers: m.layers }, { level: S.settings.level, onProgress });
  return { bytes: res.bytes, name, count: pages.length };
}

/** 指定したページだけのPDFを作って保存する(ページ一覧の「書き出し」ボタン・画面外へドラッグ)。保存先を選べる環境では選ぶ */
async function exportPages(ids) {
  ids = ids.filter((id) => S.model.page(id));
  if (!ids.length) return;
  const target = await pickSaveTarget(pagesPdfName(ids));
  if (target === "cancel") return;
  const b = busy("PDFを作成中…");
  let res;
  try {
    S.editor.finishTextEdit?.();
    res = await buildPagesPdf(ids, (p, msg) => b.update(p, msg));
  } catch (e) {
    console.error(e);
    return toast(`PDFの作成に失敗しました: ${e.message}`, { error: true });
  } finally {
    b.close();
  }
  try {
    if (await writePicked(target, res.bytes, res.name)) toast(`${target?.name || res.name}(${res.count}ページ・${fmtBytes(res.bytes.length)})を保存しました`);
  } catch (e) {
    console.error(e);
    toast(`保存できませんでした: ${e.message}`, { error: true });
  }
}

async function downloadPdf() {
  const multi = S.model.layers.length > 1;
  const o = await askExport({
    title: "PDFを端末に保存",
    ok: typeof window.showSaveFilePicker === "function" ? "作成して保存先を選ぶ" : "作成して保存",
    extraHtml: multi ? `<label class="check field" style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="exKeepLayers"${S.settings.keepLayers === false ? "" : " checked"}><span>レイヤーを残す<br><span class="note">他のPDFソフトでも、レイヤーごとに表示・非表示できます(「全ページを画像にする」を選ぶと残りません)。ファイルが少し重くなる場合は外してください。</span></span></label>` : "",
    extraRead: (d) => (multi ? { keepLayers: d.querySelector("#exKeepLayers").checked } : null),
  });
  if (!o) return;
  if (o.extra) {
    S.settings.keepLayers = o.extra.keepLayers;
    S.store.setSetting("settings", S.settings);
  }
  const target = await pickSaveTarget(o.name); // 最初は今のファイルと同じ場所
  if (target === "cancel") return;
  const res = await runExport(o.level, { keepLayers: !!o.extra?.keepLayers });
  if (!res) return;
  S.model.meta.name = o.name;
  updateEmpty();
  let ok;
  try {
    ok = await writePicked(target, res.bytes, o.name);
  } catch (e) {
    console.error(e);
    return toast(`保存できませんでした: ${e.message}`, { error: true });
  }
  if (ok) {
    S.model.meta.unsaved = false;
    S.model.meta.edited = false;
    await saveProjectNow();
    toast(`${target?.name || o.name}(${fmtBytes(res.bytes.length)})を保存しました`);
  }
}

/** DXF書き出し: 描いた図形を、実寸のDXF(CADで開ける形式)で保存する */
async function exportDxf() {
  const m = S.model;
  if (!m.pages.length) return;
  const cur = Math.max(0, m.pages.findIndex((p) => p.id === S.editor.curPageId));
  let pageIdx = cur;
  let withPdf = false;
  const opts = m.pages.map((p, i) => `<option value="${i}"${i === cur ? " selected" : ""}>${i + 1}ページ目(図形 ${p.shapes.length}個${p.scale ? "・縮尺あり" : ""})</option>`).join("");
  const ok = await dialog({
    title: "DXFで書き出す",
    body: `<label class="field">書き出すページ<select id="dxPage">${opts}</select></label>
      <p class="note">描いた図形(線・四角・円・円弧・多角形・ポリライン・雲・文字・寸法・引出線)を、レイヤー・色・線の太さ・線種つきで書き出します。縮尺を設定したページは<b>実寸(mm)</b>、未設定のページは用紙上の寸法(mm)になります。写真・スタンプ・署名は含まれません。</p>
      <label class="check" style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="dxPdf"> 元のPDFの線も含める(別レイヤー「PDF元図」。図面PDFのような線画向け。文字・画像・塗りは含まれません)</label>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "書き出す", value: true, primary: true, action: (d) => { pageIdx = +d.querySelector("#dxPage").value; withPdf = d.querySelector("#dxPdf").checked; } }],
  });
  if (!ok) return;
  const page = m.pages[pageIdx];
  let pdfPaths = [];
  let pdfNote = "";
  if (withPdf) {
    try {
      const pp = await getPdfPage(page);
      if (pp) {
        const rot = ((page.baseRot || 0) + page.rot) % 360;
        const ol = await pp.getOperatorList();
        const res = extractVectorPaths(ol, pdfjs.OPS, pp.getViewport({ scale: 1, rotation: rot }).transform);
        pdfPaths = res.paths;
        pdfNote = `・元PDFの線${pdfPaths.length}本${res.truncated ? "(多いため一部のみ)" : ""}`;
      }
    } catch (e) {
      console.error(e);
      toast("元のPDFの線は取り出せませんでした(描いた図形だけ書き出します)", { error: true });
    }
  }
  const r = buildDxf(page, m.layers, { metrics: (s) => textMetrics(s), pdfPaths });
  const base = m.meta.name.replace(/\.pdf$/i, "");
  const name = `${base}-${pageIdx + 1}.dxf`;
  const how = await deliverFile(new TextEncoder().encode(r.text), name, "application/dxf");
  if (how === "cancel") return;
  toast(`${name} を書き出しました(図形${r.count}個${pdfNote}${r.skipped ? `・対象外${r.skipped}個` : ""}${page.scale ? "・実寸" : "・用紙上の寸法"})`);
}

/** 画像・SVG書き出し: 選んだページを PNG / JPEG / SVG にする(元PDFの絵を含める/含めないを選べる) */
async function exportPageImage() {
  const m = S.model;
  if (!m.pages.length) return;
  const cur = Math.max(0, m.pages.findIndex((p) => p.id === S.editor.curPageId));
  const sel = { idx: cur, fmt: S.settings.imgFmt || "png", dpi: S.settings.imgDpi || 150, bg: S.settings.imgBg !== false };
  const popts = m.pages.map((p, i) => `<option value="${i}"${i === cur ? " selected" : ""}>${i + 1}ページ目</option>`).join("");
  const fmtOpts = [["png", "PNG(きれい・図面向き)"], ["jpeg", "JPEG(軽い・写真向き)"], ["svg", "SVG(拡大しても劣化しない・描いた図形)"]]
    .map(([v, t]) => `<option value="${v}"${v === sel.fmt ? " selected" : ""}>${t}</option>`).join("");
  const dpiOpts = [72, 150, 300].map((d) => `<option value="${d}"${d === sel.dpi ? " selected" : ""}>${d} dpi${d === 72 ? "(小さい)" : d === 300 ? "(印刷向き)" : ""}</option>`).join("");
  const ok = await dialog({
    title: "画像・SVGで書き出す",
    body: `<label class="field">書き出すページ<select id="imPage">${popts}</select></label>
      <label class="field">形式<select id="imFmt">${fmtOpts}</select></label>
      <label class="field">解像度<select id="imDpi">${dpiOpts}</select></label>
      <label class="check" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="imBg"${sel.bg ? " checked" : ""}> 元のPDFの絵(背景)も含める</label>
      <p class="note">SVGは描いた図形がそのまま線として残ります(背景を含める場合は背景だけ画像になります)。複数ページをまとめて出したいときは、ページ一覧で選んで「PDFで書き出す」を使ってください。</p>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "書き出す", value: true, primary: true, action: (d) => {
      sel.idx = +d.querySelector("#imPage").value; sel.fmt = d.querySelector("#imFmt").value;
      sel.dpi = +d.querySelector("#imDpi").value; sel.bg = d.querySelector("#imBg").checked;
    } }],
  });
  if (!ok) return;
  S.settings.imgFmt = sel.fmt; S.settings.imgDpi = sel.dpi; S.settings.imgBg = sel.bg;
  S.store.setSetting("settings", S.settings);
  const page = m.pages[sel.idx];
  const rot = ((page.baseRot || 0) + page.rot) % 360;
  const overlay = serializeOverlay(page, m.images, page.w, page.h, m.layers);
  const base = m.meta.name.replace(/\.pdf$/i, "");
  const ext = sel.fmt === "jpeg" ? "jpg" : sel.fmt;
  const name = `${base}-${sel.idx + 1}.${ext}`;
  let bytes, type;
  try {
    const pdfPage = sel.bg ? await getPdfPage(page) : null;
    if (sel.fmt === "svg") {
      let svg = overlay;
      if (pdfPage) {
        const r = await renderPageJpeg({ pdfPage, rotation: rot, w: page.w, h: page.h, overlaySvg: null, dpi: sel.dpi, mime: "image/png" });
        let bin = "";
        for (let i = 0; i < r.bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, r.bytes.subarray(i, i + 0x8000));
        const img = `<image x="0" y="0" width="${page.w}" height="${page.h}" href="data:image/png;base64,${btoa(bin)}"/>`;
        svg = svg.replace(/(<svg[^>]*>)/, `$1${img}`);
      }
      bytes = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>\n' + svg);
      type = "image/svg+xml";
    } else {
      const mime = sel.fmt === "jpeg" ? "image/jpeg" : "image/png";
      const r = await renderPageJpeg({ pdfPage, rotation: rot, w: page.w, h: page.h, overlaySvg: overlay, dpi: sel.dpi, quality: 0.9, mime, transparent: mime === "image/png" && !sel.bg });
      bytes = r.bytes;
      type = mime;
    }
  } catch (e) {
    console.error(e);
    return toast(`書き出せませんでした: ${e.message}`, { error: true });
  }
  const how = await deliverFile(bytes, name, type);
  if (how === "cancel") return;
  toast(`${name}(${fmtBytes(bytes.length)})を書き出しました`);
}

/* =========================================================
 * 印刷
 * ======================================================= */
/**
 * 編集内容(手書き・図形・文字・寸法・署名・印影・写真)を反映して印刷する。非表示のレイヤーは印刷しない。
 * パソコン: ページを画像にして印刷画面を出す(用紙の大きさ・向きはページごと)。
 * iPhone / iPad: 焼き込んだPDFを作り、共有メニューの「プリント」で印刷する(できない環境ではパソコンと同じ方法)。
 */
async function printDoc() {
  const m = S.model;
  if (!m.pages.length) return;
  S.editor.finishTextEdit?.();
  const total = m.pages.length;
  const cur = Math.max(0, m.pages.findIndex((p) => p.id === S.editor.curPageId));
  const checked = m.pages.map((p, i) => (S.thumbs?.checked?.has(p.id) ? i : -1)).filter((i) => i >= 0);
  const ios = isIOSLike();
  const shareOk = ios && typeof navigator.canShare === "function"
    && navigator.canShare({ files: [new File([new Uint8Array(1)], "x.pdf", { type: "application/pdf" })] });
  const last = S.settings.printRange;
  const mode0 = last === "checked" && !checked.length ? "all" : ["all", "current", "checked", "range"].includes(last) ? last : "all";
  const dpi0 = S.settings.printDpi === 300 ? 300 : 150;
  const opt = (v, title, note, extra = "") => `<label class="opt"><input type="radio" name="prRange" value="${v}"${v === mode0 ? " checked" : ""}><div><b>${title}</b><span>${note}</span>${extra}</div></label>`;
  let sel = null;
  const ok = await dialog({
    title: "印刷",
    body: `<div class="field">印刷するページ</div>
      <div class="opts">
        ${opt("all", `すべてのページ(${total}ページ)`, "ファイルの全ページを印刷します。")}
        ${opt("current", `表示中のページ(${cur + 1}ページ目)`, "いま画面に出ているページだけを印刷します。")}
        ${checked.length ? opt("checked", `ページ一覧でチェックしたページ(${checked.length}ページ)`, checked.map((i) => i + 1).join(", ")) : ""}
        ${opt("range", "ページを指定", `例: 1-3, 5(1〜${total})`, `<input type="text" id="prPages" inputmode="numeric" autocomplete="off" placeholder="1-3, 5" value="${esc(S.settings.printPages || "")}" style="margin-top:6px;width:100%">`)}
      </div>
      ${shareOk ? "" : `<label class="field" style="margin-top:12px">画質<select id="prDpi">
        <option value="150"${dpi0 === 150 ? " selected" : ""}>標準(150dpi・速い)</option>
        <option value="300"${dpi0 === 300 ? " selected" : ""}>高画質(300dpi・図面の細い線もくっきり。時間がかかります)</option>
      </select></label>`}
      <p class="note">${shareOk
        ? "書き込み・図形・文字・署名などを反映したPDFを作り、共有メニューを開きます。メニューの「プリント」を選ぶと印刷できます(AirPrint)。"
        : "書き込み・図形・文字・署名などを反映して印刷します。用紙の大きさと向きはページに合わせます(A4の図面はA4用紙に実寸で印刷)。印刷画面で倍率を「100%」・余白を「なし」にすると、縮尺どおりに出ます。"}非表示にしたレイヤーは印刷されません。</p>`,
    onOpen: (d) => {
      const inp = d.querySelector("#prPages");
      inp.addEventListener("focus", () => { d.querySelector('input[name="prRange"][value="range"]').checked = true; });
    },
    buttons: [{ label: "キャンセル", value: null }, { label: shareOk ? "印刷の準備" : "印刷", value: true, primary: true, action: (d) => {
      const mode = d.querySelector('input[name="prRange"]:checked')?.value || "all";
      const text = d.querySelector("#prPages").value;
      let idx;
      if (mode === "current") idx = [cur];
      else if (mode === "checked") idx = checked;
      else if (mode === "range") {
        const r = parsePageRange(text, total);
        if (r.error) {
          toast(r.error, { error: true });
          return false;
        }
        idx = r.pages;
      } else idx = m.pages.map((_, i) => i);
      sel = { mode, text, idx, dpi: shareOk ? 150 : +d.querySelector("#prDpi").value };
    } }],
  });
  if (!ok || !sel?.idx.length) return;
  S.settings.printRange = sel.mode;
  S.settings.printPages = sel.text;
  if (!shareOk) S.settings.printDpi = sel.dpi;
  S.store.setSetting("settings", S.settings);
  const ids = sel.idx.map((i) => m.pages[i].id);
  if (shareOk) return printViaShare(ids);
  return printViaBrowser(ids, sel.dpi);
}

/** パソコン(と共有できない環境): ページを画像にして印刷画面を出す */
async function printViaBrowser(ids, dpi) {
  const m = S.model;
  const pages = ids.map((id) => m.page(id)).filter(Boolean);
  const b = busy("印刷の準備中…");
  try {
    await buildPrintRoot(pages.map((page) => ({
      w: page.w,
      h: page.h,
      render: async () => {
        const pdfPage = await getPdfPage(page);
        const overlay = page.shapes.length ? serializeOverlay(page, m.images, page.w, page.h, m.layers) : null;
        const rot = ((page.baseRot || 0) + page.rot) % 360;
        const r = await renderPageJpeg({ pdfPage, rotation: rot, w: page.w, h: page.h, overlaySvg: overlay, dpi, quality: 0.92 });
        return r.bytes;
      },
    })), { onProgress: (p, msg) => b.update(p, msg) });
  } catch (e) {
    console.error(e);
    cleanupPrint();
    return toast(`印刷の準備に失敗しました: ${e.message}`, { error: true });
  } finally {
    b.close();
  }
  // Safari は、時間のかかる処理の後に自動で印刷画面を出せないことがあるので、ボタンを押してもらう
  const needTap = isIOSLike() || (/Safari\//.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent));
  if (!needTap) return startPrint();
  const go = await dialog({
    title: "印刷の準備ができました",
    body: `<p>${pages.length}ページを印刷します。</p>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "印刷する", value: true, primary: true, action: () => { startPrint(); } }],
  });
  if (!go) cleanupPrint();
}

/** iPhone / iPad: 焼き込んだPDFを作り、共有メニュー(「プリント」)へ渡す */
async function printViaShare(ids) {
  const b = busy("印刷用のPDFを作成中…");
  let res;
  try {
    const m = S.model;
    const pages = ids.map((id) => m.page(id)).filter(Boolean);
    const out = await exportPdf({ meta: { name: m.meta.name }, pages, sources: m.sources, images: m.images, layers: m.layers }, { level: "standard", onProgress: (p, msg) => b.update(p, msg) });
    res = { bytes: out.bytes, count: pages.length };
  } catch (e) {
    console.error(e);
    return toast(`印刷用のPDFを作れませんでした: ${e.message}`, { error: true });
  } finally {
    b.close();
  }
  const name = S.model.meta.name.replace(/\.pdf$/i, "").replace(/[\\/:*?"<>|]/g, "_") + ".pdf";
  const file = new File([res.bytes], name, { type: "application/pdf" });
  // 共有メニューはボタンを押した直後にしか開けないので、もう一度押してもらう
  await dialog({
    title: "印刷の準備ができました",
    body: `<p>${res.count}ページのPDFを作りました。「印刷する」を押して、開いたメニューから<b>「プリント」</b>を選んでください。</p>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "印刷する", value: true, primary: true, action: () => {
      navigator.share({ files: [file], title: name }).catch((e) => {
        if (e?.name === "AbortError") return;
        console.warn("share", e);
        toast("共有メニューを開けませんでした。もう一度お試しください", { error: true });
      });
    } }],
  });
}

/* =========================================================
 * Google 連携(ドライブ・Gmail)
 * ======================================================= */
async function ensureGoogle() {
  if (!G.isConfigured()) {
    const go = await confirmDialog("Googleドライブ/Gmailを使うには、最初に「設定」でGoogleのクライアントIDを登録する必要があります(無料・初回のみ)。設定を開きますか?", { ok: "設定を開く" });
    if (go) openSettings();
    return false;
  }
  if (!navigator.onLine) {
    toast("オフラインです。オンラインになってから実行してください", { error: true });
    return false;
  }
  return true;
}

async function googleErr(e) {
  console.error(e);
  toast(e.message || "Google連携でエラーが発生しました", { error: true });
}

async function openFromDrive() {
  if (!(await ensureGoogle())) return;
  try {
    const doc = G.useOwnPicker() ? await browseDrive({ mode: "pdf" }) : await G.pickPdf();
    if (!doc) return;
    await openDriveFile(doc.id);
  } catch (e) {
    googleErr(e);
  }
}

async function openDriveFile(id) {
  // この端末に同じファイルの編集データがある場合は選べるようにする
  const recents = await S.store.getAll("recents");
  const local = recents.find((r) => r.driveId === id);
  if (local && (S.tabs.includes(local.id) || local.id === S.model.meta.projectId)) {
    await switchDoc(local.id); // 同じファイルは新しいタブにせず、開いているタブを表示
    return toast(`「${local.name}」はすでに開いています`);
  }
  if (local && S.win?.heldElsewhere(local.id)) return void (await openProject(local.id));
  if (local) {
    const c = await dialog({
      title: "どちらを開きますか?",
      body: `<p>この端末に、このファイルの<b>編集データ</b>(${fmtDate(local.updatedAt)})があります。</p>
        <p class="note">編集データには、注釈を後から移動・削除できる状態で残っています。Driveのファイルは最新ですが、書き込んだ注釈はPDFに焼き込まれています。</p>`,
      buttons: [{ label: "キャンセル", value: null }, { label: "Driveの最新を開く", value: "drive" }, { label: "編集データを開く", value: "local", primary: true }],
    });
    if (!c) return;
    if (c === "local") return void (await openProject(local.id));
  }
  const b = busy("Googleドライブから読み込み中…");
  try {
    const f = await G.downloadFile(id);
    b.close();
    await newDocFromBytes(f.bytes, f.name, { driveId: f.id, driveFolder: f.parents?.[0] || null, fileKey: "drive:" + f.id });
  } catch (e) {
    b.close();
    googleErr(e);
  }
}

/** モーダルは最前面(top layer)に出るため、Googleの選択画面が裏に隠れる。選択中だけモーダルを外す */
async function overDialog(d, fn) {
  d.close();
  try {
    return await fn();
  } finally {
    if (d.isConnected && !d.open) d.showModal();
  }
}

const FOLDER_KEY = "apdf_drive_folder_v1"; // 前回選んだ保存先フォルダ(端末ごと)
const lastFolder = () => {
  try {
    return JSON.parse(localStorage.getItem(FOLDER_KEY) || "null");
  } catch {
    return null;
  }
};

/**
 * 別名で保存: ファイル名と保存先(この端末のフォルダ / Googleドライブのフォルダ)を選んで、新しいファイルとして保存する。
 * 保存したあとは、このファイルの保存先が新しい場所に変わる(次の「上書き保存」はそこへ)。元のファイルはそのまま残る。
 */
async function saveAs() {
  const m = S.model;
  if (!m.pages.length) return;
  const where = await dialog({
    title: "別名で保存",
    body: `<p class="note">新しいファイルとして保存します。元のファイルはそのまま残り、これ以降の「上書き保存」は新しいファイルへ保存されます。</p>`,
    buttons: [
      { label: "キャンセル", value: null },
      { label: "Googleドライブ", value: "drive", primary: !!m.meta.driveId && !realHandle(m.meta.fileHandle) },
      { label: "この端末", value: "device", primary: !m.meta.driveId || !!realHandle(m.meta.fileHandle) },
    ],
  });
  if (!where) return;
  if (where === "drive") return saveToDrive({ asNew: true });
  const v = await promptDialog({ title: "別名で保存(この端末)", label: "ファイル名", value: m.meta.name.replace(/\.pdf$/i, ""), ok: typeof window.showSaveFilePicker === "function" ? "保存先を選ぶ" : "保存" });
  if (!v || !v.trim()) return;
  const name = v.trim().replace(/[\\/:*?"<>|]/g, "_").replace(/\.pdf$/i, "") + ".pdf";
  const target = await pickSaveTarget(name); // 最初は今のファイルと同じフォルダ
  if (target === "cancel") return;
  const res = await runExport("standard", { embedEdit: true, editImages: !!S.settings.editImages });
  if (!res) return;
  try {
    if (!(await writePicked(target, res.bytes, name))) return;
  } catch (e) {
    console.error(e);
    return toast(`保存できませんでした: ${e.message}`, { error: true });
  }
  m.meta.name = target?.name || name;
  if (target) {
    m.meta.fileHandle = target;
    m.meta.fileKey = await contentKey(res.bytes);
    m.meta.driveId = null; // 次の上書きはこのファイルへ
  }
  m.meta.unsaved = false;
  m.meta.edited = false;
  updateEmpty();
  await saveProjectNow();
  refreshUnsavedNote();
  toast(`「${m.meta.name}」(${fmtBytes(res.bytes.length)})として保存しました`);
}

async function saveToDrive({ asNew = false } = {}) {
  if (!G.isConfigured() && !(await ensureGoogle())) return;
  const m = S.model;
  // 保存先: このPDFで選んだフォルダ > Driveから開いた場所 > 前回の選択 > マイドライブ
  let folder = m.meta.driveFolder ? { id: m.meta.driveFolder, name: m.meta.driveFolderName || "元のフォルダ" } : lastFolder();
  const extra = `${m.meta.driveId && !asNew
    ? `<div class="opts" style="margin-bottom:6px"><label class="opt"><input type="radio" name="exMode" value="overwrite" checked><div><b>上書き保存</b><span>Driveの元のファイルを更新します(保存先は元の場所のまま)</span></div></label><label class="opt"><input type="radio" name="exMode" value="new"><div><b>別のファイルとして保存</b><span>新しいファイルを作ります</span></div></label></div>`
    : ""}
    <div class="field">保存先フォルダ: <b id="dfName"></b></div>
    <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn" id="dfPick">フォルダを選ぶ…</button><button type="button" class="btn" id="dfRoot">マイドライブに戻す</button></div>`;
  const o = await askExport({
    title: asNew ? "Googleドライブに別名で保存" : "Googleドライブに保存",
    ok: "保存",
    extraHtml: extra,
    extraRead: (d) => ({ mode: d.querySelector('input[name="exMode"]:checked')?.value || "new", folder }),
    onOpen: (d) => {
      const show = () => (d.querySelector("#dfName").textContent = folder?.name || "マイドライブ");
      show();
      d.querySelector("#dfPick").onclick = async () => {
        try {
          const f = await overDialog(d, () => (G.useOwnPicker() ? browseDrive({ mode: "folder" }) : G.pickFolder()));
          if (f) {
            folder = { id: f.id, name: f.name };
            show();
          }
        } catch (e) {
          googleErr(e);
        }
      };
      d.querySelector("#dfRoot").onclick = () => {
        folder = null;
        show();
      };
    },
  });
  if (!o) return;
  if (o.extra.mode !== "overwrite") {
    folder = o.extra.folder;
    try {
      folder ? localStorage.setItem(FOLDER_KEY, JSON.stringify(folder)) : localStorage.removeItem(FOLDER_KEY);
    } catch {}
    m.meta.driveFolder = folder?.id || null;
    m.meta.driveFolderName = folder?.name || null;
  }
  const online = navigator.onLine;
  // ブラウザのポップアップ制限を避けるため、最初にログインを済ませる
  if (online) {
    try {
      await G.getToken();
    } catch (e) {
      return googleErr(e);
    }
  }
  const res = await runExport(o.level, { embedEdit: true, editImages: !!S.settings.editImages });
  if (!res) return;
  const fileId = !asNew && o.extra.mode === "overwrite" ? m.meta.driveId : null;
  m.meta.name = o.name;
  updateEmpty();
  if (!online) {
    await enqueue({ type: "drive-save", name: o.name, bytes: res.bytes, fileId, folderId: m.meta.driveFolder, projectId: m.meta.projectId });
    toast("オフラインのため保存待ちに入れました。オンラインになったらお知らせします");
    return;
  }
  const b = busy("Googleドライブに保存中…");
  try {
    let r;
    try {
      r = await G.uploadPdf({ name: o.name, bytes: res.bytes, fileId, folderId: m.meta.driveFolder });
    } catch (e) {
      // アプリ内の一覧で開いたファイルなど、このアプリの権限では上書きできない場合は、別のファイルとして保存するか確認
      if (fileId && /\((403|404)\)/.test(e.message) && (await confirmDialog("このファイルは上書きできません(このアプリが作ったファイルではないため)。\n別のファイルとして保存しますか?", { ok: "別のファイルとして保存" }))) {
        r = await G.uploadPdf({ name: o.name, bytes: res.bytes, folderId: m.meta.driveFolder });
      } else throw e;
    }
    m.meta.driveId = r.id;
    if (asNew) m.meta.fileHandle = null; // 別名で保存したら、次の上書きはこのDriveのファイルへ
    m.meta.unsaved = false;
    m.meta.edited = false;
    await saveProjectNow();
    toast(r.fellBack ? `選んだフォルダには保存できないため、マイドライブ直下に保存しました(${fmtBytes(res.bytes.length)})` : `Googleドライブに保存しました(${fmtBytes(res.bytes.length)})`);
  } catch (e) {
    googleErr(e);
  } finally {
    b.close();
  }
}

/** メールソフト方式: 共有メニュー(スマホ)か、Gmailの作成画面+PDF保存(PC)で、添付してもらう */
async function mailViaApp(msg, bytes, name) {
  const file = new File([bytes], name, { type: "application/pdf" });
  const mobile = /iPhone|iPad|Android/i.test(navigator.userAgent) || matchMedia("(pointer: coarse)").matches;
  if (mobile && navigator.canShare?.({ files: [file] })) {
    try {
      // 共有メニューから Gmail / メール を選ぶと、PDFが添付された状態で作成画面が開く
      await navigator.share({ files: [file], title: msg.subject, text: `${msg.body}\n\n宛先: ${msg.to}` });
      return "shared";
    } catch (e) {
      if (e?.name === "AbortError") return "cancel";
    }
  }
  // PC: Gmailの作成画面を開き、PDFは端末に保存(作成画面へドラッグして添付する)
  const q = new URLSearchParams({ view: "cm", fs: "1", to: msg.to, cc: msg.cc || "", su: msg.subject, body: msg.body });
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  window.open(`https://mail.google.com/mail/?${q}`, "_blank", "noopener");
  return "gmail";
}

async function mailPdf() {
  const appMode = S.settings.mailMode === "app";
  if (!appMode && !G.isConfigured() && !(await ensureGoogle())) return;
  const base = S.model.meta.name.replace(/\.pdf$/i, "");
  const o = await askExport({
    title: appMode ? "メール(Gmail)で送る" : "Gmailで送信",
    ok: appMode ? "メールを作成" : "送信",
    extraHtml: `<label class="field">宛先<input type="text" id="mlTo" inputmode="email" placeholder="name@example.com(複数はカンマ区切り)"></label>
      <label class="field">Cc(任意)<input type="text" id="mlCc" inputmode="email"></label>
      <label class="field">件名<input type="text" id="mlSub" value="${esc(base)}"></label>
      <label class="field">本文<textarea id="mlBody" rows="4">お世話になっております。\nPDFを添付いたします。ご確認ください。</textarea></label>`,
    extraRead: (d) => ({ to: d.querySelector("#mlTo").value.trim(), cc: d.querySelector("#mlCc").value.trim(), subject: d.querySelector("#mlSub").value, body: d.querySelector("#mlBody").value }),
  });
  if (!o) return;
  if (!o.extra.to || !/@/.test(o.extra.to)) return toast("宛先のメールアドレスを入力してください", { error: true });
  const online = navigator.onLine;
  if (online && !appMode) {
    try {
      await G.getToken();
    } catch (e) {
      return googleErr(e);
    }
  }
  const res = await runExport(o.level);
  if (!res) return;
  if (appMode) {
    const r = await mailViaApp(o.extra, res.bytes, o.name);
    if (r === "gmail") toast("Gmailの作成画面を開きました。保存したPDFを作成画面にドラッグして添付してください", { ms: 9000 });
    return;
  }
  const msg = { ...o.extra, attachments: [{ name: o.name, bytes: res.bytes, type: "application/pdf" }] };
  if (res.bytes.length > G.MAX_MAIL_BYTES) return toast(`添付が大きすぎます(${fmtBytes(res.bytes.length)}/上限 約24MB)。「最小」で最適化し直してください`, { error: true });
  if (!online) {
    await enqueue({ type: "mail", ...msg });
    toast("オフラインのため送信待ちに入れました。オンラインになったらお知らせします");
    return;
  }
  const b = busy("メールを送信中…");
  try {
    await G.sendMail(msg);
    toast(`${o.extra.to} に送信しました(${fmtBytes(res.bytes.length)})`);
  } catch (e) {
    googleErr(e);
  } finally {
    b.close();
  }
}

/* =========================================================
 * オフライン対応: 保存待ちキュー・通知
 * ======================================================= */
async function enqueue(item) {
  await S.store.put("queue", { id: uid(), createdAt: Date.now(), ...item });
  await refreshQueueBadge();
  if (S.settings.notify && "Notification" in window && Notification.permission === "default") Notification.requestPermission();
}

async function refreshQueueBadge() {
  const q = await S.store.getAll("queue");
  const b = $("#queueBadge");
  b.hidden = !q.length;
  b.textContent = `未実行 ${q.length}件`;
  b.onclick = () => queueDialog();
  return q;
}

async function queueDialog() {
  const q = (await S.store.getAll("queue")).sort((a, b) => a.createdAt - b.createdAt);
  if (!q.length) return;
  const label = (i) => (i.type === "mail" ? `メール送信: ${i.to}(${i.attachments[0].name})` : `Driveへ保存: ${i.name}`);
  const r = await dialog({
    title: "オンラインで実行する待ち作業",
    body: `<div class="list">${q.map((i) => `<div class="item"><div class="meta"><div class="name">${esc(label(i))}</div><div class="sub">${fmtDate(i.createdAt)}</div></div><button class="btn danger icon" data-del="${i.id}" aria-label="取り消す">${icon("trash", 18)}</button></div>`).join("")}</div>
      <p class="note">${navigator.onLine ? "オンラインです。「今すぐ実行」で順番に処理します。" : "現在オフラインです。オンラインになったら実行できます。"}</p>`,
    buttons: [{ label: "閉じる", value: null }, { label: "今すぐ実行", value: true, primary: true, id: "qRun" }],
    onOpen: (d) => {
      d.querySelector("#qRun").disabled = !navigator.onLine;
      d.addEventListener("click", async (e) => {
        const del = e.target.closest("[data-del]");
        if (!del) return;
        await S.store.del("queue", del.dataset.del);
        del.closest(".item").remove();
        refreshQueueBadge();
      });
    },
  });
  if (r === true) runQueue();
}

async function runQueue() {
  const q = (await S.store.getAll("queue")).sort((a, b) => a.createdAt - b.createdAt);
  if (!q.length) return;
  if (!(await ensureGoogle())) return;
  const b = busy("待ち作業を実行中…");
  let ok = 0;
  const errs = [];
  try {
    await G.getToken();
    for (const [i, item] of q.entries()) {
      b.update(i / q.length, `${i + 1}/${q.length}: ${item.type === "mail" ? "メール送信" : "Drive保存"}`);
      try {
        if (item.type === "drive-save") {
          const r = await G.uploadPdf({ name: item.name, bytes: item.bytes, fileId: item.fileId, folderId: item.folderId });
          const rec = await S.store.get("recents", item.projectId);
          if (rec) await S.store.put("recents", { ...rec, driveId: r.id });
          const pr = await S.store.get("projects", item.projectId);
          if (pr) await S.store.put("projects", { ...pr, meta: { ...pr.meta, driveId: r.id } });
          if (S.model.meta.projectId === item.projectId) S.model.meta.driveId = r.id;
        } else if (item.type === "mail") {
          await G.sendMail(item);
        }
        await S.store.del("queue", item.id);
        ok++;
      } catch (e) {
        errs.push(e.message);
      }
    }
  } catch (e) {
    errs.push(e.message);
  } finally {
    b.close();
  }
  await refreshQueueBadge();
  if (errs.length) toast(`${ok}件を実行、${errs.length}件は失敗しました: ${errs[0]}`, { error: true });
  else toast(`${ok}件の待ち作業を実行しました`);
}

function wireNetwork() {
  window.addEventListener("online", async () => {
    updateNet();
    const q = await refreshQueueBadge();
    if (q.length) {
      showBanner(`オンラインになりました。保存・送信待ちが <b>${q.length}件</b> あります。`, [
        { label: "今すぐ実行", primary: true, onClick: runQueue },
        { label: "あとで", onClick: hideBanner },
      ]);
      notifyOnline(q.length);
    }
  });
  window.addEventListener("offline", updateNet);
}

function updateNet() {
  $("#netBadge").hidden = navigator.onLine;
}

async function notifyOnline(n) {
  if (!S.settings.notify || !("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
  try {
    const reg = await navigator.serviceWorker?.ready;
    reg?.showNotification("PDF Files", { body: `オンラインになりました。保存・送信待ちが${n}件あります。タップして実行してください。`, icon: "icons/icon-192.png", tag: "queue" });
  } catch (e) {
    console.warn(e);
  }
}

/* =========================================================
 * 履歴
 * ======================================================= */
async function openHistory() {
  await saveProjectNow();
  const recents = (await S.store.getAll("recents")).sort((a, b) => b.updatedAt - a.updatedAt);
  const cur = S.model.pages.length ? S.model.meta.projectId : null;
  const state = (r) => (r.id === cur ? "(表示中)" : S.tabs.includes(r.id) ? "(開いています)" : S.win?.heldElsewhere(r.id) ? "(別ウィンドウ)" : "");
  // まだ保存していないファイルは、名前の横に「保存」ボタン(元のファイルに上書き)。保存するまでは端末内に一時保存されている
  const saveBtn = (r) => (r.unsaved && !S.win?.heldElsewhere(r.id)
    ? `<button type="button" class="btn sm primary" data-save="${r.id}" title="${esc(saveOriginalLabel(r))}">保存</button>`
    : "");
  const localHtml = recents.length
    ? recents.map((r) => `<div class="item"><img src="${r.thumb || "icons/icon-192.png"}" alt=""><div class="meta"><div class="name-row"><div class="name">${esc(r.name)}${state(r)}</div>${saveBtn(r)}</div><div class="sub">${fmtDate(r.updatedAt)} ・ ${r.pages}ページ${r.unsaved ? ' ・ <b class="unsaved">未保存(端末内に一時保存中)</b>' : r.driveId ? " ・ Drive保存済み" : " ・ 保存済み"}</div><div class="item-btns"><button class="btn" data-open="${r.id}">開く</button><button class="btn danger icon" data-del="${r.id}" aria-label="削除">${icon("trash", 18)}</button></div></div></div>`).join("")
    : '<p class="note">履歴はまだありません。</p>';
  const limitNote = `<p class="note">保存済みのファイルは新しい${HISTORY_LIMIT}件まで残ります。未保存のファイルは保存するまで消えません。</p>`;
  await dialog({
    title: "履歴",
    width: "min(640px, 96vw)",
    body: `<div class="seg"><button type="button" class="on" data-tab="local">この端末(オフラインでも開けます)</button><button type="button" data-tab="drive">Googleドライブ</button></div>
      <div id="hLocal" class="list">${localHtml}${limitNote}</div>
      <div id="hDrive" class="list" hidden><button class="btn" id="hLoad">${icon("drive", 18)}Googleドライブの一覧を読み込む</button><p class="note">このアプリで開いた・保存したPDFが表示されます(別の端末で保存したものも含む)。</p></div>`,
    buttons: [{ label: "閉じる", value: true, primary: true }],
    onOpen: (d, close) => {
      d.querySelectorAll("[data-tab]").forEach((t) => (t.onclick = () => {
        d.querySelectorAll("[data-tab]").forEach((x) => x.classList.toggle("on", x === t));
        d.querySelector("#hLocal").hidden = t.dataset.tab !== "local";
        d.querySelector("#hDrive").hidden = t.dataset.tab !== "drive";
      }));
      d.querySelector("#hLocal").addEventListener("click", async (e) => {
        const o = e.target.closest("[data-open]");
        const del = e.target.closest("[data-del]");
        const sv = e.target.closest("[data-save]");
        if (sv) {
          sv.disabled = true;
          sv.textContent = "保存中…";
          if (await saveOriginal(sv.dataset.save)) {
            const item = sv.closest(".item");
            item.querySelector(".unsaved")?.replaceWith("保存済み");
            sv.remove();
          } else {
            sv.disabled = false;
            sv.textContent = "保存";
          }
        } else if (o) {
          close(true);
          const b = busy("開いています…");
          try {
            await saveProjectNow();
            if (o.dataset.open !== S.model.meta.projectId) await openProject(o.dataset.open);
          } catch (err) {
            toast(err.message, { error: true });
          } finally {
            b.close();
          }
        } else if (del && (await confirmDialog("この履歴と、端末内の編集データを削除しますか?\n(Googleドライブに保存済みのファイルは消えません)", { ok: "削除", danger: true }))) {
          await deleteProjectData(del.dataset.del);
          del.closest(".item").remove();
        }
      });
      d.querySelector("#hLoad").onclick = async () => {
        if (!(await ensureGoogle())) return;
        const box = d.querySelector("#hDrive");
        try {
          const files = await G.listDriveFiles();
          box.innerHTML = files.length
            ? files.map((f) => `<div class="item"><div class="meta"><div class="name">${esc(f.name)}</div><div class="sub">${fmtDate(f.modifiedTime)}${f.size ? " ・ " + fmtBytes(+f.size) : ""}</div><div class="item-btns"><button class="btn" data-drive="${f.id}">開く</button></div></div></div>`).join("")
            : '<p class="note">まだファイルがありません。「保存・出力 → Googleドライブに保存」で保存すると、ここに表示されます。</p>';
          box.onclick = (e) => {
            const b = e.target.closest("[data-drive]");
            if (b) {
              close(true);
              openDriveFile(b.dataset.drive);
            }
          };
        } catch (e) {
          googleErr(e);
        }
      };
    },
  });
}

/* =========================================================
 * 設定・ヘルプ
 * ======================================================= */
/* ---------- ショートカットキーの設定(設定画面の中で展開) ---------- */
const hasKeyboard = () => !matchMedia("(hover: none) and (pointer: coarse)").matches; // 指だけの端末(iPhoneなど)には出さない
function keysFieldHtml() {
  if (!hasKeyboard()) return "";
  const cur = S.shortcutMap || resolveShortcuts(null);
  const rows = SHORTCUT_GROUPS.map((g) => `<div class="sk-group">${esc(g.label)}</div>${g.items.map(([id, label]) => `<div class="sk-row"><input type="checkbox" role="switch" class="sk-sw" data-skon="${id}"${cur[id] ? " checked" : ""} aria-label="${esc(label)}のショートカットを使う"><span class="sk-name">${esc(label)}</span><input type="text" data-sk="${id}" value="${esc(cur[id] || "")}" maxlength="${MAX_CODE_LEN}" placeholder="なし" autocapitalize="off" autocomplete="off" spellcheck="false" aria-label="${esc(label)}のショートカット"></div>`).join("")}`).join("");
  return `<div class="field"><b style="color:var(--ink)">ショートカットキー</b>
    <div><button type="button" class="btn" id="stKeysBtn" aria-expanded="false">ショートカットキー設定</button></div>
    <div id="stKeysBox" class="sk-box" hidden>
      <p class="note">機能ごとに、呼び出す文字を入れます(英数字・${MAX_CODE_LEN}文字まで)。例: 線に「L」を入れると、L を押すだけで線が使えます。「RT」のように2文字以上も使えます。空にすると、その機能のショートカットは無しになります。</p>
      <p class="note">「L」と「LA」を両方使うときは、L を押してから少し待つと L の機能が実行されます。入力欄や文字を打っているとき、Ctrl・Alt を押しているときは反応しません。</p>
      ${rows}
      <div class="sk-msg" id="stKeysMsg" role="alert"></div>
      <button type="button" class="btn" id="stKeysReset">初期の設定に戻す</button>
    </div></div>`;
}
const readKeysBox = (d) => Object.fromEntries([...d.querySelectorAll("[data-sk]")].map((i) => [i.dataset.sk, normalizeCode(i.value)]).filter(([, v]) => v));
/** 重複・頭が同じ登録を表示する。重複があれば false(保存できない) */
function showKeysCheck(d, map, onSave = false) {
  const { dups, prefixes } = checkShortcuts(map);
  const lab = (ids) => ids.map((x) => SHORTCUT_LABEL[x]).join("・");
  const lines = dups.map(([c, ids]) => `「${c.toUpperCase()}」が重なっています(${lab(ids)})。どれか1つにしてください。`);
  if (!lines.length) for (const [a, b] of prefixes) lines.push(`「${a.toUpperCase()}」は「${b.toUpperCase()}」の最初の文字でもあるため、${a.toUpperCase()} を押したあと少し待ってから実行されます。`);
  d.querySelector("#stKeysMsg").textContent = lines.join("\n");
  d.querySelectorAll("[data-sk]").forEach((i) => i.toggleAttribute("aria-invalid", dups.some(([c]) => c === normalizeCode(i.value))));
  if (dups.length && onSave) toast("ショートカットが重なっています");
  return !dups.length;
}
const syncKeySwitch = (d, id) => {
  const sw = d.querySelector(`[data-skon="${id}"]`);
  if (sw) sw.checked = !!normalizeCode(d.querySelector(`[data-sk="${id}"]`).value);
};
function wireKeysBox(d) {
  const btn = d.querySelector("#stKeysBtn");
  if (!btn) return;
  const box = d.querySelector("#stKeysBox");
  btn.onclick = () => {
    box.hidden = !box.hidden;
    btn.setAttribute("aria-expanded", String(!box.hidden));
  };
  box.addEventListener("input", (e) => {
    const i = e.target.closest("[data-sk]");
    if (!i) return;
    const v = normalizeCode(i.value);
    if (v !== i.value) i.value = v;
    syncKeySwitch(d, i.dataset.sk);
    showKeysCheck(d, readKeysBox(d));
  });
  // スイッチ: オフで登録を外し(入れていた文字は覚えておく)、オンで戻す
  box.addEventListener("change", (e) => {
    const sw = e.target.closest("[data-skon]");
    if (!sw) return;
    const id = sw.dataset.skon;
    const i = box.querySelector(`[data-sk="${id}"]`);
    if (sw.checked) {
      i.value = i.dataset.prev || DEFAULT_SHORTCUTS[id] || "";
      if (!i.value) sw.checked = false;
      else showKeysCheck(d, readKeysBox(d));
      i.focus();
    } else {
      if (i.value) i.dataset.prev = i.value;
      i.value = "";
      showKeysCheck(d, readKeysBox(d));
    }
  });
  d.querySelector("#stKeysReset").onclick = () => {
    d.querySelectorAll("[data-sk]").forEach((i) => {
      i.value = DEFAULT_SHORTCUTS[i.dataset.sk] || "";
      delete i.dataset.prev;
      syncKeySwitch(d, i.dataset.sk);
    });
    showKeysCheck(d, readKeysBox(d));
  };
}

/* ペンの描き心地(低遅延化)の切り替え。どれが効いたか比べられるよう、1つずつ入り切りできる */
const PEN_LAT_ITEMS = [
  ["predict", "予測描画", "Apple Pencil の先読み点で線の先端を少し先まで描く(離すと実際の点で確定)", "predict"],
  ["canvas", "高速描画層", "書いている途中の線を canvas に増えた分だけ描き足す", "desync"],
  ["sync", "即時描画", "入力が来たその場で描く(画面更新を待たない)", null],
  ["raw", "高頻度入力", "pointerrawupdate で点を受け取る", "raw"],
  ["hud", "計測を表示", "1画ごとに入力頻度・予測点・描画時間を画面下に出す(比較用)", null],
];
function penLatencyFieldHtml() {
  const cur = normalizePenLatency(S.settings.penLat);
  const sup = penLatencySupport(window);
  const badge = (k) => {
    if (!k) return "";
    if (k === "desync") return sup.desync ? ` <span class="pl-sup ok">低遅延モード対応</span>` : ` <span class="pl-sup">低遅延モードは非対応(通常のcanvasで描画)</span>`;
    return sup[k] ? ` <span class="pl-sup ok">この端末は対応</span>` : ` <span class="pl-sup">この端末は非対応(切っても同じ)</span>`;
  };
  const rows = PEN_LAT_ITEMS.map(([k, label, note, s]) => `<label class="check" style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-penlat="${k}"${cur[k] ? " checked" : ""}> <span><b>${label}</b>${badge(s)}<br><span class="note">${note}</span></span></label>`).join("");
  return `<details class="field" id="stPenLat"><summary><b style="color:var(--ink)">ペンの描き心地(iPad・Apple Pencil向け)</b></summary>
    <p class="note">書くときの遅れを減らす工夫です。1つずつ切り替えて、どれが効くか比べられます。</p>${rows}
    <button type="button" class="btn" id="stPenLatReset">すべて既定に戻す</button></details>`;
}
function readPenLatency(d) {
  const o = {};
  d.querySelectorAll("[data-penlat]").forEach((c) => (o[c.dataset.penlat] = c.checked));
  return normalizePenLatency(o);
}

async function openSettings() {
  const cfg = G.getConfig();
  const origin = location.origin;
  await dialog({
    title: "設定",
    width: "min(640px, 96vw)",
    body: `<div class="field"><b style="color:var(--ink)">Google連携(ドライブ・Gmail)</b></div>
      ${G.serverProvided() ? `<p class="note">Google連携はサーバーで設定済みです。ドライブ/メールを使うときに「Googleでログイン」を一度行うだけで使えます。</p>` : ""}
      <details${G.serverProvided() ? "" : " open"}><summary>手入力で設定する(通常は不要)</summary>
      <label class="field">OAuth クライアントID<input type="text" id="stCid" value="${esc(cfg.clientId)}" placeholder="xxxxxxxx.apps.googleusercontent.com" spellcheck="false" autocapitalize="off"></label>
      <label class="field">APIキー(ドライブのファイル選択に使用)<input type="text" id="stKey" value="${esc(cfg.apiKey)}" spellcheck="false" autocapitalize="off"></label>
      <label class="field">プロジェクト番号(任意・ファイル選択の精度向上)<input type="text" id="stApp" value="${esc(cfg.appId)}" inputmode="numeric"></label></details>
      <p class="note">取得方法は同梱の <code>SETUP.md</code> を参照してください(Google Cloud Console で無料・約10分)。承認済みのJavaScript生成元には <code>${esc(origin)}</code> を登録します。</p>
      <div class="field"><b style="color:var(--ink)">ドライブの選択画面を開く場所</b>
        <select id="stStart"><option value="home">マイドライブ(ホーム)</option><option value="last">前回保存したフォルダ</option><option value="fixed">指定したフォルダ</option></select>
        <div class="row" id="stStartRow" style="display:none;gap:8px;align-items:center"><span id="stStartName"></span><button type="button" class="btn" id="stStartPick">フォルダを選ぶ…</button></div></div>
      <div class="field"><b style="color:var(--ink)">ドライブのファイル選択画面</b>
        <select id="stPick"><option value="auto">自動(iPhone・iPadはアプリ内の一覧)</option><option value="google">Googleの選択画面</option><option value="own">アプリ内の一覧</option></select>
        <span class="note">アプリ内の一覧は、初回に「ドライブ内のファイルの閲覧」の許可が追加で必要です(閲覧のみ)。</span></div>
      <hr style="border:0;border-top:1px solid var(--line);width:100%">
      <div class="field"><b style="color:var(--ink)">メールの送り方</b>
        <select id="stMail"><option value="api">アプリから直接送信(Gmail連携・自動で添付)</option><option value="app">Gmailを開いて添付する(スマホは共有メニューで添付済み)</option></select></div>
      <div class="field"><b style="color:var(--ink)">上書き保存・ドライブ保存に入れる編集データ</b>
        <select id="stEdit"><option value="shapes">図形・文字・レイヤーだけ(軽い)</option><option value="all">写真・スタンプ・署名も含める(容量が増える)</option></select>
        <span class="note">このアプリで開き直すと、図形とレイヤーを編集できる状態で戻ります。端末に保存・メール送信・ページの書き出しは、編集データを入れません(焼き込み)。</span></div>
      <label class="check" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="stSticky"${S.settings.sticky !== false ? " checked" : ""}> 線・図形・寸法などは、描いたあと選択して調整 → 何もない所をタップで同じツールに戻って続けて描く</label>
      <div class="field"><b style="color:var(--ink)">ボタンの大きさ(ツールバーなど)</b>
        <select id="stUi"><option value="auto">自動(iPadなどは大きめ)</option><option value="normal">標準</option><option value="large">大</option><option value="xlarge">特大</option></select></div>
      ${keysFieldHtml()}
      <label class="check" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="stPalm"${S.settings.palm ? " checked" : ""}> ペン入力モード(描画はペン/マウスのみ、指はスクロール専用)</label>
      ${penLatencyFieldHtml()}
      <label class="check" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="stNotify"${S.settings.notify ? " checked" : ""}> オンライン復帰時に通知で知らせる</label>
      <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" id="stPw">パスワードを変更</button>
        <button class="btn" id="stGout">Googleの接続を解除</button></div>
      <div class="field"><b style="color:var(--ink)">アプリのバージョン</b>
        <div class="row" style="gap:10px;align-items:center"><span id="stVer" style="font-size:16px;color:var(--ink)">${APP_VERSION}</span><span class="note">(${APP_DATE})</span><button type="button" class="btn" id="stUpd">更新を確認</button></div>
        <span class="note" id="stUpdMsg"></span>
        <a class="note" href="licenses.html" target="_blank" rel="noopener">オープンソースライセンス</a></div>
      <p class="note">ログイン中のID: <b>${esc(S.user)}</b> ・ データはこの端末内に保存されます。</p>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "保存", value: true, primary: true, action: async (d) => {
      G.setConfig({ clientId: d.querySelector("#stCid").value.trim(), apiKey: d.querySelector("#stKey").value.trim(), appId: d.querySelector("#stApp").value.trim() });
      S.settings.mailMode = d.querySelector("#stMail").value;
      G.setPickerMode(d.querySelector("#stPick").value);
      S.settings.palm = d.querySelector("#stPalm").checked;
      S.settings.sticky = d.querySelector("#stSticky").checked;
      S.settings.editImages = d.querySelector("#stEdit").value === "all";
      S.settings.uiSize = d.querySelector("#stUi").value;
      S.editor.sticky = S.settings.sticky;
      applyUiSize();
      S.settings.notify = d.querySelector("#stNotify").checked;
      if (d.querySelector("#stKeysBox")) {
        const map = readKeysBox(d);
        if (!showKeysCheck(d, map, true)) {
          d.querySelector("#stKeysBox").hidden = false;
          return false;
        }
        S.settings.shortcuts = diffFromDefault(map);
        applyShortcuts();
      }
      S.editor.setPalm(S.settings.palm);
      S.settings.penLat = readPenLatency(d);
      S.editor.setPenLatency(S.settings.penLat);
      await S.store.setSetting("settings", S.settings);
      if (G.isConfigured() && navigator.onLine) G.preload();
      toast("設定を保存しました");
      return true;
    } }],
    onOpen: (d) => {
      wireKeysBox(d);
      d.querySelector("#stPenLatReset").onclick = () => d.querySelectorAll("[data-penlat]").forEach((c) => (c.checked = PEN_LATENCY_DEFAULTS[c.dataset.penlat]));
      d.querySelector("#stUpd").onclick = async () => {
        const msg = d.querySelector("#stUpdMsg");
        msg.textContent = "確認しています…";
        try {
          const reg = await navigator.serviceWorker?.getRegistration();
          if (!reg) { msg.textContent = "このブラウザでは自動更新の確認ができません。ページを再読み込みしてください。"; return; }
          await reg.update();
          const txt = await (await fetch("sw.js", { cache: "no-store" })).text();
          const latest = txt.match(/const VERSION = "([^"]+)"/)?.[1];
          if (latest && latest !== APP_VERSION) {
            msg.textContent = `新しいバージョン ${latest} を取得しました。再読み込みします…(表示が ${latest} にならなければ、もう一度押してください)`;
            setTimeout(() => reloadApp(), 1800);
          } else {
            msg.textContent = `最新です(${APP_VERSION})`;
          }
        } catch {
          msg.textContent = "確認できませんでした(オフラインの可能性があります)";
        }
      };
      d.querySelector("#stMail").value = S.settings.mailMode === "app" ? "app" : "api";
    d.querySelector("#stUi").value = S.settings.uiSize || "auto";
    d.querySelector("#stEdit").value = S.settings.editImages ? "all" : "shapes";
    d.querySelector("#stPick").value = G.getPickerMode();
      let st = G.getStart();
      const selEl = d.querySelector("#stStart");
      const showSt = () => {
        selEl.value = st.mode;
        d.querySelector("#stStartRow").style.display = st.mode === "fixed" ? "flex" : "none";
        d.querySelector("#stStartName").textContent = st.id ? st.name || "指定済み" : "未指定(マイドライブ)";
      };
      showSt();
      selEl.onchange = () => ((st = { ...st, mode: selEl.value }), G.setStart(st), showSt());
      d.querySelector("#stStartPick").onclick = async () => {
        try {
          const f = await overDialog(d, () => (G.useOwnPicker() ? browseDrive({ mode: "folder" }) : G.pickFolder()));
          if (f) (st = { mode: "fixed", id: f.id, name: f.name }), G.setStart(st);
        } catch (e) {
          googleErr(e);
        }
        showSt();
      };
      d.querySelector("#stPw").onclick = changePasswordDialog;
      d.querySelector("#stGout").onclick = () => {
        G.signOut();
        toast("Googleの接続を解除しました");
      };
      d.querySelector("#stNotify").onchange = async (e) => {
        if (e.target.checked && "Notification" in window && Notification.permission !== "granted") {
          const p = await Notification.requestPermission();
          if (p !== "granted") {
            e.target.checked = false;
            toast("通知が許可されませんでした(ブラウザの設定を確認してください)", { error: true });
          }
        }
      };
    },
  });
}

async function changePasswordDialog() {
  let vals = {};
  const r = await dialog({
    title: "パスワードの変更",
    body: `<label class="field">現在のパスワード<input type="password" id="pwOld" autocomplete="current-password"></label>
      <label class="field">新しいパスワード(8文字以上)<input type="password" id="pwNew" autocomplete="new-password"></label>`,
    buttons: [{ label: "キャンセル", value: null }, { label: "変更", value: true, primary: true, action: (d) => {
      vals = { o: d.querySelector("#pwOld").value, n: d.querySelector("#pwNew").value };
      return true;
    } }],
  });
  if (r !== true) return;
  try {
    await auth.changePassword(S.user, vals.o, vals.n);
    toast("パスワードを変更しました");
  } catch (e) {
    toast(e.message, { error: true });
  }
}

/** 使い方マニュアル(manual.pdf。manual.html から scripts/make-manual-pdf.mjs で作る)を端末に保存する */
async function downloadManual() {
  try {
    const r = await fetch("manual.pdf");
    if (!r.ok) throw new Error(String(r.status));
    const how = await deliverFile(new Uint8Array(await r.arrayBuffer()), `PDF Files manual ${APP_VERSION}.pdf`);
    if (how === "download") toast("マニュアル(PDF)を保存しました");
  } catch {
    toast("マニュアルを取得できませんでした。オンラインで一度開いてから、もう一度お試しください", { error: true });
  }
}

async function installHelp() {
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  await dialog({
    title: "ホーム画面に追加(アプリとして使う)",
    body: `<p><b>iPhone / iPad(Safari)</b><br>画面下の共有ボタン <b>⬆︎</b> →「<b>ホーム画面に追加</b>」→「追加」。ホーム画面に「PDF Files」のアイコンができます。${ios ? "" : ""}</p>
      <p><b>Windows / Android(Chrome・Edge)</b><br>アドレスバー右の「インストール」アイコン、またはメニューの「アプリをインストール」から追加できます。</p>
      <p class="note">一度開いたあとは、機内モードでもPDFの編集・手書き・図形・寸法・計測・署名・ページ操作が使えます(Drive/Gmailを使う操作はオンラインで実行)。</p>`,
    buttons: S.deferredInstall
      ? [{ label: "閉じる", value: null }, { label: "今すぐインストール", value: true, primary: true, action: async () => {
        S.deferredInstall.prompt();
        await S.deferredInstall.userChoice;
        S.deferredInstall = null;
        return true;
      } }]
      : [{ label: "閉じる", value: true, primary: true }],
  });
}

boot();
