/* raw REPL プロトコル層の単体テスト（モックボード）: node tests/protocol.test.js */
"use strict";
const assert = require("assert");
const P = require("../js/protocol.js");
const Dict = require("../js/dictionary.js");

/* MicroPython raw REPL の応答を模擬するモック */
function mockBoard() {
  let dataHandler = () => {};
  let closeHandler = () => {};
  let inRaw = false;
  let codeBuffer = "";
  const written = [];
  function emit(text) {
    // 分割送信でも壊れないか見るため、少しずつ流す
    let i = 0;
    (function next() {
      if (i >= text.length) return;
      const chunk = text.slice(i, i + 7);
      i += 7;
      dataHandler(chunk);
      setImmediate(next);
    })();
  }
  return {
    written,
    setDataHandler(fn) { dataHandler = fn; },
    setCloseHandler(fn) { closeHandler = fn; },
    write(data) {
      written.push(data);
      if (data === "\x01") {
        inRaw = true;
        emit("raw REPL; CTRL-B to exit\r\n>");
      } else if (data === "\x02") {
        inRaw = false;
        emit("\r\n>>> ");
      } else if (data === "\x03") {
        emit("\r\nKeyboardInterrupt\r\n>>> ");
      } else if (inRaw && data.endsWith("\x04")) {
        const code = codeBuffer + data.slice(0, -1);
        codeBuffer = "";
        if (code.includes("BOOM")) {
          emit("OK\x04Traceback (most recent call last):\nValueError: boom\n\x04>");
        } else if (code.includes("print(1+1)")) {
          emit("OK2\r\n\x04\x04>");
        } else {
          emit("OK{\"ok\":true}\r\n\x04\x04>");
        }
      } else if (inRaw) {
        codeBuffer += data;
      } else {
        emit(data.replace(/\r\n/g, "\r\n") + "echo\r\n>>> ");
      }
      return Promise.resolve();
    }
  };
}

async function main() {
  // 1. raw REPL 実行（標準出力・分割受信）
  {
    const board = mockBoard();
    const repl = new P.RawRepl(board, {});
    let streamed = "";
    const result = await repl.exec("print(1+1)", { onOutput: (t) => { streamed += t; } });
    assert.strictEqual(result.stdout, "2\r\n");
    assert.strictEqual(result.stderr, "");
    assert.strictEqual(streamed, "2\r\n");
    assert.strictEqual(repl.inRaw, true);
    await repl.exitRaw();
    assert.strictEqual(repl.inRaw, false);
    console.log("ok 1: raw exec + streaming + exitRaw");
  }

  // 2. エラー（stderr）分離
  {
    const repl = new P.RawRepl(mockBoard(), {});
    const result = await repl.exec("BOOM");
    assert.strictEqual(result.stdout, "");
    assert.ok(result.stderr.includes("ValueError: boom"));
    console.log("ok 2: stderr separation");
  }

  // 3. 連続実行（raw に入ったまま2回目）
  {
    const repl = new P.RawRepl(mockBoard(), {});
    const a = await repl.exec("print(1+1)");
    const b = await repl.exec("x = 1");
    assert.strictEqual(a.stdout, "2\r\n");
    assert.strictEqual(b.stdout, "{\"ok\":true}\r\n");
    console.log("ok 3: consecutive exec in raw mode");
  }

  // 4. 応答なしタイムアウト
  {
    const silent = {
      setDataHandler() {}, setCloseHandler() {},
      write() { return Promise.resolve(); }
    };
    const repl = new P.RawRepl(silent, {});
    await assert.rejects(() => repl.enterRaw(150), /応答がありません/);
    console.log("ok 4: timeout on no response");
  }

  // 5. base64 日本語往復
  {
    const text = "# こんにちは、こにしきへび\nprint('日本語コメント')\n";
    assert.strictEqual(P.base64ToText(P.textToBase64(text)), text);
    console.log("ok 5: base64 utf-8 roundtrip");
  }

  // 6. スニペット生成（パスがJSONエスケープされる）
  {
    assert.ok(P.readFileSnippet("lib/sensor.py").includes('"lib/sensor.py"'));
    assert.ok(P.writeChunkSnippet("main.py", "aGVsbG8=", true).includes("'wb'"));
    assert.ok(P.writeChunkSnippet("main.py", "aGVsbG8=", false).includes("'ab'"));
    assert.ok(P.SNIPPETS.info.includes("os.uname()"));
    assert.ok(P.SNIPPETS.listFiles.includes("os.listdir"));
    console.log("ok 6: board snippets");
  }

  // 7. 補完辞書
  {
    const sl = Dict.search("sl", "time", []);
    assert.ok(sl.some((e) => e.label.startsWith("sleep_ms")), "time.sl -> sleep_ms");
    const pin = Dict.search("P", "Pin", []);
    assert.ok(pin.some((e) => e.label === "PULL_UP"), "Pin.P -> PULL_UP");
    const imp = Dict.search("fr", null, []);
    assert.ok(imp.some((e) => e.label.includes("from machine import Pin")), "fr -> from machine...");
    const own = Dict.search("my", null, Dict.bufferSymbols("def my_func():\n    pass\nmy_var = 1\n"));
    assert.ok(own.some((e) => e.label === "my_func"), "buffer symbol completion");
    const snip = Dict.search("LED", null, []);
    assert.ok(snip.some((e) => e.kind === "雛形"), "snippet completion");
    assert.ok(Dict.SNIPPETS.length >= 5 && Dict.SNIPPETS.every((s) => s.detail && s.insert));
    console.log("ok 7: completion dictionary + snippets");
  }

  // 8. プレースホルダ展開（実機初使用の {{16}} {{1}} 事故の再発防止）
  {
    const neo = Dict.SNIPPETS.find((s) => s.label === "NeoPixel");
    const expanded = Dict.expandPlaceholders(neo.insert);
    assert.ok(!expanded.text.includes("{{"), "no placeholder left: " + expanded.text);
    assert.ok(expanded.text.includes("NeoPixel(Pin(16), 1)"), expanded.text);
    assert.deepStrictEqual(
      expanded.stops.map((st) => expanded.text.slice(st.start, st.end)), ["16", "1"]);
    assert.deepStrictEqual(expanded.stops.map((st) => st.label), ["ピン番号", "LEDの個数"]);
    // 全雛形・全補完候補が既定値へ展開でき、未展開が残らない
    for (const snip of Dict.SNIPPETS) {
      const e = Dict.expandPlaceholders(snip.insert);
      assert.strictEqual(e.remaining.length, 0, snip.label + " remaining");
      assert.ok(!e.text.includes("{{"), snip.label);
    }
    for (const entry of Dict.ENTRIES) {
      const e = Dict.expandPlaceholders(entry.insert);
      assert.strictEqual(e.remaining.length, 0, entry.label + " remaining");
      assert.ok(!e.text.includes("{{"), entry.label);
    }
    // 既定値なしの数値プレースホルダは値自体へ展開、説明だけのものは残して検出
    assert.strictEqual(Dict.expandPlaceholders("Pin({{16}}), {{1}}").text, "Pin(16), 1");
    const left = Dict.expandPlaceholders("Pin({{ピン番号}})");
    assert.strictEqual(left.remaining.length, 1);
    assert.strictEqual(Dict.findPlaceholders("Pin({{16}})").length, 1);
    assert.strictEqual(Dict.findPlaceholders("Pin(16)").length, 0);
    console.log("ok 8: placeholder expansion + detection");
  }

  // 9. プレースホルダ位置の編集追従（Tab移動用）
  {
    const neo = Dict.SNIPPETS.find((s) => s.label === "NeoPixel");
    const expanded = Dict.expandPlaceholders(neo.insert);
    // 1つ目の既定値 16 を 25 に書き換えた場合、2つ目の位置はそのまま
    const edited = expanded.text.replace("Pin(16)", "Pin(25)");
    let stops = Dict.adjustStops(expanded.stops, expanded.text, edited);
    assert.strictEqual(edited.slice(stops[0].start, stops[0].end), "25");
    assert.strictEqual(edited.slice(stops[1].start, stops[1].end), "1");
    // 1つ目を 100 に伸ばすと2つ目が後ろへずれる
    const edited2 = edited.replace("Pin(25)", "Pin(100)");
    stops = Dict.adjustStops(stops, edited, edited2);
    assert.strictEqual(edited2.slice(stops[0].start, stops[0].end), "100");
    assert.strictEqual(edited2.slice(stops[1].start, stops[1].end), "1");
    console.log("ok 9: placeholder stops adjust on edit");
  }

  // 10. 接続エラーの日本語案内
  {
    const busy = P.describeConnectionError(new Error(
      "Failed to execute 'open' on 'SerialPort': Failed to open serial port."));
    assert.ok(busy.headline.includes("シリアルポートを開けませんでした"), busy.headline);
    assert.ok(busy.guidance.includes("他のタブ"), busy.guidance);
    assert.ok(busy.detail.includes("Failed to open serial port"), busy.detail);
    const cancelled = P.describeConnectionError(new Error("No port selected by the user."));
    assert.ok(cancelled.headline.includes("ポートが選ばれませんでした"), cancelled.headline);
    const silent = P.describeConnectionError(new Error("ボードから応答がありません（4秒）"));
    assert.ok(silent.guidance.includes("MicroPython"), silent.guidance);
    console.log("ok 10: connection error guidance in Japanese");
  }

  // 11. 実行中プログラムの残り出力が混ざっても壊れない（2026-12-29 実機事故）
  {
    // OK の前に mode=... のような残り出力が来る raw 応答
    let handler = () => {};
    const junky = {
      setDataHandler(fn) { handler = fn; },
      setCloseHandler() {},
      write(data) {
        if (data === "\x01") setImmediate(() => handler("mode=classic fps=22\r\nraw REPL; CTRL-B to exit\r\n>"));
        else if (data.endsWith("\x04")) setImmediate(() => handler("mode=classic fps=22\r\nOKhello\r\n\x04\x04>"));
        return Promise.resolve();
      }
    };
    const repl = new P.RawRepl(junky, {});
    const result = await repl.exec("print('hello')");
    assert.strictEqual(result.stdout, "hello\r\n");
    // ファイル読み取り: マーカー外の出力と混ざった base64
    const b64 = P.textToBase64("print('門松')\n");
    const mixed = "mode=classic fps=22\r\n__KH_BEGIN__\r\n" + b64 + "\r\n__KH_END__\r\nmode=classic";
    assert.strictEqual(P.base64ToText(mixed), "print('門松')\n");
    assert.throws(() => P.base64ToText("mode=classic fps=22"), /復号できません/);
    console.log("ok 11: junk output before OK / around base64 tolerated");
  }

  // 12. 接続時: プロンプト後も出力が続くなら Ctrl-C を繰り返す
  {
    let handler = () => {};
    let ctrlCCount = 0;
    const noisy = {
      setDataHandler(fn) { handler = fn; },
      setCloseHandler() {},
      write(data) {
        if (data.includes("\x03")) {
          ctrlCCount++;
          if (ctrlCCount <= 2) {
            // 1回目はプロンプトを返してもプログラム出力が続く
            setImmediate(() => handler("\r\n>>> "));
            setTimeout(() => handler("mode=classic fps=22\r\n"), 50);
          } else {
            setImmediate(() => handler("\r\n>>> "));
          }
        }
        return Promise.resolve();
      }
    };
    const repl = new P.RawRepl(noisy, { onUnsolicited() {} });
    await repl.interruptToFriendly(5000);
    assert.ok(ctrlCCount >= 3, "retried Ctrl-C, count=" + ctrlCCount);
    console.log("ok 12: interrupt retries while program keeps printing");
  }

  // 13. チャンク分割base64（512バイト=3の倍数でないため途中に "=" が来る）の復号
  {
    const text = "x".repeat(5000) + "\n# 門松\n";
    const bytes = new TextEncoder().encode(text);
    let out = "__KH_BEGIN__\r\n";
    for (let i = 0; i < bytes.length; i += 512) {
      out += Buffer.from(bytes.subarray(i, i + 512)).toString("base64") + "\n";
    }
    out += "__KH_END__\r\n";
    assert.strictEqual(P.base64ToText(out), text);
    assert.ok(P.readFileSnippet("main.py").includes("f.read(768)"));
    console.log("ok 13: chunked base64 with mid padding decodes");
  }

  console.log("ALL TESTS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
