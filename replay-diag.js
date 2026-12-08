/* PolyTrack ghost replay diagnostic.
 *
 * Inert unless the page is opened with ?replaydiag=1. It reads the ghost replay
 * buffers (through PolyTrackReplayDiag.register in main.bundle.js) and shows,
 * once per second while a ghost is being played or watched:
 *
 *   - keyframes kept and their estimated retained bytes, next to the same
 *     states stored the old way (one per simulated millisecond),
 *   - simulated milliseconds produced per second, applied states per second and
 *     per rendered frame, and how many times fewer states that is,
 *   - samples the worker had not produced yet (misses) and teleport/scrub snaps,
 *   - a session total and a copyable JSON export.
 *
 * On iOS Safari there is no heap API, so "kept" is an estimate of the retained
 * keyframe data (numbers/booleans 8 bytes, strings 2 per character, 8 per
 * property) rather than a heap reading. Both "kept" and "old" use the same
 * per-state measure, so the saving ratio is comparable on the device.
 *
 * Usage:
 *   ?replaydiag=1                      ... play a long PB, then watch it
 *   ?replaydiag=1&perfab=1             ... alongside the frame-time harness
 *
 * The panel never listens for game keys and does not modify the replay.
 */
(function (global) {
  "use strict";

  var CONFIG = {
    windowMs: 1000,
    maxWindows: 900
  };

  var search = "";
  try {
    search = (global.location && global.location.search) || "";
  } catch (err) {
    search = "";
  }
  var enabled = /(?:^\?|&)replaydiag(?:=|&|$)/.test(search);

  var startedAt = 0;
  var startedISO = null;
  var entries = [];
  var windows = [];
  var totals = {
    seconds: 0,
    frames: 0,
    simMs: 0,
    applied: 0,
    calls: 0,
    misses: 0,
    snaps: 0
  };
  var lastWindow = null;
  var windowStart = 0;
  var windowFrames = 0;
  var lastPaint = 0;

  var api = {
    version: 1,
    config: CONFIG,
    register: register,
    stats: stats,
    reset: reset,
    exportJSON: exportJSON,
    _rates: rates,
    _memory: memory
  };

  if (!enabled) return;
  global.PolyTrackReplayDiag = api;

  /* ------------------------------------------------------------------ */
  /* Reading the replay buffers                                          */
  /* ------------------------------------------------------------------ */
  function now() {
    return global.performance && global.performance.now
      ? global.performance.now()
      : Date.now();
  }

  function num(value) {
    return typeof value === "number" && isFinite(value) ? value : 0;
  }

  function snapshot(replay) {
    var s;
    try {
      s = replay.stats();
    } catch (err) {
      return null;
    }
    if (!s || typeof s !== "object") return null;
    return {
      frames: num(s.frames),
      keyframes: num(s.keyframes),
      retained: num(s.retained),
      calls: num(s.calls),
      applied: num(s.applied),
      snaps: num(s.snaps),
      misses: num(s.misses)
    };
  }

  function replayOf(entry) {
    return entry.ref ? entry.ref.deref() : entry.strong;
  }

  function register(replay) {
    if (!replay || typeof replay.stats !== "function") return false;
    for (var i = 0; i < entries.length; i++) {
      if (replayOf(entries[i]) === replay) return true;
    }
    var first = snapshot(replay);
    if (!first) return false;
    var entry = { last: first };
    if (typeof WeakRef !== "undefined") {
      // A weak reference means the diagnostic can never keep an old ghost's
      // tens of megabytes alive after a new PB replaces it.
      entry.ref = new WeakRef(replay);
    } else {
      entry.strong = replay;
      while (entries.length >= 4) entries.shift();
    }
    entries.push(entry);
    return true;
  }

  function take() {
    var list = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var replay = replayOf(entry);
      if (!replay) {
        entries.splice(i, 1);
        i -= 1;
        continue;
      }
      var next = snapshot(replay);
      if (!next) continue;
      list.push({ prev: entry.last, next: next });
      entry.last = next;
    }
    return list;
  }

  function liveSnapshots() {
    var list = [];
    for (var i = 0; i < entries.length; i++) {
      var replay = replayOf(entries[i]);
      if (!replay) continue;
      var s = snapshot(replay);
      if (s) list.push(s);
    }
    return list;
  }

  function rates(list, frames, seconds) {
    var simMs = 0;
    var applied = 0;
    var calls = 0;
    var misses = 0;
    var snaps = 0;
    var keyframes = 0;
    var added = 0;
    var retained = 0;
    var recorded = 0;
    for (var i = 0; i < list.length; i++) {
      var prev = list[i].prev;
      var next = list[i].next;
      simMs += Math.max(0, next.frames - prev.frames);
      applied += Math.max(0, next.applied - prev.applied);
      calls += Math.max(0, next.calls - prev.calls);
      misses += Math.max(0, next.misses - prev.misses);
      snaps += Math.max(0, next.snaps - prev.snaps);
      keyframes += next.keyframes;
      added += Math.max(0, next.keyframes - prev.keyframes);
      retained += next.retained;
      recorded += next.frames;
    }
    return {
      seconds: seconds,
      frames: frames,
      ghosts: list.length,
      simMs: simMs,
      simPerSecond: seconds > 0 ? simMs / seconds : 0,
      applied: applied,
      appliedPerSecond: seconds > 0 ? applied / seconds : 0,
      calls: calls,
      misses: misses,
      snaps: snaps,
      keyframes: keyframes,
      keyframesAdded: added,
      retained: retained,
      recordedFrames: recorded,
      perFrame: frames > 0 ? applied / frames : 0,
      oldPerFrame: frames > 0 ? simMs / frames : 0,
      savedTimes:
        applied > 0 && simMs >= applied ? simMs / applied : null
    };
  }

  function memory(list) {
    var kept = 0;
    var recorded = 0;
    var keyframes = 0;
    for (var i = 0; i < list.length; i++) {
      kept += num(list[i].retained);
      recorded += num(list[i].frames);
      keyframes += num(list[i].keyframes);
    }
    var bytesPerState = keyframes > 0 ? kept / keyframes : 0;
    var oldBytes = recorded * bytesPerState;
    return {
      ghosts: list.length,
      keyframes: keyframes,
      retainedBytes: Math.round(kept),
      oldBytes: Math.round(oldBytes),
      bytesPerState: Math.round(bytesPerState),
      savedPct:
        oldBytes > 0
          ? Math.round((1 - kept / oldBytes) * 1000) / 10
          : 0
    };
  }

  function heapMB() {
    try {
      var m = global.performance && global.performance.memory;
      return m && m.usedJSHeapSize
        ? Math.round(m.usedJSHeapSize / 1048576)
        : null;
    } catch (err) {
      return null;
    }
  }

  function copyTotals() {
    return {
      seconds: Math.round(totals.seconds * 100) / 100,
      frames: totals.frames,
      simMs: totals.simMs,
      applied: totals.applied,
      calls: totals.calls,
      misses: totals.misses,
      snaps: totals.snaps
    };
  }

  function stats() {
    var list = liveSnapshots();
    return {
      ghosts: list.length,
      replays: list,
      memory: memory(list),
      totals: copyTotals(),
      rates: lastWindow,
      windows: windows.length,
      refresh:
        totals.seconds > 0
          ? Math.round((totals.frames / totals.seconds) * 10) / 10
          : 0
    };
  }

  function reset() {
    windows.length = 0;
    lastWindow = null;
    totals = {
      seconds: 0,
      frames: 0,
      simMs: 0,
      applied: 0,
      calls: 0,
      misses: 0,
      snaps: 0
    };
    windowFrames = 0;
    windowStart = now();
    startedAt = 0;
    startedISO = null;
    for (var i = 0; i < entries.length; i++) {
      var replay = replayOf(entries[i]);
      var s = replay ? snapshot(replay) : null;
      if (s) entries[i].last = s;
    }
    updatePanel();
  }

  function exportJSON() {
    var list = liveSnapshots();
    var summary = stats();
    var payload = {
      harness: "polytrack-replay-diag/1",
      startedAt: startedISO,
      meta: {
        url: global.location ? global.location.href || null : null,
        userAgent: global.navigator ? global.navigator.userAgent : null,
        screen: global.screen
          ? { width: global.screen.width, height: global.screen.height }
          : null,
        devicePixelRatio: global.devicePixelRatio || null,
        refresh: summary.refresh,
        heapSupported: heapMB() !== null,
        byteModel:
          "numbers/booleans 8, strings 2 per char, 8 per property; estimated retained keyframe data"
      },
      memory: summary.memory,
      totals: summary.totals,
      live: list,
      windows: windows,
      lastWindow: lastWindow,
      heapMB: heapMB()
    };
    return JSON.stringify(payload, null, 2);
  }

  /* ------------------------------------------------------------------ */
  /* Window sampling                                                     */
  /* ------------------------------------------------------------------ */
  function closeWindow(ts) {
    var seconds = (ts - windowStart) / 1000;
    var frames = windowFrames;
    windowStart = ts;
    windowFrames = 0;
    if (seconds <= 0 || frames <= 0) return;
    var list = take();
    if (!list.length) {
      lastWindow = null;
      return;
    }
    var r = rates(list, frames, seconds);
    totals.seconds += seconds;
    totals.frames += frames;
    totals.simMs += r.simMs;
    totals.applied += r.applied;
    totals.calls += r.calls;
    totals.misses += r.misses;
    totals.snaps += r.snaps;
    // Windows without a live ghost (menu, boot) would only dilute the picture.
    if (r.simMs > 0 || r.calls > 0) {
      lastWindow = r;
      windows.push({
        t: Math.round((ts - startedAt) / 100) / 10,
        seconds: Math.round(seconds * 1000) / 1000,
        frames: frames,
        ghosts: r.ghosts,
        simMs: r.simMs,
        applied: r.applied,
        calls: r.calls,
        misses: r.misses,
        snaps: r.snaps,
        perFrame: Math.round(r.perFrame * 100) / 100,
        oldPerFrame: Math.round(r.oldPerFrame * 100) / 100,
        savedTimes:
          r.savedTimes === null ? null : Math.round(r.savedTimes * 100) / 100,
        retained: r.retained
      });
      if (windows.length > CONFIG.maxWindows) windows.shift();
    }
    updatePanel();
  }

  function frame(ts) {
    if (global.requestAnimationFrame) global.requestAnimationFrame(frame);
    if (!startedAt) {
      startedAt = ts;
      startedISO = new Date().toISOString();
      windowStart = ts;
      windowFrames = 0;
      return;
    }
    windowFrames += 1;
    if (ts - windowStart >= CONFIG.windowMs) closeWindow(ts);
  }

  /* ------------------------------------------------------------------ */
  /* Panel                                                               */
  /* ------------------------------------------------------------------ */
  var panel = null;
  var body = null;
  var memoryEl = null;
  var rateEl = null;
  var footEl = null;
  var jsonEl = null;
  var collapsed = false;

  function el(tag, css, text) {
    var node = global.document.createElement(tag);
    node.style.cssText = css || "";
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(labelText, handler) {
    var node = el(
      "button",
      "pointer-events:auto;touch-action:manipulation;font:inherit;color:#fff;" +
        "background:#2c3a5e;border:1px solid #4d6396;border-radius:4px;" +
        "padding:4px 7px;margin:0 4px 4px 0;cursor:pointer;",
      labelText
    );
    node.type = "button";
    node.addEventListener("click", function (event) {
      event.stopPropagation();
      handler();
    });
    return node;
  }

  function formatInt(value) {
    var text = String(Math.round(value));
    return text.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function formatFixed(value, digits) {
    return (Math.round(value * Math.pow(10, digits)) / Math.pow(10, digits)).toFixed(digits);
  }

  function mb(bytes) {
    if (!bytes) return "0 MB";
    if (bytes < 1048576) return Math.round(bytes / 1024) + " KB";
    return (bytes / 1048576).toFixed(2) + " MB";
  }

  function buildPanel() {
    panel = el(
      "div",
      "position:fixed;top:92px;left:8px;z-index:2147483647;width:274px;" +
        "box-sizing:border-box;padding:8px 9px;border-radius:6px;" +
        "background:rgba(8,14,28,.86);color:#e8eefc;border:1px solid #3b4f7a;" +
        "font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;" +
        "pointer-events:auto;user-select:text;-webkit-user-select:text;"
    );
    panel.addEventListener("pointerdown", function (event) {
      event.stopPropagation();
    });
    panel.addEventListener("touchstart", function (event) {
      event.stopPropagation();
    });

    var head = el(
      "div",
      "display:flex;justify-content:space-between;align-items:center;gap:6px;",
      ""
    );
    head.appendChild(el("strong", "letter-spacing:.04em;", "REPLAY DIAG"));
    var collapse = el(
      "button",
      "font:inherit;color:#cfe0ff;background:none;border:0;padding:0 2px;cursor:pointer;",
      "–"
    );
    collapse.type = "button";
    collapse.title = "collapse";
    collapse.addEventListener("click", function (event) {
      event.stopPropagation();
      collapsed = !collapsed;
      for (var i = 1; i < panel.children.length; i++) {
        panel.children[i].style.display = collapsed ? "none" : "";
      }
      collapse.textContent = collapsed ? "+" : "–";
      if (!collapsed) updatePanel();
    });
    head.appendChild(collapse);
    panel.appendChild(head);

    body = el("div", "margin-top:2px;white-space:pre-wrap;", "");

    memoryEl = el("div", "color:#fff;margin-top:3px;", "waiting for a ghost replay…");
    rateEl = el("div", "color:#cfe0ff;margin-top:3px;", "");
    footEl = el("div", "color:#8296b8;margin-top:4px;font-size:10px;", "");
    body.appendChild(memoryEl);
    body.appendChild(rateEl);
    body.appendChild(footEl);

    var row = el("div", "margin-top:4px;", "");
    row.appendChild(button("Copy JSON", copyJson));
    row.appendChild(button("Download", downloadJson));
    row.appendChild(button("Reset", reset));
    body.appendChild(row);

    jsonEl = el(
      "textarea",
      "display:none;width:100%;height:130px;margin-top:6px;box-sizing:border-box;" +
        "font:10px/1.3 ui-monospace,Menlo,monospace;background:#0b1220;" +
        "color:#dbe6fb;border:1px solid #3b4f7a;border-radius:4px;",
      ""
    );
    jsonEl.readOnly = true;
    body.appendChild(jsonEl);

    body.appendChild(
      el(
        "div",
        "color:#8296b8;margin-top:2px;font-size:10px;",
        "kept/old are estimated; ?replaydiag=1"
      )
    );

    panel.appendChild(body);
    global.document.body.appendChild(panel);
    updatePanel();
  }

  function updatePanel() {
    if (!panel || collapsed) return;
    var t = now();
    if (t - lastPaint < 200) return;
    lastPaint = t;
    var list = liveSnapshots();
    var mem = memory(list);
    var r = lastWindow;
    if (!list.length) {
      memoryEl.textContent = "waiting for a ghost replay…";
      rateEl.textContent = "";
    } else {
      memoryEl.textContent =
        "kept ≈" +
        mb(mem.retainedBytes) +
        "   old ≈" +
        mb(mem.oldBytes) +
        "\nsaved " +
        mem.savedPct +
        "%   keyframes " +
        formatInt(mem.keyframes);
      if (!r) {
        rateEl.textContent = "waiting for the ghost to move…";
      } else {
        rateEl.textContent =
          "sim " +
          formatInt(r.simPerSecond) +
          " ms/s   states " +
          formatFixed(r.appliedPerSecond, 1) +
          "/s" +
          "\n" +
          formatFixed(r.perFrame, 2) +
          " states/frame   " +
          (r.savedTimes === null ? "—" : formatFixed(r.savedTimes, 1) + "× fewer") +
          "\n" +
          "misses " +
          r.misses +
          "   snaps " +
          r.snaps;
      }
    }
    footEl.textContent =
      "session " +
      formatFixed(totals.seconds, 0) +
      "s · " +
      formatInt(totals.applied) +
      " states · " +
      formatInt(totals.simMs) +
      " sim ms";
  }

  function setStatus(text) {
    if (!footEl) return;
    footEl.textContent = text;
  }

  function copyJson() {
    var text = exportJSON();
    if (jsonEl) {
      jsonEl.value = text;
      jsonEl.style.display = "block";
      jsonEl.focus();
      jsonEl.select();
    }
    var clipboard = global.navigator && global.navigator.clipboard;
    if (clipboard && clipboard.writeText) {
      clipboard.writeText(text).then(
        function () {
          setStatus("JSON copied to the clipboard");
        },
        function () {
          setStatus("select the text below and copy");
        }
      );
    } else {
      setStatus("select the text below and copy");
    }
  }

  function downloadJson() {
    try {
      var blob = new Blob([exportJSON()], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var a = global.document.createElement("a");
      var date = new Date();
      var stamp =
        date.getFullYear() +
        ("0" + (date.getMonth() + 1)).slice(-2) +
        ("0" + date.getDate()).slice(-2) +
        "-" +
        ("0" + date.getHours()).slice(-2) +
        ("0" + date.getMinutes()).slice(-2);
      a.href = url;
      a.download = "polytrack-replay-diag-" + stamp + ".json";
      a.style.display = "none";
      global.document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        URL.revokeObjectURL(url);
        a.parentNode && a.parentNode.removeChild(a);
      }, 1000);
    } catch (err) {
      setStatus("download unavailable, use Copy JSON");
    }
  }

  if (global.document && global.document.body) buildPanel();
  if (global.requestAnimationFrame) global.requestAnimationFrame(frame);
  if (global.setInterval) global.setInterval(updatePanel, 250);
})(typeof window !== "undefined" ? window : this);
