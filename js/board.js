/*
 * こにしきへび — ボード接続層
 * RealBoard: Web Serial + raw REPL
 * DemoBoard: 実機なしの模擬ボード（?demo=1 / 「デモで試す」）
 * どちらも同じインターフェースを持つ。
 */
(function (global) {
  "use strict";
  var P = global.KonishikiProtocol;

  function assertSafePath(path) {
    if (!path || path.indexOf("..") >= 0 || path.charAt(0) === "/" || path.indexOf("\\") >= 0) {
      throw new Error("ファイル名が不正です: " + path);
    }
    if (!/^[A-Za-z0-9_.\-/]+$/.test(path)) {
      throw new Error("ファイル名に使えるのは英数字と _ . - / です: " + path);
    }
  }

  /* ---------------- Web Serial トランスポート ---------------- */

  function SerialTransport(port) {
    this.port = port;
    this.reader = null;
    this.writer = null;
    this.dataHandler = function () {};
    this.closeHandler = function () {};
    this.closing = false;
    this.encoder = new TextEncoder();
  }
  SerialTransport.prototype.setDataHandler = function (fn) { this.dataHandler = fn; };
  SerialTransport.prototype.setCloseHandler = function (fn) { this.closeHandler = fn; };

  SerialTransport.prototype.open = function () {
    var self = this;
    return this.port.open({ baudRate: 115200 }).then(function () {
      self.writer = self.port.writable.getWriter();
      self.reader = self.port.readable.getReader();
      var decoder = new TextDecoder();
      (function pump() {
        self.reader.read().then(function (result) {
          if (result.done) {
            if (!self.closing) self.closeHandler();
            return;
          }
          self.dataHandler(decoder.decode(result.value, { stream: true }));
          pump();
        }).catch(function () {
          if (!self.closing) self.closeHandler();
        });
      })();
    });
  };

  SerialTransport.prototype.write = function (data) {
    if (!this.writer) return Promise.reject(new Error("ポートが開いていません"));
    return this.writer.write(this.encoder.encode(data));
  };

  SerialTransport.prototype.close = function () {
    var self = this;
    this.closing = true;
    var steps = [];
    if (this.reader) {
      steps.push(this.reader.cancel().catch(function () {}).then(function () {
        try { self.reader.releaseLock(); } catch (e) {}
      }));
    }
    return Promise.all(steps).then(function () {
      if (self.writer) {
        try { self.writer.releaseLock(); } catch (e) {}
      }
      return self.port.close().catch(function () {});
    });
  };

  /* ---------------- 実機ボード ---------------- */

  function RealBoard() {
    this.kind = "real";
    this.transport = null;
    this.repl = null;
    this.queue = Promise.resolve();
    this.onUnsolicited = function () {};
    this.onLost = function () {};
    this.running = false;
  }

  RealBoard.prototype._enqueue = function (fn) {
    var run = this.queue.then(fn, fn);
    this.queue = run.then(function () {}, function () {});
    return run;
  };

  RealBoard.prototype.connect = function (callbacks) {
    var self = this;
    this.onUnsolicited = callbacks.onUnsolicited;
    this.onLost = callbacks.onLost;
    if (!("serial" in navigator)) {
      return Promise.reject(new Error(
        "このブラウザではWeb Serialが使えません。Chrome／Edgeで、httpsかlocalhostのページから開いてください。"));
    }
    return navigator.serial.requestPort().then(function (port) {
      self.transport = new SerialTransport(port);
      self.repl = new P.RawRepl(self.transport, {
        onUnsolicited: function (text) { self.onUnsolicited(text); }
      });
      var lost = false;
      var origClose = self.transport.closeHandler;
      self.transport.setCloseHandler(function () {
        if (!lost) { lost = true; self.onLost(); }
      });
      return self.transport.open();
    }).then(function () {
      // 実行中プログラムがあれば止めて、通常REPLの応答を確認する
      return self.repl.interruptToFriendly(8000);
    }).catch(function (err) {
      var cleanup = self.transport ? self.transport.close() : Promise.resolve();
      return cleanup.then(function () { throw err; });
    });
  };

  RealBoard.prototype.disconnect = function () {
    var self = this;
    if (!this.transport) return Promise.resolve();
    var finish = function () { return self.transport.close(); };
    if (this.repl && this.repl.inRaw) {
      return this.repl.exitRaw().then(finish, finish);
    }
    return finish();
  };

  RealBoard.prototype._execChecked = function (code, options) {
    return this.repl.exec(code, options || {}).then(function (result) {
      if (result.stderr && result.stderr.trim()) {
        throw new Error(result.stderr.trim());
      }
      return result.stdout;
    });
  };

  RealBoard.prototype.getInfo = function () {
    var self = this;
    return this._enqueue(function () {
      return self._execChecked(P.SNIPPETS.info, { timeoutMs: 5000 }).then(function (out) {
        return JSON.parse(out.trim().split("\n").pop());
      });
    });
  };

  RealBoard.prototype.listFiles = function () {
    var self = this;
    return this._enqueue(function () {
      return self._execChecked(P.SNIPPETS.listFiles, { timeoutMs: 10000 }).then(function (out) {
        return JSON.parse(out.trim().split("\n").pop());
      });
    });
  };

  RealBoard.prototype.readFile = function (path) {
    var self = this;
    assertSafePath(path);
    return this._enqueue(function () {
      return self._execChecked(P.readFileSnippet(path), { timeoutMs: 30000 }).then(function (out) {
        return P.base64ToText(out);
      });
    });
  };

  RealBoard.prototype.writeFile = function (path, text, onProgress) {
    var self = this;
    assertSafePath(path);
    return this._enqueue(function () {
      var b64 = P.textToBase64(text);
      var CHUNK = 1024;
      var chunks = [];
      for (var i = 0; i < b64.length; i += CHUNK) chunks.push(b64.slice(i, i + CHUNK));
      if (chunks.length === 0) chunks.push("");
      var dirs = path.split("/").slice(0, -1);
      var chain = Promise.resolve();
      if (dirs.length) {
        var mkdirCode = "import os\n" + dirs.map(function (d, idx) {
          var p = dirs.slice(0, idx + 1).join("/");
          return "try:\n    os.mkdir(" + JSON.stringify(p) + ")\nexcept OSError:\n    pass";
        }).join("\n");
        chain = chain.then(function () {
          return self._execChecked(mkdirCode, { timeoutMs: 5000 });
        });
      }
      chunks.forEach(function (chunk, idx) {
        chain = chain.then(function () {
          if (onProgress) onProgress(idx, chunks.length);
          return self._execChecked(
            P.writeChunkSnippet(path, chunk, idx === 0), { timeoutMs: 10000 });
        });
      });
      return chain.then(function () {
        if (onProgress) onProgress(chunks.length, chunks.length);
      });
    });
  };

  RealBoard.prototype.deleteFile = function (path) {
    var self = this;
    assertSafePath(path);
    return this._enqueue(function () {
      return self._execChecked(P.deleteSnippet(path), { timeoutMs: 5000 });
    });
  };

  RealBoard.prototype.runCode = function (code, onOutput) {
    var self = this;
    return this._enqueue(function () {
      self.running = true;
      return self.repl.exec(code, { onOutput: onOutput, timeoutMs: 0 })
        .then(function (result) {
          self.running = false;
          return self.repl.exitRaw().then(function () { return result; });
        }, function (err) {
          self.running = false;
          throw err;
        });
    });
  };

  RealBoard.prototype.runFile = function (path, onOutput) {
    assertSafePath(path);
    return this.runCode(P.runFileSnippet(path), onOutput);
  };

  RealBoard.prototype.stop = function () {
    if (this.repl) return this.repl.stop();
    return Promise.resolve();
  };

  RealBoard.prototype.sendReplLine = function (line) {
    var self = this;
    var send = function () { return self.repl.write(line + "\r\n"); };
    if (this.repl.inRaw) return this.repl.exitRaw().then(send);
    return send();
  };

  RealBoard.prototype.sendControl = function (ch) {
    var self = this;
    if (ch === P.CTRL.C) return this.stop();
    // Ctrl-D（ソフトリセット）は通常REPLで送る
    var send = function () { return self.repl.write(ch); };
    if (this.repl.inRaw) return this.repl.exitRaw().then(send);
    return send();
  };

  /* ---------------- デモボード（模擬） ---------------- */

  var DEMO_MAIN = [
    "from machine import Pin",
    "import time",
    "",
    "led = Pin(\"LED\", Pin.OUT)",
    "print(\"こにしきへび デモ開始\")",
    "while True:",
    "    led.toggle()",
    "    print(\"LED 点滅中…（止めるボタンで停止）\")",
    "    time.sleep_ms(500)",
    ""
  ].join("\n");

  function DemoBoard() {
    this.kind = "demo";
    this.files = {
      "main.py": DEMO_MAIN,
      "boot.py": "# 起動時に実行されます\nprint(\"boot\")\n",
      "lib/sensor.py": "# センサー用ライブラリ（デモ）\n\ndef read():\n    return 42\n"
    };
    this.onUnsolicited = function () {};
    this.onLost = function () {};
    this.stopRequested = false;
    this.running = false;
  }

  DemoBoard.prototype.connect = function (callbacks) {
    this.onUnsolicited = callbacks.onUnsolicited;
    this.onLost = callbacks.onLost;
    var self = this;
    return P.delay(250).then(function () {
      self.onUnsolicited(
        "MicroPython v1.24.0 (demo) on 2026-12-27; RP2040-Zero with RP2040\r\n" +
        "Type \"help()\" for more information.\r\n>>> ");
    });
  };

  DemoBoard.prototype.disconnect = function () { return Promise.resolve(); };

  DemoBoard.prototype.getInfo = function () {
    return P.delay(60).then(function () {
      return {
        sysname: "rp2", nodename: "rp2", release: "1.24.0",
        version: "v1.24.0 (demo)", machine: "RP2040-Zero with RP2040（デモ）",
        impl: "micropython", implVersion: "1.24.0", mpy: 0
      };
    });
  };

  DemoBoard.prototype.listFiles = function () {
    var self = this;
    return P.delay(60).then(function () {
      var out = [{ path: "lib", size: 0, dir: true }];
      Object.keys(self.files).sort().forEach(function (path) {
        out.push({ path: path, size: new TextEncoder().encode(self.files[path]).length, dir: false });
      });
      return out;
    });
  };

  DemoBoard.prototype.readFile = function (path) {
    var self = this;
    assertSafePath(path);
    return P.delay(60).then(function () {
      if (!(path in self.files)) throw new Error("OSError: [Errno 2] ENOENT: " + path);
      return self.files[path];
    });
  };

  DemoBoard.prototype.writeFile = function (path, text, onProgress) {
    var self = this;
    assertSafePath(path);
    return P.delay(80).then(function () {
      self.files[path] = text;
      if (onProgress) onProgress(1, 1);
    });
  };

  DemoBoard.prototype.deleteFile = function (path) {
    var self = this;
    assertSafePath(path);
    return P.delay(50).then(function () {
      if (!(path in self.files)) throw new Error("OSError: [Errno 2] ENOENT: " + path);
      delete self.files[path];
    });
  };

  /* デモ用のかんたんな実行シミュレーション（print文と無限ループ点滅） */
  DemoBoard.prototype.runCode = function (code, onOutput) {
    var self = this;
    this.stopRequested = false;
    this.running = true;
    var prints = [];
    var re = /print\(\s*(?:f)?(["'])((?:(?!\1).)*)\1\s*\)/g;
    var m;
    while ((m = re.exec(code)) !== null) prints.push(m[2]);
    var loops = /while\s+True\s*:/.test(code);
    var stdout = "";
    function emit(text) { stdout += text; if (onOutput) onOutput(text); }

    var chain = Promise.resolve();
    var head = loops ? prints.slice(0, Math.max(0, prints.length - 1)) : prints;
    var loopPrint = loops && prints.length ? prints[prints.length - 1] : null;
    head.forEach(function (line) {
      chain = chain.then(function () {
        return P.delay(40).then(function () { emit(line + "\n"); });
      });
    });
    if (loops) {
      chain = chain.then(function () {
        return new Promise(function (resolve) {
          var count = 0;
          (function tick() {
            if (self.stopRequested || count >= 120) { resolve(); return; }
            count++;
            emit((loopPrint || "実行中…") + "\n");
            setTimeout(tick, 500);
          })();
        });
      });
    }
    return chain.then(function () {
      self.running = false;
      var stderr = self.stopRequested
        ? "Traceback (most recent call last):\n  File \"<stdin>\", line 1, in <module>\nKeyboardInterrupt: \n"
        : "";
      self.onUnsolicited(">>> ");
      return { stdout: stdout, stderr: stderr };
    });
  };

  DemoBoard.prototype.runFile = function (path, onOutput) {
    var self = this;
    return this.readFile(path).then(function (code) {
      return self.runCode(code, onOutput);
    });
  };

  DemoBoard.prototype.stop = function () {
    this.stopRequested = true;
    return Promise.resolve();
  };

  DemoBoard.prototype.sendReplLine = function (line) {
    var self = this;
    var out = ">>> " + line + "\r\n";
    var trimmed = line.trim();
    var result = null;
    if (/^[0-9+\-*/(). ]+$/.test(trimmed) && trimmed) {
      try { result = String(Function('"use strict"; return (' + trimmed + ")")()); } catch (e) { result = null; }
    } else if (/^print\((.*)\)$/.test(trimmed)) {
      var inner = trimmed.slice(6, -1).trim();
      var q = inner.match(/^(["'])((?:(?!\1).)*)\1$/);
      result = q ? q[2] : inner;
    } else if (trimmed === "help()") {
      result = "こにしきへび デモREPLです。print(1+1) などを試してください。";
    } else if (trimmed) {
      result = "（デモではこの式は評価しません）";
    }
    return P.delay(30).then(function () {
      self.onUnsolicited(out + (result !== null ? result + "\r\n" : "") + ">>> ");
    });
  };

  DemoBoard.prototype.sendControl = function (ch) {
    var self = this;
    if (ch === P.CTRL.C) return this.stop();
    return P.delay(30).then(function () {
      self.onUnsolicited(
        "\r\nMPY: soft reboot\r\nMicroPython v1.24.0 (demo); RP2040-Zero with RP2040\r\n>>> ");
    });
  };

  global.KonishikiBoard = {
    RealBoard: RealBoard,
    DemoBoard: DemoBoard,
    assertSafePath: assertSafePath
  };
})(window);
