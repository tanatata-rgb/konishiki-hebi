/*
 * こにしきへび — UI本体
 * エージェント（Muse等）が触りやすい設計:
 *  - 全操作に安定した id / data-testid とテキストラベル付きボタン
 *  - 状態はテキスト＋data-state属性で常時DOM表示
 *  - エディタは素のtextarea、ターミナルはテキストDOM
 *  - window.konishiki API（Promise返却）。ポート選択だけは人間のクリックが必要。
 */
(function () {
  "use strict";
  var Dict = window.KonishikiDictionary;
  var Board = window.KonishikiBoard;

  function $(id) { return document.getElementById(id); }
  var els = {
    statusBlock: $("status-block"),
    statusDot: $("status-dot"),
    statusText: $("status-text"),
    boardInfo: $("board-info"),
    demoBanner: $("demo-banner"),
    notice: $("notice"),
    btnConnect: $("btn-connect"),
    btnDisconnect: $("btn-disconnect"),
    btnDemo: $("btn-demo"),
    fileList: $("file-list"),
    fileListEmpty: $("file-list-empty"),
    btnRefresh: $("btn-refresh-files"),
    btnNew: $("btn-new-file"),
    btnOpenPcFile: $("btn-open-pc-file"),
    pcFileInput: $("pc-file-input"),
    btnDelete: $("btn-delete-file"),
    snippetList: $("snippet-list"),
    filename: $("filename-input"),
    dirty: $("dirty-indicator"),
    currentFile: $("current-file-label"),
    btnSave: $("btn-save"),
    btnSaveRun: $("btn-save-run"),
    btnRunEditor: $("btn-run-editor"),
    btnStop: $("btn-stop"),
    disabledReason: $("disabled-reason"),
    editor: $("editor"),
    lineNumbers: $("line-numbers"),
    completion: $("completion-list"),
    terminal: $("terminal"),
    replForm: $("repl-form"),
    replInput: $("repl-input"),
    btnReplSend: $("btn-repl-send"),
    btnCtrlC: $("btn-ctrl-c"),
    btnCtrlD: $("btn-ctrl-d"),
    btnClearTerminal: $("btn-clear-terminal"),
    help: $("help-pane")
  };

  var state = {
    connection: "disconnected", // disconnected | connecting | connected | running | lost
    board: null,
    boardKind: null,            // real | demo
    info: null,
    files: [],
    currentPath: "main.py",
    savedContent: "",
    dirty: false,
    editorSource: null,         // エディタ内容の出所: real | demo | null（未接続で書いた等）
    placeholderStops: [],       // 雛形展開後の既定値の範囲 [{start, end, label}]
    placeholderIndex: -1,
    lastEditorValue: "",
    pendingAction: null         // 二度押し確認用 {key, message}
  };

  var STATUS_LABEL = {
    disconnected: ["○", "未接続"],
    connecting: ["◐", "接続中…"],
    connected: ["●", "接続済み"],
    running: ["▶", "実行中"],
    lost: ["✕", "切断されました"]
  };

  /* ---------- 状態表示・ボタン有効化 ---------- */

  function setConnection(next, infoText) {
    state.connection = next;
    var label = STATUS_LABEL[next];
    els.statusBlock.dataset.state = next;
    els.statusBlock.dataset.boardKind = state.boardKind || "";
    els.statusDot.textContent = label[0];
    els.statusText.textContent = label[1] + (state.boardKind === "demo" && next !== "disconnected" ? "（デモ）" : "");
    if (infoText !== undefined) els.boardInfo.textContent = infoText;
    updateDemoBanner();
    updateButtons();
  }

  /*
   * デモモードであることを画面に明示する。
   * 実機初使用で、デモ用main.pyが実機のファイルと紛らわしかった反省から。
   */
  function updateDemoBanner() {
    if (state.boardKind === "demo" && state.connection !== "disconnected") {
      els.demoBanner.hidden = false;
      els.demoBanner.textContent =
        "デモモードです。実機にはつながっていません。表示中のファイルはデモ用です。" +
        "実機につなぐときは「接続する」を押してください" +
        "（デモの未保存編集がある場合は、破棄確認のため二度押しになります）。";
    } else if (state.editorSource === "demo" && state.boardKind !== "real") {
      els.demoBanner.hidden = false;
      els.demoBanner.textContent =
        "デモ用のコードがエディタに表示されています。実機のファイルではありません。" +
        "実機に接続すると、実機のファイルで開き直します。";
    } else {
      els.demoBanner.hidden = true;
      els.demoBanner.textContent = "";
    }
  }

  function updateButtons() {
    var connected = state.connection === "connected";
    var running = state.connection === "running";
    var busy = state.connection === "connecting";
    var usable = connected || running;

    // デモ接続中は実機へ、実機接続中はデモへ切り替えられる（実行中は不可）
    els.btnConnect.disabled = busy || running || (connected && state.boardKind === "real");
    els.btnDemo.disabled = busy || running || (connected && state.boardKind === "demo");
    els.btnDisconnect.disabled = !usable;
    els.btnRefresh.disabled = !connected;
    els.btnDelete.disabled = !connected;
    els.btnSave.disabled = !connected;
    els.btnSaveRun.disabled = !connected;
    els.btnRunEditor.disabled = !connected;
    els.btnStop.disabled = !running;
    els.btnCtrlC.disabled = !usable;
    els.btnCtrlD.disabled = !connected;
    els.replInput.disabled = !connected;
    els.btnReplSend.disabled = !connected;

    if (state.connection === "disconnected") {
      els.disabledReason.textContent =
        "未接続のため、保存・実行はできません。まず「接続する」か「デモで試す」を押してください。";
    } else if (state.connection === "lost") {
      els.disabledReason.textContent =
        "接続が切れました。ケーブルを確認して、もう一度「接続する」を押してください。";
    } else if (busy) {
      els.disabledReason.textContent = "接続中です。少し待ってください。";
    } else if (running) {
      els.disabledReason.textContent = "実行中です。止めるには「止める（Ctrl-C）」を押してください。";
    } else {
      els.disabledReason.textContent = "";
    }
  }

  function showNotice(text, detail) {
    els.notice.textContent = "";
    if (text) els.notice.appendChild(document.createTextNode(text));
    if (detail) {
      var span = document.createElement("span");
      span.className = "notice-detail";
      span.textContent = "詳細: " + detail;
      els.notice.appendChild(span);
    }
    els.notice.hidden = !text && !detail;
  }

  function setDirty(dirty) {
    state.dirty = dirty;
    els.dirty.dataset.dirty = dirty ? "true" : "false";
    els.dirty.textContent = dirty ? "未保存の変更あり" : "保存済み";
  }

  function setCurrentPath(path) {
    state.currentPath = path;
    els.filename.value = path;
    els.currentFile.textContent = "現在のファイル: " + path;
    renderFileList();
  }

  /* ---------- ターミナル ---------- */

  function appendTerminal(text) {
    if (!text) return;
    els.terminal.textContent += text;
    if (els.terminal.textContent.length > 200000) {
      els.terminal.textContent = els.terminal.textContent.slice(-150000);
    }
    els.terminal.scrollTop = els.terminal.scrollHeight;
  }

  /* ---------- 接続 ---------- */

  function connect(kind) {
    // 既に同じ種類で接続済みなら何もしない（デモの再接続でファイルが初期化される事故防止）
    if (state.board && state.boardKind === kind &&
        (state.connection === "connected" || state.connection === "running")) {
      return Promise.resolve(state.info);
    }
    /*
     * エディタ内容の出所が接続先と違う場合（デモ→実機など）は、接続後に
     * 接続先のmain.pyで開き直す。未保存編集があるときは二度押しで破棄確認。
     * 実機初使用で、デモ用main.pyが「保存済み」表示のまま残り、実機の
     * main.pyをクリックしても読み込まれなかった問題への対処。
     */
    var editorFromOther = state.editorSource && state.editorSource !== kind;
    var forceReloadEditor = !!editorFromOther || els.editor.value === "" ||
      (!state.editorSource && els.editor.value !== "");
    if (state.dirty && (editorFromOther || !state.editorSource)) {
      var what = state.editorSource === "demo" ? "デモの未保存編集" : "未保存の変更";
      var dest = kind === "demo" ? "デモ" : "実機";
      if (!guardUnsaved("connect:" + kind,
        what + "があります。" + dest + "に接続するとエディタは" + dest +
        "のファイルで開き直され、変更は失われます。")) {
        return Promise.reject(new Error(
          "未保存の変更があるため接続を止めました。もう一度接続すると破棄して進みます。"));
      }
    }
    showNotice("");
    var previousBoard = (state.board && state.boardKind !== kind) ? state.board : null;
    state.boardKind = kind;
    state.board = kind === "demo" ? new Board.DemoBoard() : new Board.RealBoard();
    setConnection("connecting", kind === "demo" ? "デモボードに接続しています" : "ポートを選んでください");
    var board = state.board;
    var start = previousBoard
      ? previousBoard.disconnect().catch(function () {})
      : Promise.resolve();
    return start.then(function () {
      return board.connect({
        onUnsolicited: appendTerminal,
        onLost: function () {
          if (state.board !== board) return;
          setConnection("lost", "ボードとの接続が切れました");
          showNotice("接続が切れました。USBケーブルが抜けていないか、ボードが再起動していないか確認してください。");
        }
      });
    }).then(function () {
      return board.getInfo();
    }).then(function (info) {
      state.info = info;
      return refreshFiles().then(function () {
        // 最初だけ、main.py があれば開いてから「接続済み」にする
        // （接続済み表示の後にエディタが書き換わる競合を避ける）
        var hasMain = state.files.some(function (f) { return f.path === "main.py" && !f.dir; });
        var openMain;
        if (hasMain && forceReloadEditor) {
          openMain = openFile("main.py", true);
        } else if (!hasMain && forceReloadEditor) {
          // 接続先にmain.pyが無いのに前の出所のコードを残さない
          els.editor.value = "";
          state.savedContent = "";
          state.editorSource = kind;
          clearPlaceholders();
          setCurrentPath("main.py");
          setDirty(false);
          updateLineNumbers();
          syncEditorTracking();
          openMain = Promise.resolve();
        } else {
          openMain = Promise.resolve();
        }
        return openMain.catch(function (err) {
          // main.py が開けなくても接続自体は維持する（接続ごと落とさない）
          showNotice("接続はできましたが、main.py を開けませんでした: " +
            ((err && err.message) || err) +
            " ファイル一覧から開き直してください。");
        }).then(function () {
          var name = info.machine || info.sysname || "MicroPythonボード";
          setConnection("connected", name + " / MicroPython " + (info.implVersion || info.release || ""));
          if (forceReloadEditor && editorFromOther) {
            showNotice((kind === "demo" ? "デモ" : "実機") + "に接続し、" +
              (hasMain ? "main.py を開き直しました。" : "main.py が無いため空のエディタにしました。"));
          }
        });
      });
    }).catch(function (err) {
      // 失敗時もポートを必ず解放する（掴んだままだと次の接続が全部失敗する）
      if (board && board.disconnect) board.disconnect().catch(function () {});
      state.board = null;
      state.boardKind = null;
      setConnection("disconnected", "ボードはまだつながっていません");
      els.help.open = true;
      var described = window.KonishikiProtocol.describeConnectionError(err);
      showNotice(described.headline + "\n" + described.guidance, described.detail);
      throw err;
    });
  }

  function disconnect() {
    var board = state.board;
    state.board = null;
    state.boardKind = null;
    state.info = null;
    state.files = [];
    renderFileList();
    setConnection("disconnected", "ボードはまだつながっていません");
    if (board) return board.disconnect();
    return Promise.resolve();
  }

  /* ---------- ファイル操作 ---------- */

  function refreshFiles() {
    if (!state.board) return Promise.resolve([]);
    return state.board.listFiles().then(function (files) {
      state.files = files;
      renderFileList();
      return files;
    });
  }

  function renderFileList() {
    els.fileList.innerHTML = "";
    var visible = state.files.filter(function (f) { return !f.dir; });
    els.fileListEmpty.hidden = visible.length > 0;
    els.fileListEmpty.textContent = state.board
      ? "ボードにファイルがありません。「新規ファイル」から作れます。"
      : "接続するとファイル一覧が出ます。";
    visible.forEach(function (f) {
      var li = document.createElement("li");
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "file-item";
      btn.dataset.testid = "file-item";
      btn.dataset.path = f.path;
      btn.setAttribute("aria-label", f.path + " を開く");
      btn.setAttribute("aria-current", f.path === state.currentPath ? "true" : "false");
      var name = document.createElement("span");
      name.textContent = f.path;
      var size = document.createElement("span");
      size.className = "file-size";
      size.textContent = f.size + " B";
      btn.appendChild(name);
      btn.appendChild(size);
      btn.addEventListener("click", function () { openFileGuarded(f.path); });
      li.appendChild(btn);
      els.fileList.appendChild(li);
    });
  }

  /* 未保存の変更があるときは二度押しで確定（confirmダイアログを使わない） */
  function guardUnsaved(key, message) {
    if (!state.dirty) { state.pendingAction = null; return true; }
    if (state.pendingAction === key) { state.pendingAction = null; showNotice(""); return true; }
    state.pendingAction = key;
    showNotice(message + "（もう一度同じボタンを押すと実行します）");
    return false;
  }

  function openFileGuarded(path) {
    // 同名ファイルが開いている扱いでも読み込みをスキップしない。
    // デモのmain.pyが残った状態で実機のmain.pyをクリックしても
    // 読み込まれなかった問題への対処（常にボードから読み直す）。
    if (!guardUnsaved("open:" + path,
      "未保存の変更があります。" + path + " を開くと変更は失われます。")) return;
    openFile(path).catch(reportError);
  }

  function openFile(path, silent) {
    return state.board.readFile(path).then(function (text) {
      els.editor.value = text;
      state.savedContent = text;
      state.editorSource = state.boardKind;
      clearPlaceholders();
      setCurrentPath(path);
      setDirty(false);
      updateLineNumbers();
      syncEditorTracking();
      updateDemoBanner();
      if (!silent) showNotice("");
      return text;
    });
  }

  function newFile() {
    if (!guardUnsaved("new", "未保存の変更があります。新規ファイルにすると変更は失われます。")) return;
    var n = 1;
    var name = "untitled.py";
    var existing = {};
    state.files.forEach(function (f) { existing[f.path] = true; });
    while (existing[name]) { n++; name = "untitled" + n + ".py"; }
    els.editor.value = "";
    state.savedContent = "";
    state.editorSource = state.boardKind;
    clearPlaceholders();
    setCurrentPath(name);
    setDirty(false);
    updateLineNumbers();
    syncEditorTracking();
    updateDemoBanner();
    els.filename.focus();
    els.filename.select();
    showNotice("新しいファイルです。ファイル名を決めて「ボードに保存」を押してください。main.py にすると電源投入時に自動で動きます。");
  }

  function deleteCurrentFile() {
    var path = state.currentPath;
    if (!guardUnsaved("delete:" + path,
      "ボード上の " + path + " を消します。戻せません。")) return;
    state.board.deleteFile(path).then(function () {
      showNotice(path + " をボードから消しました。");
      return refreshFiles();
    }).catch(reportError);
  }

  /*
   * 未展開のプレースホルダ {{...}} が残っていたら保存・実行を止める。
   * 実機初使用で {{16}} {{1}} 入りの実行不能コードがmain.pyへ
   * 保存された事故の再発防止。該当箇所を選択して知らせる。
   */
  function assertNoPlaceholders(action) {
    var found = Dict.findPlaceholders(els.editor.value);
    if (!found.length) return true;
    var first = found[0];
    var message = "雛形のプレースホルダ " + first.raw + " が残っています。" +
      "値を入れてから" + action + "してください（" + action + "を止めました）。" +
      (found.length > 1 ? "ほかにも " + (found.length - 1) + " か所あります。" : "");
    showNotice(message);
    els.editor.focus();
    els.editor.setSelectionRange(first.index, first.index + first.raw.length);
    return false;
  }

  function save() {
    if (!assertNoPlaceholders("保存")) {
      return Promise.reject(new Error("未展開のプレースホルダがあるため保存を止めました。"));
    }
    var path = els.filename.value.trim();
    try {
      Board.assertSafePath(path);
    } catch (e) {
      showNotice(e.message);
      return Promise.reject(e);
    }
    var text = els.editor.value;
    return state.board.writeFile(path, text, function (done, total) {
      if (total > 1) showNotice("ボードへ保存中… " + done + " / " + total);
    }).then(function () {
      state.savedContent = text;
      state.editorSource = state.boardKind;
      setCurrentPath(path);
      setDirty(false);
      updateDemoBanner();
      showNotice(path + " をボードに保存しました。" +
        (path === "main.py" ? "電源を入れると自動で動きます。" : ""));
      return refreshFiles();
    });
  }

  /* ---------- 実行 ---------- */

  function runWith(runFn) {
    showNotice("");
    setConnection("running");
    return runFn(appendTerminal).then(function (result) {
      if (result && result.stderr && result.stderr.trim()) {
        appendTerminal(result.stderr);
        if (/KeyboardInterrupt/.test(result.stderr)) {
          showNotice("プログラムを止めました。");
        }
      }
      setConnection("connected");
      return result;
    }).catch(function (err) {
      setConnection(state.board ? "connected" : "disconnected");
      reportError(err);
      throw err;
    });
  }

  function saveAndRun() {
    return save().then(function () {
      appendTerminal("\n--- " + state.currentPath + " を実行 ---\n");
      return runWith(function (onOutput) {
        return state.board.runFile(state.currentPath, onOutput);
      });
    });
  }

  function runEditor() {
    if (!assertNoPlaceholders("実行")) {
      return Promise.reject(new Error("未展開のプレースホルダがあるため実行を止めました。"));
    }
    appendTerminal("\n--- エディタの内容を実行（未保存）---\n");
    return runWith(function (onOutput) {
      return state.board.runCode(els.editor.value, onOutput);
    });
  }

  function stop() {
    if (state.board) return state.board.stop();
    return Promise.resolve();
  }

  function reportError(err) {
    showNotice("エラー: " + err.message);
  }

  /* ---------- エディタ（行番号・インデント・補完） ---------- */

  function updateLineNumbers() {
    var lines = els.editor.value.split("\n").length;
    var out = [];
    for (var i = 1; i <= lines; i++) out.push(i);
    els.lineNumbers.textContent = out.join("\n");
    els.lineNumbers.scrollTop = els.editor.scrollTop;
  }

  function clearPlaceholders() {
    state.placeholderStops = [];
    state.placeholderIndex = -1;
  }

  function syncEditorTracking() {
    state.lastEditorValue = els.editor.value;
  }

  /*
   * テキストをカーソル位置へ挿入する。雛形のプレースホルダ
   * {{表示名=既定値}} は既定値へ展開し、最初の既定値を選択する。
   * Tab / Shift+Tab で前後の既定値へ移動して書き換えられる。
   */
  function insertAtCursor(text) {
    hideCompletion();
    var start = els.editor.selectionStart;
    var end = els.editor.selectionEnd;
    var before = els.editor.value.slice(0, start);
    var indentMatch = before.match(/(^|\n)([ \t]*)$/);
    var indent = indentMatch ? indentMatch[2] : "";
    var indented = text.split("\n").map(function (line, idx) {
      return idx === 0 || line === "" ? line : indent + line;
    }).join("\n");
    var expanded = Dict.expandPlaceholders(indented);
    els.editor.setRangeText(expanded.text, start, end, "end");
    state.placeholderStops = expanded.stops.map(function (stop) {
      return { start: start + stop.start, end: start + stop.end, label: stop.label };
    });
    state.placeholderIndex = state.placeholderStops.length ? 0 : -1;
    if (state.placeholderStops.length) {
      var first = state.placeholderStops[0];
      els.editor.setSelectionRange(first.start, first.end);
      showNotice("雛形を入れました。選択中の値（" + first.label + "）を書き換えられます。" +
        (state.placeholderStops.length > 1 ? "Tabキーで次の値へ移動します。" : ""));
    } else if (expanded.remaining.length) {
      showNotice("雛形のプレースホルダ " + expanded.remaining[0].raw +
        " に既定値がありません。値を入れてください（残っていると保存できません）。");
    }
    onEditorChanged();
    els.editor.focus();
    // onEditorChanged の後で選択を戻す（フォーカスで選択が崩れる環境対策）
    if (state.placeholderStops.length) {
      var sel = state.placeholderStops[state.placeholderIndex];
      els.editor.setSelectionRange(sel.start, sel.end);
    }
  }

  /* Tabで次のプレースホルダへ。移動できたら true */
  function movePlaceholder(direction) {
    if (!state.placeholderStops.length) return false;
    var next = state.placeholderIndex + direction;
    if (next < 0) return true; // 先頭でShift+Tabは留まる
    if (next >= state.placeholderStops.length) {
      // 最後の次はプレースホルダ移動を終える（次のTabは通常のインデント）
      var last = state.placeholderStops[state.placeholderStops.length - 1];
      clearPlaceholders();
      els.editor.setSelectionRange(last.end, last.end);
      return true;
    }
    state.placeholderIndex = next;
    var stop = state.placeholderStops[next];
    els.editor.setSelectionRange(stop.start, stop.end);
    return true;
  }

  function onEditorChanged() {
    setDirty(els.editor.value !== state.savedContent);
    state.pendingAction = null;
    updateLineNumbers();
    syncEditorTracking();
  }

  var completion = { items: [], index: 0, prefixStart: 0, prefix: "" };

  function currentWord() {
    var pos = els.editor.selectionStart;
    var before = els.editor.value.slice(0, pos);
    var m = before.match(/([A-Za-z_][\w]*|[\u3040-\u30ff\u4e00-\u9fff]+)$/);
    var prefix = m ? m[1] : "";
    var prefixStart = pos - prefix.length;
    var contextWord = null;
    if (prefixStart > 0 && before.charAt(prefixStart - 1) === ".") {
      var cm = before.slice(0, prefixStart - 1).match(/([A-Za-z_]\w*)$/);
      if (cm) contextWord = cm[1];
    } else if (before.charAt(pos - 1) === ".") {
      var dm = before.slice(0, pos - 1).match(/([A-Za-z_]\w*)$/);
      if (dm) contextWord = dm[1];
    }
    return { prefix: prefix, prefixStart: prefixStart, contextWord: contextWord };
  }

  function showCompletion() {
    var word = currentWord();
    if (!word.prefix && !word.contextWord) { hideCompletion(); return; }
    if (word.prefix.length < 1 && !word.contextWord) { hideCompletion(); return; }
    var items = Dict.search(word.prefix, word.contextWord,
      Dict.bufferSymbols(els.editor.value));
    if (!items.length) { hideCompletion(); return; }
    completion.items = items;
    completion.index = 0;
    completion.prefixStart = word.prefixStart;
    completion.prefix = word.prefix;
    renderCompletion();
    positionCompletion();
    els.completion.hidden = false;
  }

  function renderCompletion() {
    els.completion.innerHTML = "";
    completion.items.forEach(function (item, idx) {
      var li = document.createElement("li");
      li.setAttribute("role", "option");
      li.dataset.testid = "completion-item";
      li.setAttribute("aria-selected", idx === completion.index ? "true" : "false");
      li.setAttribute("aria-label", item.label + "。" + item.detail);
      var label = document.createElement("span");
      label.className = "completion-label";
      label.textContent = item.label;
      var detail = document.createElement("span");
      detail.className = "completion-detail";
      detail.textContent = item.detail;
      li.appendChild(label);
      li.appendChild(detail);
      li.addEventListener("mousedown", function (ev) {
        ev.preventDefault();
        acceptCompletion(idx);
      });
      els.completion.appendChild(li);
    });
  }

  function positionCompletion() {
    var pos = els.editor.selectionStart;
    var before = els.editor.value.slice(0, pos);
    var lineIndex = before.split("\n").length - 1;
    var lineHeight = 15 * 1.55;
    var top = 12 + (lineIndex + 1) * lineHeight - els.editor.scrollTop;
    var maxTop = els.editor.clientHeight - 60;
    els.completion.style.top = Math.max(8, Math.min(top, maxTop)) + "px";
    els.completion.style.left = "70px";
  }

  function hideCompletion() {
    els.completion.hidden = true;
    completion.items = [];
  }

  function acceptCompletion(idx) {
    var item = completion.items[idx];
    if (!item) return;
    var start = completion.prefixStart;
    var end = els.editor.selectionStart;
    hideCompletion();
    els.editor.setSelectionRange(start, end);
    insertAtCursor(item.insert);
  }

  els.editor.addEventListener("input", function () {
    if (state.placeholderStops.length) {
      state.placeholderStops = Dict.adjustStops(
        state.placeholderStops, state.lastEditorValue, els.editor.value);
    }
    onEditorChanged();
    showCompletion();
  });
  els.editor.addEventListener("scroll", function () {
    els.lineNumbers.scrollTop = els.editor.scrollTop;
    if (!els.completion.hidden) positionCompletion();
  });
  els.editor.addEventListener("click", function () {
    hideCompletion();
    // プレースホルダの外をクリックしたらTab移動モードを終える
    var pos = els.editor.selectionStart;
    var inside = state.placeholderStops.some(function (stop) {
      return pos >= stop.start && pos <= stop.end;
    });
    if (!inside) clearPlaceholders();
  });
  els.editor.addEventListener("keydown", function (ev) {
    if (!els.completion.hidden && completion.items.length) {
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        completion.index = (completion.index + 1) % completion.items.length;
        renderCompletion();
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        completion.index = (completion.index - 1 + completion.items.length) % completion.items.length;
        renderCompletion();
        return;
      }
      if (ev.key === "Enter" || ev.key === "Tab") {
        ev.preventDefault();
        acceptCompletion(completion.index);
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        hideCompletion();
        return;
      }
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      if (!movePlaceholder(ev.shiftKey ? -1 : 1)) {
        insertAtCursor("    ");
      }
    } else if (ev.key === "Enter") {
      var pos = els.editor.selectionStart;
      var before = els.editor.value.slice(0, pos);
      var lineStart = before.lastIndexOf("\n") + 1;
      var line = before.slice(lineStart);
      var indent = (line.match(/^[ \t]*/) || [""])[0];
      if (/:\s*$/.test(line)) indent += "    ";
      if (indent) {
        ev.preventDefault();
        var oldValue = els.editor.value;
        els.editor.setRangeText("\n" + indent, pos, els.editor.selectionEnd, "end");
        if (state.placeholderStops.length) {
          state.placeholderStops = Dict.adjustStops(
            state.placeholderStops, oldValue, els.editor.value);
        }
        onEditorChanged();
      }
    }
  });

  /* ---------- 雛形パネル ---------- */

  Dict.SNIPPETS.forEach(function (snip) {
    var li = document.createElement("li");
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "snippet-item";
    btn.dataset.testid = "snippet-item";
    btn.dataset.label = snip.label;
    btn.setAttribute("aria-label", "雛形「" + snip.label + "」を挿入する。" + snip.detail);
    var text = document.createElement("span");
    text.textContent = snip.label;
    var detail = document.createElement("span");
    detail.className = "snippet-detail";
    detail.textContent = snip.detail;
    text.appendChild(detail);
    btn.appendChild(text);
    btn.addEventListener("click", function () { insertAtCursor(snip.insert); });
    li.appendChild(btn);
    els.snippetList.appendChild(li);
  });

  /* ---------- ボタン配線 ---------- */

  els.btnConnect.addEventListener("click", function () { connect("real").catch(function () {}); });
  els.btnDemo.addEventListener("click", function () { connect("demo").catch(function () {}); });
  els.btnDisconnect.addEventListener("click", function () { disconnect(); });
  els.btnRefresh.addEventListener("click", function () { refreshFiles().catch(reportError); });
  els.btnNew.addEventListener("click", newFile);
  /* PCのファイルを開いてエディタへ（保存は「ボードに保存」で別途） */
  function openPcFile(file) {
    if (!file) return Promise.resolve();
    return file.text().then(function (text) {
      els.editor.value = text;
      state.savedContent = "";
      state.editorSource = "pc";
      clearPlaceholders();
      setCurrentPath(file.name);
      setDirty(true);
      updateLineNumbers();
      syncEditorTracking();
      updateDemoBanner();
      showNotice("PCのファイル「" + file.name + "」（" + file.size +
        " バイト）をエディタに入れました。ボードへはまだ書いていません。「ボードに保存」で書き込みます。");
    }).catch(reportError);
  }
  els.btnOpenPcFile.addEventListener("click", function () { els.pcFileInput.click(); });
  els.pcFileInput.addEventListener("change", function () {
    openPcFile(els.pcFileInput.files[0]);
    els.pcFileInput.value = "";
  });
  els.editor.addEventListener("dragover", function (ev) { ev.preventDefault(); });
  els.editor.addEventListener("drop", function (ev) {
    ev.preventDefault();
    if (ev.dataTransfer && ev.dataTransfer.files.length) {
      openPcFile(ev.dataTransfer.files[0]);
    }
  });
  els.btnDelete.addEventListener("click", deleteCurrentFile);
  els.btnSave.addEventListener("click", function () { save().catch(reportError); });
  els.btnSaveRun.addEventListener("click", function () { saveAndRun().catch(function () {}); });
  els.btnRunEditor.addEventListener("click", function () { runEditor().catch(function () {}); });
  els.btnStop.addEventListener("click", function () { stop(); });
  els.btnCtrlC.addEventListener("click", function () {
    if (state.board) state.board.sendControl("\x03");
  });
  els.btnCtrlD.addEventListener("click", function () {
    if (!state.board) return;
    state.board.sendControl("\x04").then(function () {
      // ソフトリセット後は情報と一覧を取り直す
      setTimeout(function () {
        if (!state.board || state.connection !== "connected") return;
        state.board.getInfo().then(function (info) {
          state.info = info;
          els.boardInfo.textContent =
            (info.machine || "MicroPythonボード") + " / MicroPython " + (info.implVersion || "");
          return refreshFiles();
        }).catch(function () {});
      }, 900);
    });
  });
  els.btnClearTerminal.addEventListener("click", function () {
    els.terminal.textContent = "";
  });
  els.replForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var line = els.replInput.value;
    els.replInput.value = "";
    if (state.board) state.board.sendReplLine(line);
  });
  els.filename.addEventListener("input", function () {
    els.currentFile.textContent = "現在のファイル: " + els.filename.value;
    state.currentPath = els.filename.value.trim();
    setDirty(true);
  });

  /* ---------- エージェント用API ---------- */

  window.konishiki = {
    version: "0.1.5",
    /* 状態をテキストで返す */
    getState: function () {
      return {
        connection: state.connection,
        boardKind: state.boardKind,
        boardInfo: els.boardInfo.textContent,
        info: state.info,
        currentPath: state.currentPath,
        dirty: state.dirty,
        editorSource: state.editorSource,
        demo: state.boardKind === "demo",
        files: state.files.map(function (f) { return f.path; })
      };
    },
    /* 実機接続。ポート選択ダイアログが出るため人間のクリック（ユーザー操作）が必要 */
    connect: function () { return connect("real"); },
    /* デモ接続。人間の操作なしで全機能を検証できる */
    connectDemo: function () { return connect("demo"); },
    disconnect: disconnect,
    listFiles: refreshFiles,
    openFile: openFile,
    readFile: function (path) { return state.board.readFile(path); },
    writeFile: function (path, text) {
      var found = Dict.findPlaceholders(text);
      if (found.length) {
        return Promise.reject(new Error(
          "未展開のプレースホルダ " + found[0].raw + " があるため書き込みを止めました。"));
      }
      return state.board.writeFile(path, text).then(function () { return refreshFiles(); });
    },
    openPcFile: function (file) { return openPcFile(file); },
    deleteFile: function (path) {
      return state.board.deleteFile(path).then(function () { return refreshFiles(); });
    },
    getEditorText: function () { return els.editor.value; },
    setEditorText: function (text) {
      els.editor.value = text;
      hideCompletion();
      clearPlaceholders();
      onEditorChanged();
    },
    setFilename: function (name) {
      els.filename.value = name;
      els.filename.dispatchEvent(new Event("input"));
    },
    save: save,
    saveAndRun: saveAndRun,
    runEditor: runEditor,
    runFile: function (path) {
      return runWith(function (onOutput) { return state.board.runFile(path, onOutput); });
    },
    stop: stop,
    sendRepl: function (line) { return state.board.sendReplLine(line); },
    /* ターミナルDOMのテキスト全文（上限20万文字で古い分から切り捨て） */
    getTerminalText: function () { return els.terminal.textContent; },
    clearTerminal: function () { els.terminal.textContent = ""; },
    insertSnippet: function (label) {
      var snip = Dict.SNIPPETS.filter(function (s) { return s.label === label; })[0];
      if (!snip) throw new Error("雛形がありません: " + label);
      insertAtCursor(snip.insert);
    },
    listSnippets: function () {
      return Dict.SNIPPETS.map(function (s) { return { label: s.label, detail: s.detail }; });
    }
  };

  /* ---------- 初期化 ---------- */

  updateLineNumbers();
  updateButtons();
  renderFileList();
  appendTerminal("こにしきへびへようこそ。「接続する」でボードへ、「デモで試す」で実機なしに試せます。\n");

  if (/[?&]demo=1\b/.test(location.search)) {
    connect("demo").catch(function () {});
  }
})();
