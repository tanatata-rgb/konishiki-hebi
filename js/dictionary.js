/*
 * こにしきへび — 補完辞書と雛形（最小セット）
 * insert 内の {{表示名=既定値}} は挿入時に既定値へ展開され、その範囲が
 * 選択される（Tabで次のプレースホルダへ移動）。未展開の {{...}} が
 * エディタに残ったまま保存・実行することは app.js 側で止める。
 * context は「ドットの直前の語」で絞り込むためのキー（例: "machine." の後）。
 */
(function (global) {
  "use strict";

  var ENTRIES = [
    /* --- import 系 --- */
    { label: "from machine import Pin", insert: "from machine import Pin", detail: "ピンの入出力を使う", kind: "import" },
    { label: "from machine import PWM", insert: "from machine import PWM", detail: "PWM（モーター・サーボ・明るさ）を使う", kind: "import" },
    { label: "from machine import ADC", insert: "from machine import ADC", detail: "アナログ入力（電圧を読む）を使う", kind: "import" },
    { label: "from machine import I2C", insert: "from machine import I2C", detail: "I2Cセンサー等を使う", kind: "import" },
    { label: "import time", insert: "import time", detail: "待つ・時間を測る", kind: "import" },
    { label: "import neopixel", insert: "import neopixel", detail: "NeoPixel（WS2812）を使う", kind: "import" },
    { label: "import os", insert: "import os", detail: "ファイル一覧などのOS機能", kind: "import" },
    { label: "import sys", insert: "import sys", detail: "システム情報", kind: "import" },
    { label: "import rp2", insert: "import rp2", detail: "RP2040/RP2350固有機能（PIO等）", kind: "import" },

    /* --- よく使う文 --- */
    { label: "print()", insert: "print({{表示したいもの='こんにちは'}})", detail: "画面に表示する", kind: "関数" },
    { label: "while True:", insert: "while True:\n    {{繰り返す処理=pass}}", detail: "ずっと繰り返す", kind: "文" },
    { label: "for i in range():", insert: "for i in range({{回数=10}}):\n    {{繰り返す処理=pass}}", detail: "決めた回数だけ繰り返す", kind: "文" },
    { label: "if :", insert: "if {{条件=True}}:\n    {{成り立つときの処理=pass}}", detail: "条件で分ける", kind: "文" },
    { label: "def ():", insert: "def {{名前=my_func}}():\n    {{処理=pass}}", detail: "関数を作る", kind: "文" },
    { label: "try: / except:", insert: "try:\n    {{試す処理=pass}}\nexcept Exception as e:\n    print(e)", detail: "エラーで止まらないようにする", kind: "文" },

    /* --- time. の後 --- */
    { label: "sleep_ms(ms)", insert: "sleep_ms({{ミリ秒=500}})", detail: "ミリ秒待つ（1000で1秒）", kind: "time", context: "time" },
    { label: "sleep_us(us)", insert: "sleep_us({{マイクロ秒=100}})", detail: "マイクロ秒待つ", kind: "time", context: "time" },
    { label: "sleep(s)", insert: "sleep({{秒=1}})", detail: "秒待つ", kind: "time", context: "time" },
    { label: "ticks_ms()", insert: "ticks_ms()", detail: "起動からのミリ秒", kind: "time", context: "time" },
    { label: "ticks_diff(a, b)", insert: "ticks_diff({{新しい時刻=now}}, {{古い時刻=old}})", detail: "時刻の差（ミリ秒）", kind: "time", context: "time" },

    /* --- machine. の後 --- */
    { label: "Pin(番号, Pin.OUT)", insert: "Pin({{ピン番号=16}}, Pin.OUT)", detail: "出力ピンにする", kind: "machine", context: "machine" },
    { label: "Pin(番号, Pin.IN, Pin.PULL_UP)", insert: "Pin({{ピン番号=14}}, Pin.IN, Pin.PULL_UP)", detail: "入力ピン（内部プルアップ）", kind: "machine", context: "machine" },
    { label: "PWM(Pin(番号))", insert: "PWM(Pin({{ピン番号=16}}))", detail: "PWM出力を作る", kind: "machine", context: "machine" },
    { label: "ADC(Pin(番号))", insert: "ADC(Pin({{ピン番号=26}}))", detail: "アナログ入力を作る", kind: "machine", context: "machine" },
    { label: "I2C(0, scl=Pin(), sda=Pin())", insert: "I2C(0, scl=Pin({{SCLピン=5}}), sda=Pin({{SDAピン=4}}))", detail: "I2Cを作る", kind: "machine", context: "machine" },
    { label: "freq()", insert: "freq()", detail: "CPUクロックを見る／変える", kind: "machine", context: "machine" },
    { label: "reset()", insert: "reset()", detail: "ボードを再起動する", kind: "machine", context: "machine" },

    /* --- Pin. の後 --- */
    { label: "OUT", insert: "OUT", detail: "出力モード", kind: "Pin", context: "Pin" },
    { label: "IN", insert: "IN", detail: "入力モード", kind: "Pin", context: "Pin" },
    { label: "PULL_UP", insert: "PULL_UP", detail: "内部プルアップ抵抗", kind: "Pin", context: "Pin" },
    { label: "PULL_DOWN", insert: "PULL_DOWN", detail: "内部プルダウン抵抗", kind: "Pin", context: "Pin" },

    /* --- ピン変数のメソッド（led. など、文脈不明でも出す） --- */
    { label: "value(1)", insert: "value(1)", detail: "ピンをHIGHにする", kind: "メソッド", method: true },
    { label: "value(0)", insert: "value(0)", detail: "ピンをLOWにする", kind: "メソッド", method: true },
    { label: "value()", insert: "value()", detail: "ピンの状態を読む", kind: "メソッド", method: true },
    { label: "on()", insert: "on()", detail: "ピンをHIGHにする", kind: "メソッド", method: true },
    { label: "off()", insert: "off()", detail: "ピンをLOWにする", kind: "メソッド", method: true },
    { label: "toggle()", insert: "toggle()", detail: "ピンのHIGH/LOWを反転", kind: "メソッド", method: true },
    { label: "freq(Hz)", insert: "freq({{周波数Hz=1000}})", detail: "PWMの周波数を決める", kind: "メソッド", method: true },
    { label: "duty_u16(値)", insert: "duty_u16({{0から65535=32768}})", detail: "PWMのデューティ（0〜65535）", kind: "メソッド", method: true },
    { label: "read_u16()", insert: "read_u16()", detail: "アナログ値を読む（0〜65535）", kind: "メソッド", method: true },
    { label: "scan()", insert: "scan()", detail: "I2Cデバイスを探す", kind: "メソッド", method: true },
    { label: "write()", insert: "write()", detail: "NeoPixelに色を反映する", kind: "メソッド", method: true },

    /* --- neopixel. の後 --- */
    { label: "NeoPixel(Pin(番号), 個数)", insert: "NeoPixel(Pin({{ピン番号=16}}), {{LEDの個数=1}})", detail: "NeoPixelを作る", kind: "neopixel", context: "neopixel" },

    /* --- os. / sys. の後 --- */
    { label: "listdir()", insert: "listdir()", detail: "ファイル一覧", kind: "os", context: "os" },
    { label: "uname()", insert: "uname()", detail: "ボード情報", kind: "os", context: "os" },
    { label: "implementation", insert: "implementation", detail: "MicroPythonの版情報", kind: "sys", context: "sys" }
  ];

  /* 説明付き雛形（右パネル／補完の両方から使える） */
  var SNIPPETS = [
    {
      label: "LED点滅",
      detail: "オンボードLEDを0.5秒ごとに点滅",
      insert: "from machine import Pin\nimport time\n\nled = Pin(\"LED\", Pin.OUT)\nwhile True:\n    led.toggle()\n    time.sleep_ms(500)\n"
    },
    {
      label: "ボタン入力",
      detail: "ボタンの状態を読んで表示（プルアップ）",
      insert: "from machine import Pin\nimport time\n\nbtn = Pin({{ピン番号=14}}, Pin.IN, Pin.PULL_UP)\nwhile True:\n    print(btn.value())\n    time.sleep_ms(100)\n"
    },
    {
      label: "PWMで明るさ",
      detail: "LEDの明るさをだんだん変える",
      insert: "from machine import Pin, PWM\nimport time\n\npwm = PWM(Pin({{ピン番号=16}}))\npwm.freq(1000)\nwhile True:\n    for d in range(0, 65536, 1024):\n        pwm.duty_u16(d)\n        time.sleep_ms(10)\n"
    },
    {
      label: "サーボ",
      detail: "サーボを0度と90度へ交互に動かす（50Hz）",
      insert: "from machine import Pin, PWM\nimport time\n\nservo = PWM(Pin({{ピン番号=16}}))\nservo.freq(50)\nwhile True:\n    servo.duty_u16(1638)  # 約0.5ms\n    time.sleep_ms(1000)\n    servo.duty_u16(4915)  # 約1.5ms\n    time.sleep_ms(1000)\n"
    },
    {
      label: "アナログ入力",
      detail: "ADCの値を表示し続ける",
      insert: "from machine import Pin, ADC\nimport time\n\nadc = ADC(Pin({{ピン番号=26}}))\nwhile True:\n    print(adc.read_u16())\n    time.sleep_ms(200)\n"
    },
    {
      label: "I2Cスキャン",
      detail: "つながっているI2Cデバイスのアドレスを探す",
      insert: "from machine import Pin, I2C\n\ni2c = I2C(0, scl=Pin({{SCLピン=5}}), sda=Pin({{SDAピン=4}}))\nprint([hex(a) for a in i2c.scan()])\n"
    },
    {
      label: "NeoPixel",
      detail: "NeoPixelを赤く光らせる",
      insert: "from machine import Pin\nimport neopixel\n\nnp = neopixel.NeoPixel(Pin({{ピン番号=16}}), {{LEDの個数=1}})\nnp[0] = (64, 0, 0)\nnp.write()\n"
    }
  ];

  /*
   * 補完候補の検索。
   * prefix: 入力中の語（1文字以上）
   * contextWord: ドットの直前の語（なければ null）
   * bufferSymbols: 自分のコード内の名前 [{label, detail}]
   */
  function search(prefix, contextWord, bufferSymbols) {
    var p = (prefix || "").toLowerCase();
    var out = [];
    var i, e;
    for (i = 0; i < ENTRIES.length; i++) {
      e = ENTRIES[i];
      if (contextWord) {
        if (e.context && e.context !== contextWord) continue;
        if (!e.context && !e.method) continue;
      } else if (e.context) {
        continue;
      }
      if (e.label.toLowerCase().indexOf(p) === 0 || p === "") out.push(e);
    }
    if (!contextWord && bufferSymbols) {
      for (i = 0; i < bufferSymbols.length; i++) {
        var s = bufferSymbols[i];
        if (s.label.toLowerCase().indexOf(p) === 0 && s.label !== prefix) {
          out.push({ label: s.label, insert: s.label, detail: s.detail || "自分のコードの名前", kind: "自分の名前" });
        }
      }
    }
    if (!contextWord && p.length >= 1) {
      for (i = 0; i < SNIPPETS.length; i++) {
        if (SNIPPETS[i].label.indexOf(prefix) === 0) {
          out.push({
            label: "雛形: " + SNIPPETS[i].label,
            insert: SNIPPETS[i].insert,
            detail: SNIPPETS[i].detail,
            kind: "雛形"
          });
        }
      }
    }
    return out.slice(0, 12);
  }

  /* エディタ本文から関数名・変数名・import名を拾う */
  function bufferSymbols(text) {
    var seen = {};
    var out = [];
    var re = /^\s*(?:def\s+([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*=|import\s+([A-Za-z_]\w*)|from\s+\S+\s+import\s+([A-Za-z_]\w*))/gm;
    var m;
    while ((m = re.exec(text)) !== null) {
      var name = m[1] || m[2] || m[3] || m[4];
      if (name && !seen[name]) {
        seen[name] = true;
        out.push({ label: name, detail: m[1] ? "自分の関数" : "自分のコードの名前" });
      }
    }
    return out;
  }

  /*
   * プレースホルダ {{表示名=既定値}} の展開と検出。
   * 既定値のない {{16}} のような数値・文字列リテラルはその値自体を既定値とみなす
   * （実機初使用で {{16}} {{1}} がそのまま保存された事故の再発防止）。
   * 既定値もリテラルでもない {{ピン番号}} は展開せず残し、保存ガードで止める。
   */
  var PLACEHOLDER_RE = /\{\{([^{}]+)\}\}/g;

  function parsePlaceholder(inner) {
    var eq = inner.indexOf("=");
    if (eq >= 0) {
      return { label: inner.slice(0, eq).trim(), defaultValue: inner.slice(eq + 1) };
    }
    var trimmed = inner.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed) || /^"[^"]*"$/.test(trimmed) || /^'[^']*'$/.test(trimmed)) {
      return { label: trimmed, defaultValue: trimmed };
    }
    return { label: trimmed, defaultValue: null };
  }

  /* text 内の {{...}} をすべて返す（保存・実行ガード用） */
  function findPlaceholders(text) {
    var out = [];
    var re = new RegExp(PLACEHOLDER_RE.source, "g");
    var m;
    while ((m = re.exec(text)) !== null) {
      out.push({ raw: m[0], label: parsePlaceholder(m[1]).label, index: m.index });
    }
    return out;
  }

  /*
   * プレースホルダを既定値へ展開する。
   * 戻り値: { text, stops: [{start, end, label}], remaining: [{raw, label, index}] }
   * stops は展開後テキスト内の既定値の範囲（Tab移動・選択用）。
   */
  function expandPlaceholders(text) {
    var re = new RegExp(PLACEHOLDER_RE.source, "g");
    var out = "";
    var stops = [];
    var remaining = [];
    var last = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      var parsed = parsePlaceholder(m[1]);
      out += text.slice(last, m.index);
      if (parsed.defaultValue === null) {
        remaining.push({ raw: m[0], label: parsed.label, index: out.length });
        out += m[0];
      } else {
        stops.push({
          start: out.length,
          end: out.length + parsed.defaultValue.length,
          label: parsed.label
        });
        out += parsed.defaultValue;
      }
      last = m.index + m[0].length;
    }
    out += text.slice(last);
    return { text: out, stops: stops, remaining: remaining };
  }

  /*
   * エディタ編集（oldText→newText）に合わせて stops の位置をずらす。
   * 共通の前置・後置から編集範囲を求める素朴な差分。
   */
  function adjustStops(stops, oldText, newText) {
    if (oldText === newText) return stops;
    var prefix = 0;
    var maxPrefix = Math.min(oldText.length, newText.length);
    while (prefix < maxPrefix && oldText.charAt(prefix) === newText.charAt(prefix)) prefix++;
    var suffix = 0;
    while (suffix < Math.min(oldText.length, newText.length) - prefix &&
           oldText.charAt(oldText.length - 1 - suffix) === newText.charAt(newText.length - 1 - suffix)) {
      suffix++;
    }
    var editStart = prefix;
    var editEndOld = oldText.length - suffix;
    var delta = newText.length - oldText.length;
    return stops.map(function (stop) {
      if (stop.end <= editStart) return stop;
      if (stop.start >= editEndOld) {
        return { start: stop.start + delta, end: stop.end + delta, label: stop.label };
      }
      // 編集が stop に重なる: 終端だけ伸縮させる（置換で既定値を書き換えた場合）
      var newEnd = Math.max(stop.start, stop.end + delta);
      return { start: stop.start, end: newEnd, label: stop.label };
    });
  }

  var api = {
    ENTRIES: ENTRIES, SNIPPETS: SNIPPETS, search: search, bufferSymbols: bufferSymbols,
    findPlaceholders: findPlaceholders, expandPlaceholders: expandPlaceholders,
    adjustStops: adjustStops
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.KonishikiDictionary = api;
})(typeof window !== "undefined" ? window : globalThis);
