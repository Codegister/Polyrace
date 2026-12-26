/* PolyTrack arcade look — stage 6 polish: HUD, menus, grade and the compare key.
 *
 * One extra script that loads before the game and is inert when missing:
 *   - injects one stylesheet (scoped under html.polyrace-arcade-look) that
 *     restyles the in-race HUD and the menus to a clean arcade style: a dark
 *     ink palette, hot amber / orange accents, a bold speed readout, a bold
 *     position and checkpoint readout, and a slimmer lap timer;
 *   - builds its own small HUD readout (.arcade-hud) that copies the digits the
 *     game already writes into its own HUD elements (speedometer, checkpoint
 *     counter, multiplayer player list) every tick. The game's own elements
 *     keep updating as before; they are only hidden by the stylesheet. Nothing
 *     in gameplay, physics, controls, the editor or multiplayer is changed;
 *   - switches the tuned colour grade, bloom and exposure in realism.js
 *     together with the HUD (PolyTrackRealism.setLook("arcade" / "legacy")).
 *
 * Compare key: F toggles the whole new look on and off at any time (race,
 * menus, editor): the stylesheet class, the readout and the realism look
 * switch together, and a small toast confirms it for a second. The choice is
 * saved in localStorage; ?look=off (or ?look=on) overrides it for one page
 * load without saving. On a touch screen without a keyboard use ?look=off or
 * PolyTrackArcadeHud.toggle() in the console.
 */
(function (global) {
  "use strict";

  var CSS_SCOPE = "polyrace-arcade-look";
  var STORAGE_KEY = "polyrace_arcade_look";
  var KEY_CODE = "KeyF";
  var STYLE_ID = "polyrace-arcade-look-style";
  var TICK_MS = 120;
  var TOAST_MS = 1300;

  // ------------------------------------------------------------ pure helpers

  /** True when the look should start on, from the URL and the saved choice. */
  function readInitial(search, stored) {
    var match = /[?&]look=([a-z0-9]+)/i.exec(String(search || ""));
    if (match) {
      var v = match[1].toLowerCase();
      if (v === "off" || v === "0" || v === "false") return false;
      if (v === "on" || v === "1" || v === "true") return true;
    }
    if (stored === "off" || stored === "0" || stored === "false") return false;
    return true;
  }

  /** "1/3" -> { passed: 1, total: 3, ratio: 0.333 }. Null when not a count. */
  function parseCounts(text) {
    var match = /(\d+)\s*\/\s*(\d+)/.exec(String(text || ""));
    if (!match) return null;
    var passed = parseInt(match[1], 10);
    var total = parseInt(match[2], 10);
    if (!(total > 0)) return null;
    var ratio = passed / total;
    if (ratio < 0) ratio = 0;
    if (ratio > 1) ratio = 1;
    return { passed: passed, total: total, ratio: ratio };
  }

  /** "2nd" or "2" -> 2. Zero when there is no number. */
  function parsePosition(text) {
    var match = /(\d+)/.exec(String(text || ""));
    return match ? parseInt(match[1], 10) : 0;
  }

  /** Position readout: "2/8"; solo is always "1/1". */
  function positionText(pos, total) {
    if (!(pos > 0) || !(total > 0) || pos > total) return "1/1";
    return pos + "/" + total;
  }

  // Exposed so the smoke tests can check the pure logic without a browser.
  global.__POLYTRACK_ARCADEHUD__ = {
    CSS_SCOPE: CSS_SCOPE,
    STORAGE_KEY: STORAGE_KEY,
    KEY_CODE: KEY_CODE,
    STYLE_ID: STYLE_ID,
    readInitial: readInitial,
    parseCounts: parseCounts,
    parsePosition: parsePosition,
    positionText: positionText,
  };

  var doc = global.document;
  if (!doc || typeof doc.createElement !== "function") return;

  // --------------------------------------------------------------------- CSS

  // Everything visual is scoped under html.polyrace-arcade-look, so removing
  // that one class restores the stage 5 look exactly. PALETTE replaces the
  // game's own colour variables, so every panel, button and menu picks up the
  // new ink/amber palette without touching the game's CSS.
  var PALETTE = [
    "html." + CSS_SCOPE + " {",
    "  --text-color: #ffffff;",
    "  --text-disabled-color: #6a7389;",
    "  --surface-color: #10131f;",
    "  --surface-secondary-color: #0a0c15;",
    "  --surface-tertiary-color: #1b2033;",
    "  --surface-transparent-color: rgba(9, 11, 19, 0.66);",
    "  --button-color: #1b2136;",
    "  --button-hover-color: #c8470c;",
    "  --button-active-color: #9c3407;",
    "  --button-disabled-color: #2a3045;",
    "  --arcade-amber: #ffb21c;",
    "  --arcade-orange: #ff5a1a;",
    "  --arcade-panel: rgba(8, 10, 18, 0.84);",
    "}",
  ].join("\n");

  var HUD_CSS = [
    /* the readout is hidden unless the look is on and a race HUD is up */
    ".arcade-hud { display: none; }",
    "html." + CSS_SCOPE + " .arcade-hud.on { display: block; }",
    "html." + CSS_SCOPE + " .arcade-hud {",
    "  position: absolute; left: 0; top: 0; width: 100%; height: 100%;",
    "  pointer-events: none; z-index: 1;",
    "  color: #ffffff; text-align: left;",
    "}",
    /* the game's own corner chips stay in the DOM (their text feeds the */
    /* readout and the speed effects) but their old boxes are hidden */
    "html." + CSS_SCOPE + " .game-ui > .speedometer-ui,",
    "html." + CSS_SCOPE + " .game-ui > .checkpoint-ui { display: none !important; }",
    "html." + CSS_SCOPE + " .arcade-chip {",
    "  position: absolute; display: flex; box-sizing: border-box;",
    "  background: linear-gradient(180deg, rgba(22, 27, 46, 0.94) 0%, rgba(8, 10, 18, 0.9) 100%);",
    "  text-shadow: 0 2px 0 rgba(0, 0, 0, 0.55);",
    "  line-height: 1;",
    "}",
    "html." + CSS_SCOPE + " .arcade-hud.up .arcade-left {",
    "  left: var(--safe-area-horizontal); top: 0;",
    "  align-items: flex-end; flex-wrap: wrap; gap: 4px 24px;",
    "  padding: 9px 38px 11px 20px;",
    "  clip-path: polygon(0 0, 100% 0, calc(100% - 20px) 100%, 0 100%);",
    "  box-shadow: inset 6px 0 0 var(--arcade-amber);",
    "}",
    "html." + CSS_SCOPE + " .arcade-hud.down .arcade-left {",
    "  left: var(--safe-area-horizontal); bottom: 0;",
    "  align-items: flex-end; flex-wrap: wrap; gap: 4px 24px;",
    "  padding: 9px 38px 11px 20px;",
    "  clip-path: polygon(0 0, calc(100% - 20px) 0, 100% 100%, 0 100%);",
    "  box-shadow: inset 6px 0 0 var(--arcade-amber);",
    "}",
    "html." + CSS_SCOPE + " .arcade-cell { display: flex; flex-direction: column; gap: 3px; }",
    "html." + CSS_SCOPE + " .arcade-label {",
    "  font-size: 15px; font-weight: bold; letter-spacing: 2px;",
    "  color: var(--arcade-amber); opacity: 0.95;",
    "}",
    "html." + CSS_SCOPE + " .arcade-big {",
    "  font-size: 46px; font-weight: bold; line-height: 0.92; letter-spacing: 0.5px;",
    "  color: #ffffff;",
    "}",
    "html." + CSS_SCOPE + " .arcade-bar {",
    "  flex-basis: 100%; height: 6px; overflow: hidden;",
    "  background: rgba(255, 255, 255, 0.14);",
    "}",
    "html." + CSS_SCOPE + " .arcade-bar > i {",
    "  display: block; width: 0%; height: 100%;",
    "  background: linear-gradient(90deg, var(--arcade-orange), var(--arcade-amber));",
    "  transition: width 0.25s ease-out;",
    "}",
    "html." + CSS_SCOPE + " .arcade-hud.up .arcade-right {",
    "  right: var(--safe-area-horizontal); top: 0;",
    "  flex-direction: column; align-items: flex-end; gap: 1px;",
    "  padding: 9px 20px 9px 36px;",
    "  clip-path: polygon(0 0, 100% 0, 100% 100%, 20px 100%);",
    "  box-shadow: inset -6px 0 0 var(--arcade-orange);",
    "}",
    "html." + CSS_SCOPE + " .arcade-hud.down .arcade-right {",
    "  right: var(--safe-area-horizontal); bottom: 0;",
    "  flex-direction: column-reverse; align-items: flex-end; gap: 1px;",
    "  padding: 9px 20px 9px 36px;",
    "  clip-path: polygon(20px 0, 100% 0, 100% 100%, 0 100%);",
    "  box-shadow: inset -6px 0 0 var(--arcade-orange);",
    "}",
    "html." + CSS_SCOPE + " .arcade-speed-row { display: flex; align-items: baseline; }",
    "html." + CSS_SCOPE + " .arcade-kmh {",
    "  font-size: 66px; line-height: 0.9;",
    "  text-shadow: 0 0 20px rgba(255, 130, 30, 0.38), 0 3px 0 rgba(0, 0, 0, 0.55);",
    "}",
    "html." + CSS_SCOPE + " .arcade-unit {",
    "  margin-left: 7px; font-size: 20px; letter-spacing: 1px; opacity: 0.65;",
    "}",
    /* toast for the compare key */
    ".arcade-toast {",
    "  position: absolute; left: 50%; top: 92px; z-index: 5;",
    "  padding: 9px 26px 9px 22px; margin: 0;",
    "  background: rgba(8, 10, 18, 0.92); color: #ffffff;",
    "  border-left: 5px solid var(--arcade-amber, #ffb21c);",
    "  font-size: 26px; letter-spacing: 2px; white-space: nowrap;",
    "  transform: translateX(-50%) skewX(-8deg);",
    "  opacity: 0; pointer-events: none;",
    "  transition: opacity 0.16s ease-out;",
    "}",
    ".arcade-toast.show { opacity: 1; }",
  ].join("\n");

  var MENU_CSS = [
    /* menus: dark carbon glass, slanted tiles, hot orange start tile */
    "html." + CSS_SCOPE + " .menu-ui {",
    "  background: radial-gradient(120% 95% at 50% 0%, rgba(24, 32, 62, 0.86) 0%, rgba(6, 8, 15, 0.94) 72%);",
    "  -webkit-backdrop-filter: blur(5px); backdrop-filter: blur(5px);",
    "}",
    "html." + CSS_SCOPE + " .menu-ui.loading-screen { background-color: #0a0c14; }",
    "html." + CSS_SCOPE + " .menu-ui > .logo {",
    "  filter: drop-shadow(0 5px 0 rgba(0, 0, 0, 0.6)) drop-shadow(0 0 26px rgba(255, 120, 30, 0.28));",
    "}",
    "html." + CSS_SCOPE + " .menu-ui .button-image {",
    "  margin: 10px 5px;",
    "  background: linear-gradient(180deg, #1d2439 0%, #0d101b 100%);",
    "  clip-path: polygon(12px 0, 100% 0, calc(100% - 12px) 100%, 0 100%);",
    "  transition: transform 0.18s ease-out, background 0.18s ease-out;",
    "}",
    "html." + CSS_SCOPE + " .menu-ui .button-image:not(:disabled):hover {",
    "  background: linear-gradient(180deg, #2a3558 0%, #111624 100%);",
    "  transform: translateY(-6px);",
    "}",
    "@media (hover: none) {",
    "  html." + CSS_SCOPE + " .menu-ui .button-image:not(:disabled):hover { transform: none; }",
    "}",
    "html." + CSS_SCOPE + " .menu-ui .button-image > p {",
    "  font-size: 26px; letter-spacing: 1px; text-shadow: 0 2px 0 rgba(0, 0, 0, 0.5);",
    "}",
    "html." + CSS_SCOPE + " .menu-ui .main-buttons-container > .button-image:last-child {",
    "  background: linear-gradient(180deg, #e0570f 0%, #b83a09 100%);",
    "}",
    "html." + CSS_SCOPE + " .menu-ui .main-buttons-container > .button-image:last-child:hover {",
    "  background: linear-gradient(180deg, #f06a1c 0%, #cc4510 100%);",
    "}",
    "html." + CSS_SCOPE + " .menu-ui > .button-bar {",
    "  background-color: rgba(8, 10, 18, 0.84);",
    "  box-shadow: inset 0 3px 0 var(--arcade-orange);",
    "}",
    "html." + CSS_SCOPE + " #ui .button {",
    "  letter-spacing: 0.5px; text-shadow: 0 2px 0 rgba(0, 0, 0, 0.45);",
    "}",
    "html." + CSS_SCOPE + " #ui h2 { letter-spacing: 1px; text-shadow: 0 2px 0 rgba(0, 0, 0, 0.4); }",
  ].join("\n");

  var RACE_CSS = [
    /* race HUD: slimmer timer, glass hint, no washed-out panels */
    "html." + CSS_SCOPE + " .game-ui .timer-ui { opacity: 1; }",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > div { width: 150px; }",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > .center { width: 180px; }",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > div > .title-container { width: 140px; height: 22px; }",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > div > .title-container > h2 {",
    "  font-size: 16px; letter-spacing: 1px; opacity: 0.75; text-shadow: none;",
    "}",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > div > .time { background-color: var(--arcade-panel); }",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > div > .time > p {",
    "  background-color: transparent; font-size: 24px; text-shadow: 0 2px 0 rgba(0, 0, 0, 0.5);",
    "}",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > .center > .time > p {",
    "  font-size: 38px; color: var(--arcade-amber);",
    "  text-shadow: 0 0 14px rgba(255, 120, 20, 0.45), 0 2px 0 rgba(0, 0, 0, 0.5);",
    "}",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > div > .time > p.green { color: #6dff6d; }",
    "html." + CSS_SCOPE + " .game-ui .timer-ui > div > .time > p.red { color: #ff6666; }",
    "html." + CSS_SCOPE + " .game-ui .hint-ui {",
    "  border-radius: 0;",
    "  background-color: rgba(8, 10, 18, 0.84);",
    "  box-shadow: inset 0 -4px 0 var(--arcade-amber);",
    "  text-shadow: 0 2px 0 rgba(0, 0, 0, 0.5);",
    "}",
    "html." + CSS_SCOPE + " .game-ui .hint-ui > .title { font-size: 28px; letter-spacing: 1px; }",
    "html." + CSS_SCOPE + " .game-ui .hint-ui > .subtitle { font-size: 22px; }",
    "html." + CSS_SCOPE + " .game-ui .touch-controls-ui button {",
    "  background-color: rgba(8, 10, 18, 0.7);",
    "}",
    "html." + CSS_SCOPE + " .game-ui .ghost-loading-ui { color: var(--arcade-amber); }",
  ].join("\n");

  var STYLESHEET = [PALETTE, HUD_CSS, MENU_CSS, RACE_CSS].join("\n\n");

  function injectStyles() {
    var old = doc.getElementById ? doc.getElementById(STYLE_ID) : null;
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLESHEET;
    (doc.head || doc.documentElement).appendChild(style);
  }

  // ------------------------------------------------------------------ state

  var now =
    global.performance && typeof global.performance.now === "function"
      ? function () {
          return global.performance.now();
        }
      : function () {
          return Date.now();
        };

  var state = {
    enabled: true,
    broken: false,
    lastError: null,
    keyPresses: 0,
    toggles: 0,
    lastToggleAt: 0,
    lastToggleSource: "",
    overlayBuilt: 0,
  };

  var ui = null; // overlay references
  var toastEl = null;
  var toastTimer = 0;
  var tickTimer = 0;
  var overlayVisible = false;

  function savedChoice() {
    try {
      return global.localStorage ? global.localStorage.getItem(STORAGE_KEY) : null;
    } catch (err) {
      return null;
    }
  }

  function saveChoice(on) {
    try {
      if (global.localStorage) global.localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
    } catch (err) {
      /* private browsing: the choice still applies to this session */
    }
  }

  // ------------------------------------------------------------ the readout

  function buildOverlay(gameUi) {
    var hud = doc.createElement("div");
    hud.className = "arcade-hud";
    hud.setAttribute("aria-hidden", "true");

    var left = doc.createElement("div");
    left.className = "arcade-chip arcade-left";

    var posCell = doc.createElement("div");
    posCell.className = "arcade-cell arcade-pos-cell";
    var posLabel = doc.createElement("span");
    posLabel.className = "arcade-label";
    posLabel.textContent = "POS";
    var posValue = doc.createElement("span");
    posValue.className = "arcade-big arcade-pos";
    posValue.textContent = "1/1";
    posCell.appendChild(posLabel);
    posCell.appendChild(posValue);

    var cpCell = doc.createElement("div");
    cpCell.className = "arcade-cell arcade-cp-cell";
    var cpLabel = doc.createElement("span");
    cpLabel.className = "arcade-label";
    cpLabel.textContent = "CP";
    var cpValue = doc.createElement("span");
    cpValue.className = "arcade-big arcade-cp";
    cpValue.textContent = "0/0";
    cpCell.appendChild(cpLabel);
    cpCell.appendChild(cpValue);

    var bar = doc.createElement("div");
    bar.className = "arcade-bar";
    var fill = doc.createElement("i");
    bar.appendChild(fill);

    left.appendChild(posCell);
    left.appendChild(cpCell);
    left.appendChild(bar);

    var right = doc.createElement("div");
    right.className = "arcade-chip arcade-right";
    var speedLabel = doc.createElement("span");
    speedLabel.className = "arcade-label";
    speedLabel.textContent = "SPEED";
    var speedRow = doc.createElement("span");
    speedRow.className = "arcade-speed-row";
    var kmh = doc.createElement("span");
    kmh.className = "arcade-big arcade-kmh";
    kmh.textContent = "0";
    var unit = doc.createElement("span");
    unit.className = "arcade-unit";
    unit.textContent = "km/h";
    speedRow.appendChild(kmh);
    speedRow.appendChild(unit);
    right.appendChild(speedLabel);
    right.appendChild(speedRow);

    hud.appendChild(left);
    hud.appendChild(right);
    gameUi.appendChild(hud);

    ui = {
      gameUi: gameUi,
      hud: hud,
      left: left,
      posCell: posCell,
      pos: posValue,
      cpCell: cpCell,
      cp: cpValue,
      bar: bar,
      cpShown: true,
      leftShown: true,
      fill: fill,
      kmh: kmh,
      unit: unit,
      text: { pos: "1/1", cp: "0/0", kmh: "0", unit: "km/h" },
    };
    state.overlayBuilt++;
    return ui;
  }

  function setText(key, node, value) {
    if (ui.text[key] === value) return;
    ui.text[key] = value;
    node.textContent = value;
  }

  function hideOverlay() {
    if (overlayVisible && ui) ui.hud.classList.remove("on");
    overlayVisible = false;
  }

  function showOverlay() {
    if (!overlayVisible && ui) ui.hud.classList.add("on");
    overlayVisible = true;
  }

  function tick() {
    if (!state.enabled || state.broken) {
      hideOverlay();
      return;
    }
    if (!doc.querySelector) return;

    var gameUi = doc.querySelector(".game-ui");
    var sp = doc.querySelector(".speedometer-ui");
    if (!gameUi || !sp || sp.classList.contains("hidden")) {
      hideOverlay();
      return;
    }
    var timer = doc.querySelector(".timer-ui");
    if (timer && timer.classList.contains("hidden")) {
      hideOverlay();
      return;
    }
    var pause = doc.querySelector(".pause-screen-ui");
    if (pause && !pause.classList.contains("hidden")) {
      hideOverlay();
      return;
    }

    if (!ui || ui.gameUi !== gameUi || !ui.hud.isConnected) buildOverlay(gameUi);

    // Up or bottom placement follows the game's own choice for its HUD.
    var cp = doc.querySelector(".checkpoint-ui");
    var up = cp ? cp.classList.contains("up") : true;
    var wantedClass = "arcade-hud on " + (up ? "up" : "down");
    if (ui.hud.className !== wantedClass) ui.hud.className = wantedClass;
    overlayVisible = true;

    // Speed: the digits and unit the game writes into its speedometer.
    var box = sp.querySelector(".box > .container");
    if (box && box.children.length > 0) {
      setText("kmh", ui.kmh, (box.children[0].textContent || "0").trim() || "0");
      if (box.children[1]) {
        setText("unit", ui.unit, (box.children[1].textContent || "km/h").trim() || "km/h");
      }
    }

    // Checkpoint progress: the game's own "passed/total" counter.
    var counts = null;
    if (cp && !cp.classList.contains("hidden")) {
      var span = cp.querySelector("span");
      counts = span ? parseCounts(span.textContent) : null;
    }
    if (counts) {
      setText("cp", ui.cp, counts.passed + "/" + counts.total);
      var pct = Math.round(counts.ratio * 100) + "%";
      if (ui.fill.style.width !== pct) ui.fill.style.width = pct;
    }
    var cpShown = !!counts;
    if (ui.cpShown !== cpShown) {
      ui.cpShown = cpShown;
      ui.cpCell.style.display = cpShown ? "" : "none";
      ui.bar.style.display = cpShown ? "" : "none";
    }

    // Position: from the multiplayer player list when it is on screen; solo
    // runs have one racer, so the position is 1/1. A free Test drive has
    // neither checkpoints nor opponents, so the left chip is hidden there
    // (and cannot cover the editor's toolbar).
    var pos = 1;
    var total = 1;
    var list = doc.querySelector(".player-list-ui");
    var leftShown = cpShown || !!list;
    if (ui.leftShown !== leftShown) {
      ui.leftShown = leftShown;
      ui.left.style.display = leftShown ? "" : "none";
    }
    if (list) {
      var rows = list.querySelectorAll(".content > div");
      var counted = 0;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].querySelector(".position")) counted++;
      }
      var self = list.querySelector(".content > div.self");
      var selfPos = self ? self.querySelector(".position") : null;
      var parsed = selfPos ? parsePosition(selfPos.textContent) : 0;
      if (counted > 0 && parsed > 0) {
        pos = parsed;
        total = counted;
      }
    }
    setText("pos", ui.pos, positionText(pos, total));
  }

  // ------------------------------------------------------------- the toggle

  function setEnabled(on, source) {
    on = !!on;
    state.enabled = on;
    state.toggles++;
    state.lastToggleAt = Math.round(now());
    state.lastToggleSource = source || "api";
    var root = doc.documentElement;
    if (root && root.classList) {
      if (on) root.classList.add(CSS_SCOPE);
      else root.classList.remove(CSS_SCOPE);
    }
    if (global.PolyTrackRealism && typeof global.PolyTrackRealism.setLook === "function") {
      global.PolyTrackRealism.setLook(on ? "arcade" : "legacy");
    }
    saveChoice(on);
    if (on) {
      tick();
    } else {
      hideOverlay();
    }
    showToast(on ? "ARCADE LOOK ON" : "ARCADE LOOK OFF");
    return state.enabled;
  }

  function toggle(source) {
    return setEnabled(!state.enabled, source || "toggle");
  }

  function showToast(text) {
    if (!toastEl) {
      toastEl = doc.createElement("div");
      toastEl.className = "arcade-toast";
      var host = doc.getElementById ? doc.getElementById("ui") : null;
      if (!host && doc.body) host = doc.body;
      if (host) host.appendChild(toastEl);
    }
    if (!toastEl.isConnected) {
      var hostNow = (doc.getElementById ? doc.getElementById("ui") : null) || doc.body;
      if (hostNow) hostNow.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.add("show");
    if (toastTimer) global.clearTimeout(toastTimer);
    toastTimer = global.setTimeout(function () {
      toastTimer = 0;
      if (toastEl) toastEl.classList.remove("show");
    }, TOAST_MS);
  }

  function isTyping(target) {
    if (!target || !target.tagName) return false;
    var tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    return target.isContentEditable === true;
  }

  function onKeyDown(event) {
    if (event.code !== KEY_CODE || event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTyping(event.target)) return;
    state.keyPresses++;
    toggle("key");
    // Keep the key to ourselves: the game switches its input mode on any key,
    // and comparing looks must not change the controls or the HUD layout.
    if (event.preventDefault) event.preventDefault();
    if (event.stopPropagation) event.stopPropagation();
  }

  function watchUi() {
    var host = doc.getElementById ? doc.getElementById("ui") : null;
    if (!host || typeof global.MutationObserver !== "function") return;
    var observer = new global.MutationObserver(function () {
      // A new screen was mounted: re-attach the toast host if the game
      // replaced #ui's children; the readout runs from the tick timer.
      if (toastEl && toastEl.classList.contains("show") && !toastEl.isConnected) {
        host.appendChild(toastEl);
      }
    });
    observer.observe(host, { childList: true });
  }

  // ------------------------------------------------------------------ start

  function start() {
    try {
      injectStyles();
      state.enabled = readInitial(global.location ? global.location.search : "", savedChoice());
      var root = doc.documentElement;
      if (state.enabled && root && root.classList) root.classList.add(CSS_SCOPE);
      if (global.PolyTrackRealism && typeof global.PolyTrackRealism.setLook === "function") {
        global.PolyTrackRealism.setLook(state.enabled ? "arcade" : "legacy");
      }
      watchUi();
      tickTimer = global.setInterval(function () {
        try {
          tick();
        } catch (err) {
          state.lastError = String(err && err.message ? err.message : err);
        }
      }, TICK_MS);
      if (!state.enabled) state.lastToggleSource = "start-off";
      tick();
    } catch (err) {
      state.broken = true;
      state.lastError = String(err && err.message ? err.message : err);
      if (doc.documentElement && doc.documentElement.classList) {
        doc.documentElement.classList.remove(CSS_SCOPE);
      }
    }
  }

  global.addEventListener("keydown", onKeyDown, true);
  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }

  // ----------------------------------------------------------------- expose

  function stats() {
    var realism = global.PolyTrackRealism;
    return {
      enabled: state.enabled,
      broken: state.broken,
      lastError: state.lastError,
      key: KEY_CODE,
      styleInjected: !!(doc.getElementById && doc.getElementById(STYLE_ID)),
      classOn: !!(doc.documentElement && doc.documentElement.classList.contains(CSS_SCOPE)),
      look: realism && realism.look ? realism.look : null,
      exposure: realism && realism.config ? realism.config.exposure : null,
      bloomThreshold: realism && realism.config ? realism.config.bloomThreshold : null,
      overlayBuilt: state.overlayBuilt,
      overlayVisible: overlayVisible,
      overlay: ui
        ? {
            up: ui.hud.classList.contains("up"),
            pos: ui.text.pos,
            cp: ui.text.cp,
            kmh: ui.text.kmh,
            unit: ui.text.unit,
            cpVisible: ui.cpCell.style.display !== "none",
            leftVisible: ui.left.style.display !== "none",
            bar: ui.fill.style.width,
          }
        : null,
      keyPresses: state.keyPresses,
      toggles: state.toggles,
      lastToggleSource: state.lastToggleSource,
      lastToggleAt: state.lastToggleAt,
    };
  }

  global.PolyTrackArcadeHud = {
    enable: function () {
      return setEnabled(true, "api");
    },
    disable: function () {
      return setEnabled(false, "api");
    },
    toggle: function () {
      return toggle("api");
    },
    setEnabled: function (on) {
      return setEnabled(on, "api");
    },
    refresh: function () {
      try {
        tick();
      } catch (err) {
        state.lastError = String(err && err.message ? err.message : err);
      }
      return stats();
    },
    stats: stats,
    get enabled() {
      return state.enabled;
    },
    get broken() {
      return state.broken;
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
