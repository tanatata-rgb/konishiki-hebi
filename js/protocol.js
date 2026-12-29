/*
 * こにしきへび — MicroPython raw REPL プロトコル層
 *
 * transport インターフェース:
 *   write(data: string): Promise<void>
 *   setDataHandler(fn(text: string)): void
 *   setCloseHandler(fn()): void
 *
 * raw REPL の約束事（MicroPython 公式）:
 *   Ctrl-A で raw REPL に入る → "raw REPL; CTRL-B to exit\r\n>" が返る
 *   コード + Ctrl-D を送る → "OK" + 標準出力 + \x04 + 標準エラー + \x04 + ">"
 *   Ctrl-B で通常 REPL に戻る
 */
(function (global) {
  "use strict";

  var CTRL_A = "\x01";
  var CTRL_B = "\x02";
  var CTRL_C = "\x03";
  var CTRL_D = "\x04";

  function TimeoutError(message) {
    var e = new Error(message);
    e.name = "TimeoutError";
    return e;
  }

  function RawRepl(transport, options) {
    options = options || {};
    this.transport = transport;
    this.buffer = "";
    this.waiters = [];
    this.inRaw = false;
    this.expecting = false; // 応答待ちの送信直後〜待機登録までの受信を捨てないため
    this.onUnsolicited = options.onUnsolicited || function () {};
    this.closed = false;
    var self = this;
    transport.setDataHandler(function (text) { self._onData(text); });
    transport.setCloseHandler(function () {
      self.closed = true;
      self._notify();
    });
  }

  RawRepl.prototype._onData = function (text) {
    if (!text) return;
    if (this.waiters.length === 0 && !this.inRaw && !this.expecting) {
      // 通常REPLの出力など、待っている人がいない分はそのまま画面へ
      this.onUnsolicited(text);
      return;
    }
    this.buffer += text;
    this._notify();
  };

  RawRepl.prototype._notify = function () {
    var waiters = this.waiters.slice();
    for (var i = 0; i < waiters.length; i++) waiters[i]();
  };

  /*
   * predicate(buffer) が {consumed: n, value: any} を返すまで待つ。
   * onProgress(buffer) は新しいデータが来るたび呼ばれる（実行出力の逐次表示用）。
   */
  RawRepl.prototype._waitUntil = function (predicate, timeoutMs, onProgress) {
    var self = this;
    this.expecting = true;
    return new Promise(function (resolve, reject) {
      var timer = null;
      function cleanup() {
        if (timer) clearTimeout(timer);
        var idx = self.waiters.indexOf(check);
        if (idx >= 0) self.waiters.splice(idx, 1);
        if (self.waiters.length === 0) self.expecting = false;
      }
      function check() {
        if (self.closed) {
          cleanup();
          reject(new Error("接続が切れました"));
          return;
        }
        var result;
        try {
          result = predicate(self.buffer);
        } catch (e) {
          cleanup();
          reject(e);
          return;
        }
        if (result) {
          self.buffer = self.buffer.slice(result.consumed);
          cleanup();
          resolve(result.value);
          return;
        }
        if (onProgress) onProgress(self.buffer);
      }
      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(function () {
          cleanup();
          reject(TimeoutError("ボードから応答がありません（" + Math.round(timeoutMs / 1000) + "秒）"));
        }, timeoutMs);
      }
      self.waiters.push(check);
      check();
    });
  };

  RawRepl.prototype.write = function (data) {
    return this.transport.write(data);
  };

  /* 通常REPLのプロンプト ">>> " を待つ。受信分は画面へ流す。 */
  RawRepl.prototype.waitFriendlyPrompt = function (timeoutMs) {
    var self = this;
    var shown = 0;
    return this._waitUntil(function (buf) {
      var idx = buf.indexOf(">>> ");
      if (idx < 0) return null;
      return { consumed: idx + 4, value: buf.slice(0, idx + 4) };
    }, timeoutMs, function (buf) {
      if (buf.length > shown) {
        self.onUnsolicited(buf.slice(shown));
        shown = buf.length;
      }
    }).then(function (text) {
      if (text.length > shown) self.onUnsolicited(text.slice(shown));
    });
  };

  /* 実行中プログラムを止めて通常REPLに戻す試み（接続直後用） */
  RawRepl.prototype.interruptToFriendly = function (timeoutMs) {
    var self = this;
    var deadline = Date.now() + (timeoutMs || 4000);
    function attempt() {
      self.buffer = "";
      self.expecting = true;
      self.inRaw = false;
      // 前回の接続が raw REPL のまま切れている場合に備え、Ctrl-B で通常REPLへ戻す
      return self.write(CTRL_C)
        .then(function () { return delay(150); })
        .then(function () { return self.write(CTRL_B); })
        .then(function () { return delay(150); })
        .then(function () { return self.write(CTRL_C + "\r\n"); })
        .then(function () {
          var remain = Math.max(500, deadline - Date.now());
          return self.waitFriendlyPrompt(remain);
        })
        .then(function () {
          // プロンプト後も実行中プログラムの出力が続くなら、止まっていない
          self.buffer = "";
          self.expecting = true;
          return delay(400).then(function () {
            var extra = self.buffer;
            self.buffer = "";
            self.expecting = false;
            if (/[^\s]/.test(extra) && Date.now() < deadline) {
              self.onUnsolicited(extra);
              return attempt();
            }
            if (extra) self.onUnsolicited(extra);
            return null;
          });
        });
    }
    return attempt();
  };

  RawRepl.prototype.enterRaw = function (timeoutMs) {
    var self = this;
    if (this.inRaw) return Promise.resolve();
    this.buffer = "";
    this.expecting = true;
    return this.write(CTRL_A).then(function () {
      return self._waitUntil(function (buf) {
        var idx = buf.indexOf("raw REPL; CTRL-B to exit");
        if (idx < 0) return null;
        var gt = buf.indexOf(">", idx);
        if (gt < 0) return null;
        return { consumed: gt + 1, value: true };
      }, timeoutMs || 3000);
    }).then(function () { self.inRaw = true; });
  };

  RawRepl.prototype.exitRaw = function () {
    var self = this;
    if (!this.inRaw) return Promise.resolve();
    this.inRaw = false;
    this.buffer = "";
    this.expecting = true;
    return this.write(CTRL_B).then(function () {
      return self.waitFriendlyPrompt(3000).catch(function () { /* 戻れなくても致命ではない */ });
    });
  };

  /*
   * raw REPL でコードを実行する。
   * options.onOutput(text): 標準出力を逐次受け取る
   * options.timeoutMs: 0 なら無制限（長時間実行用。停止は Ctrl-C）
   * 戻り値: {stdout, stderr}
   */
  RawRepl.prototype.exec = function (code, options) {
    options = options || {};
    var self = this;
    var onOutput = options.onOutput || null;
    var emitted = 0; // 標準出力として画面へ流した文字数
    var headerAt = -1; // "OK" の位置（前に実行中プログラムの残り出力が混ざることがある）

    function parse(buf, final) {
      if (headerAt < 0) {
        var okIdx = buf.indexOf("OK");
        if (okIdx < 0) {
          if (buf.length > 4096) {
            throw new Error("raw REPLの応答が想定と違います: " + JSON.stringify(buf.slice(0, 40)));
          }
          return null;
        }
        headerAt = okIdx + 2;
      }
      var start = headerAt;
      var firstEot = buf.indexOf(CTRL_D, start);
      if (firstEot < 0) {
        if (onOutput && buf.length - start > emitted) {
          onOutput(buf.slice(start + emitted));
          emitted = buf.length - start;
        }
        return null;
      }
      var stdout = buf.slice(start, firstEot);
      if (onOutput && stdout.length > emitted) {
        onOutput(stdout.slice(emitted));
        emitted = stdout.length;
      }
      var secondEot = buf.indexOf(CTRL_D, firstEot + 1);
      if (secondEot < 0) return null;
      var stderr = buf.slice(firstEot + 1, secondEot);
      var gt = buf.indexOf(">", secondEot + 1);
      if (gt < 0) return null;
      return {
        consumed: gt + 1,
        value: { stdout: stdout, stderr: stderr }
      };
    }

    return this.enterRaw().then(function () {
      self.buffer = "";
      return self.write(code + CTRL_D);
    }).then(function () {
      return self._waitUntil(parse, options.timeoutMs || 0, function (buf) {
        parse(buf, false);
      });
    });
  };

  /* 実行中のプログラムへ Ctrl-C を送る */
  RawRepl.prototype.stop = function () {
    return this.write(CTRL_C);
  };

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /* ---- ボード操作用スニペット（ボード側で実行する小さなコード） ---- */

  var SNIPPETS = {
    info: [
      "import os, sys, json",
      "u = os.uname()",
      "impl = sys.implementation",
      "ver = '.'.join(str(x) for x in impl.version[:3])",
      "print(json.dumps({",
      " 'sysname': u.sysname, 'nodename': u.nodename, 'release': u.release,",
      " 'version': u.version, 'machine': u.machine,",
      " 'impl': impl.name, 'implVersion': ver,",
      " 'mpy': getattr(impl, '_mpy', None)}))"
    ].join("\n"),

    listFiles: [
      "import os, json",
      "def _walk(p, out):",
      "    try:",
      "        names = os.listdir(p if p else '/')",
      "    except OSError:",
      "        return",
      "    for n in names:",
      "        full = (p + '/' + n) if p else n",
      "        try:",
      "            st = os.stat(full)",
      "        except OSError:",
      "            continue",
      "        isdir = (st[0] & 0x4000) != 0",
      "        out.append({'path': full, 'size': st[6], 'dir': isdir})",
      "        if isdir:",
      "            _walk(full, out)",
      "_out = []",
      "_walk('', _out)",
      "print(json.dumps(_out))"
    ].join("\n")
  };

  function readFileSnippet(path) {
    return [
      "import binascii, sys",
      "print('__KH_BEGIN__')",
      "with open(" + JSON.stringify(path) + ", 'rb') as f:",
      "    while True:",
      "        chunk = f.read(768)  # 3の倍数: base64のパディングが途中に来ない",
      "        if not chunk:",
      "            break",
      "        sys.stdout.write(binascii.b2a_base64(chunk).decode())",
      "print('__KH_END__')"
    ].join("\n");
  }

  /* 書き込みは base64 を分割して追記する（大きなファイルでも1回の送信を小さく保つ） */
  function writeChunkSnippet(path, base64Chunk, truncate) {
    return [
      "import binascii",
      "with open(" + JSON.stringify(path) + ", '" + (truncate ? "wb" : "ab") + "') as f:",
      "    f.write(binascii.a2b_base64(" + JSON.stringify(base64Chunk) + "))"
    ].join("\n");
  }

  function deleteSnippet(path) {
    return "import os\nos.remove(" + JSON.stringify(path) + ")";
  }

  function runFileSnippet(path) {
    return [
      "_g = {'__name__': '__main__', '__file__': " + JSON.stringify(path) + "}",
      "with open(" + JSON.stringify(path) + ") as _f:",
      "    _src = _f.read()",
      "exec(compile(_src, " + JSON.stringify(path) + ", 'exec'), _g)"
    ].join("\n");
  }

  /* UTF-8文字列 <-> base64（日本語コメント入りコードでも壊れないように） */
  function textToBase64(text) {
    var bytes = new TextEncoder().encode(text);
    var bin = "";
    var CHUNK = 0x8000;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }

  function base64ToText(raw) {
    var text = String(raw || "");
    var begin = text.indexOf("__KH_BEGIN__");
    var end = text.indexOf("__KH_END__");
    if (begin >= 0 && end > begin) {
      text = text.slice(begin + "__KH_BEGIN__".length, end);
    }
    // base64 の行だけを拾う（実行中プログラムの出力などが混ざっても壊れない）
    var lines = text.split(/\r?\n/).filter(function (line) {
      return /^[A-Za-z0-9+/]+={0,2}$/.test(line.trim());
    });
    if (!lines.length && /[^\s]/.test(text)) {
      throw new Error("ファイルの読み取り結果を復号できませんでした。実行中プログラムを止めて、もう一度開いてください。");
    }
    // 行ごとに復号する（チャンクごとのパディング "=" が途中にあっても壊れない）
    var parts = [];
    var total = 0;
    try {
      lines.forEach(function (line) {
        var bin = atob(line.trim());
        var part = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) part[i] = bin.charCodeAt(i);
        parts.push(part);
        total += part.length;
      });
    } catch (e) {
      throw new Error("ファイルの読み取り結果を復号できませんでした。実行中プログラムを止めて、もう一度開いてください。");
    }
    var bytes = new Uint8Array(total);
    var offset = 0;
    parts.forEach(function (part) { bytes.set(part, offset); offset += part.length; });
    return new TextDecoder("utf-8").decode(bytes);
  }

  /*
   * 接続エラーを日本語の見出し＋対処案内に変換する。
   * 英語の生メッセージは detail として小さく添える用に分けて返す。
   */
  function describeConnectionError(err) {
    var message = (err && err.message) ? err.message : String(err || "");
    var detail = message;
    if (/Failed to open serial port|open.*SerialPort|NetworkError/i.test(message)) {
      return {
        headline: "接続できませんでした。シリアルポートを開けませんでした。",
        guidance: "他のタブやThonnyなど別のアプリがポートを使っている可能性があります。" +
          "そちらを切断・終了してから、もう一度「接続する」を押してください。" +
          "USBケーブルを抜き差ししてから試すのも有効です。",
        detail: detail
      };
    }
    if (/No port selected|user did not select|user cancelled|user canceled|AbortError/i.test(message)) {
      return {
        headline: "ポートが選ばれませんでした。",
        guidance: "もう一度「接続する」を押して、ボードのシリアルポートを選んでください。",
        detail: detail
      };
    }
    if (/応答がありません|timeout/i.test(message)) {
      return {
        headline: "接続できませんでした。ボードから応答がありません。",
        guidance: "ボードにMicroPythonが入っているか、データ通信できるUSBケーブルかを確認してください。" +
          "入っていない場合は下の案内（BOOTSELでUF2コピー）を見てください。" +
          "ファームウェアの書き込みはこにしきへびの役目外です。",
        detail: detail
      };
    }
    if (/Web Serialが使えません/.test(message)) {
      return {
        headline: "このブラウザでは接続できません。",
        guidance: "Chrome／Edgeで、httpsかlocalhostのページから開いてください。",
        detail: ""
      };
    }
    if (/接続が切れました/.test(message)) {
      return {
        headline: "接続が切れました。",
        guidance: "USBケーブルが抜けていないか、ボードが再起動していないか確認して、もう一度「接続する」を押してください。",
        detail: ""
      };
    }
    return {
      headline: "接続できませんでした。",
      guidance: "確認してください: (1) データ通信できるUSBケーブルか (2) 正しいポートを選んだか " +
        "(3) Thonnyなど他のアプリやタブがポートを使っていないか " +
        "(4) ボードにMicroPythonが入っているか。",
      detail: detail
    };
  }

  var api = {
    RawRepl: RawRepl,
    describeConnectionError: describeConnectionError,
    TimeoutError: TimeoutError,
    SNIPPETS: SNIPPETS,
    readFileSnippet: readFileSnippet,
    writeChunkSnippet: writeChunkSnippet,
    deleteSnippet: deleteSnippet,
    runFileSnippet: runFileSnippet,
    textToBase64: textToBase64,
    base64ToText: base64ToText,
    CTRL: { A: CTRL_A, B: CTRL_B, C: CTRL_C, D: CTRL_D },
    delay: delay
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.KonishikiProtocol = api;
})(typeof window !== "undefined" ? window : globalThis);
