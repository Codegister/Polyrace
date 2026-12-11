/*
 * PolyTrack multiplayer - client layer.
 *
 * Loads after the game bundles. Responsibilities:
 *   1. read the local car's state out of the tapped simulation worker
 *   2. run a room (invite codes, presence, host) over the peer link
 *   3. stream local state ~12 Hz and keep remote players' latest state
 *   4. render the menu entry, Join/Host dialogs and lobby in the game's own
 *      visual language (see ui.css), and expose PolyTrackNet.remoteCars()
 *
 * Nothing here mutates game memory: remote cars are made available as data.
 */
(function () {
  "use strict";

  var core = window.PolyTrackRoomCore;
  var net = window.PolyTrackNet;
  if (!core || !net) {
    if (typeof console !== "undefined") {
      console.error("[PolyTrackNet] room core or worker tap missing");
    }
    return;
  }

  var config = window.POLYTRACK_MP_CONFIG || {};
  var STATE_INTERVAL_MS = 80;
  // The room core drops a peer after 7 s without a message. In a race the car
  // state beat keeps everyone alive, but a lobby has no car state to send, so
  // it needs its own heartbeat.
  var LOBBY_HEARTBEAT_MS = 2000;

  // Simulation worker protocol.
  var MSG_CONTROL_CAR = 6;
  var MSG_UPDATE_RESULT = 10;

  // Signaling (SDP/ICE) is deliberately separate from the room channel. Once
  // the data channel is open, presence, settings and the race start travel
  // peer to peer, so a public signaling relay never sees gameplay traffic.
  var signaling = null;
  var signalingModule = window.PolyTrackSignaling || null;
  var localCarId = null;
  var localState = null;
  var localFullState = null;
  var lastHeartbeatAt = 0;

  // WebRTC data plane (protocol + peer link). A signaling transport exchanges
  // SDP/ICE only; lobby presence, settings and gameplay all travel over the
  // peer-to-peer data channels, exactly as in the official 0.6.3 build.
  var link = null;
  var linkModule = window.PolyTrackLink || null;
  var protocol = window.PolyTrackProtocol || null;
  var remoteStates = {};
  var remoteInfo = {};
  var carRenderer = window.PolyTrackRemoteCars
    ? window.PolyTrackRemoteCars.createRenderer()
    : null;
  if (carRenderer && typeof carRenderer.onFactory === "function") {
    // Fires when the race screen builds its car renderer, i.e. when the
    // player is actually on the track and ready for the countdown.
    carRenderer.onFactory(function () {
      beginRaceCountdown();
    });
  }
  var renderLoop = null;
  var status = "idle";
  var statusDetail = "";
  var loop = null;

  // Race countdown: the host waits until every racer's screen is up, then
  // counts 3-2-1-GO. Input is held until GO so nobody leaves early.
  var COUNTDOWN_SECONDS = 3;
  var COUNTDOWN_LIMIT_MS = 90000;
  var raceToken = 0;
  var countdown = null;
  var countdownDoneToken = -1;
  var earlyReady = {};

  // Host dialog choices (only meaningful on the host side).
  var hostSettings = core.normalizeSettings({ mode: "casual", maxPlayers: 8, track: null });

  var selfId = readStored("polytrack-mp-id", function () {
    return (
      "p" +
      Math.random().toString(36).slice(2, 10) +
      Date.now().toString(36).slice(-4)
    );
  });
  var selfName = readStored("polytrack-mp-name", function () {
    return "Player " + selfId.slice(1, 4).toUpperCase();
  });

  var room = core.createRoom({
    selfId: selfId,
    name: selfName,
    settings: hostSettings,
    onChange: function () {
      refreshOpenView();
    },
  });

  /**
   * Index of the active profile slot. The game writes this key with
   * `JSON.stringify`, so accept 1, "1" and quoted forms alike, and fall back to
   * the first slot that actually holds a profile.
   */
  function activeProfileSlot(storage) {
    var slot = 0;
    var raw = null;
    try {
      raw = storage.getItem("polytrack_v4_prod_user_slot");
    } catch (err) {
      raw = null;
    }
    if (raw !== null && raw !== undefined) {
      var parsed = raw;
      try {
        parsed = JSON.parse(raw);
      } catch (parseErr) {
        parsed = raw;
      }
      var numeric = Number(parsed);
      if (isFinite(numeric) && numeric >= 0) slot = Math.floor(numeric);
    }
    if (readProfile(storage, slot)) return slot;
    for (var i = 0; i < 3; i++) {
      if (readProfile(storage, i)) return i;
    }
    return slot;
  }

  function readProfile(storage, slot) {
    try {
      var raw = storage.getItem("polytrack_v4_prod_user_" + slot);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      var name = typeof parsed.nickname === "string" ? parsed.nickname.trim() : "";
      return name ? { nickname: name, token: parsed.token } : null;
    } catch (err) {
      return null;
    }
  }

  function readStored(key, fallback) {
    // The player id must be unique per tab: two windows of one browser share
    // localStorage, so a localStorage id makes both clients drop each other's
    // messages as their own (and the roster cannot hold two equal ids).
    // sessionStorage is per tab, survives a reload, and is exactly the scope
    // the id needs. The display name stays in localStorage.
    var store = null;
    try {
      store = key === "polytrack-mp-id" && window.sessionStorage ? window.sessionStorage : window.localStorage;
      var value = store.getItem(key);
      if (value) return value;
      var made = fallback();
      store.setItem(key, made);
      return made;
    } catch (err) {
      return fallback();
    }
  }

  /**
   * Current game profile nickname. Profiles live in localStorage as
   * `polytrack_v4_prod_user_<slot>` -> { token, nickname, carColors }, with the
   * active slot in `polytrack_v4_prod_user_slot`. Falls back to the game's own
   * default nickname.
   */
  function currentNickname() {
    try {
      var storage = window.localStorage;
      var profile = readProfile(storage, activeProfileSlot(storage));
      if (profile) return profile.nickname;
    } catch (err) {
      /* private mode or corrupt profile: fall through to the default */
    }
    return "Anonymous";
  }

  /** 24-hex car colours from the active profile ("" = game default car). */
  function currentCarColors() {
    try {
      var storage = window.localStorage;
      var raw = storage.getItem(
        "polytrack_v4_prod_user_" + activeProfileSlot(storage)
      );
      if (!raw) return "";
      var parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.carColors === "string" &&
        /^[0-9a-fA-F]{24}$/.test(parsed.carColors)
      ) {
        return parsed.carColors;
      }
    } catch (err) {
      /* private mode or corrupt profile */
    }
    return "";
  }

  function helloMessage() {
    return {
      t: "hello",
      name: selfName,
      colors: currentCarColors(),
      // Advertise ownership, not the derived snapshot flag: a fresh joiner is
      // momentarily the lowest id and would otherwise claim the room (and
      // overwrite the creator's settings) with its first hello.
      host: room.ownsRoom(),
    };
  }

  function summarize(state) {
    if (!state) return null;
    var position = state.position || {};
    var quaternion = state.quaternion || {};
    return {
      f: state.frames || 0,
      v: Math.round(state.speedKmh || 0),
      p: [round(position.x), round(position.y), round(position.z)],
      q: [
        round(quaternion.x),
        round(quaternion.y),
        round(quaternion.z),
        round(quaternion.w),
      ],
      b: state.brakeLightEnabled ? 1 : 0,
      s: state.hasStarted ? 1 : 0,
      k: state.nextCheckpointIndex || 0,
    };
  }

  function round(value) {
    return typeof value === "number" && isFinite(value)
      ? Math.round(value * 1000) / 1000
      : 0;
  }

  // ---------------------------------------------------------------- sim tap

  net.onWorkerPost(function (message) {
    if (!message || typeof message !== "object") return;
    if (message.messageType !== MSG_CONTROL_CAR) return;
    var id = message.carId !== undefined ? message.carId : message.id;
    if (typeof id === "number" && id !== localCarId) localCarId = id;
  });

  net.onWorkerMessage(function (data) {
    // Only a room consumes the local car state, and this fires for every
    // physics update, so skip both the checks and the allocation outside one.
    if (!signaling) return;
    if (!data || typeof data !== "object") return;
    if (data.messageType !== MSG_UPDATE_RESULT) return;
    var states = data.carStates;
    // 0.6.3 sends transferable carStateBuffers: a 4-byte car id followed by
    // the same CarState layout the network codec uses. Decode them here so
    // the room layer sees the same objects on both game versions.
    if (!states && data.carStateBuffers) {
      states = [];
      for (var b = 0; b < data.carStateBuffers.length; b++) {
        try {
          var bytes = new Uint8Array(data.carStateBuffers[b]);
          var id = bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24);
          var decoded = window.PolyTrackProtocol.decodeCarState(bytes, 4);
          decoded.state.id = id;
          states.push(decoded.state);
        } catch (err) {
          /* skip a buffer the codec cannot read */
        }
      }
    }
    if (!states || !states.length) return;

    var mine = null;
    if (localCarId !== null) {
      // The worker sends several steps per update; only the newest matters.
      for (var i = states.length - 1; i >= 0; i--) {
        if (states[i] && states[i].id === localCarId) {
          mine = states[i];
          break;
        }
      }
    } else if (states.length === 1) {
      localCarId = states[0].id;
      mine = states[0];
    }
    if (mine) {
      localState = summarize(mine);
      // The binary netcode needs the full car state (wheels, suspension,
      // brake lights), not the rounded lobby summary.
      localFullState = mine;
    }
  });

  // ------------------------------------------------------------- connection

  /** No key needed: the relay carries signaling, tabs add a local shortcut. */
  function directSignaling(code) {
    var local = null;
    try {
      if (window.PolyTrackTransportLocal && window.PolyTrackTransportLocal.supports()) {
        local = window.PolyTrackTransportLocal.createLocalTransport(code, selfId);
      }
    } catch (err) {
      local = null;
    }
    if (!signalingModule) {
      if (local) return Promise.resolve(local);
      return Promise.reject(new Error("No multiplayer transport available"));
    }
    return signalingModule.createDirectSignaling({
      code: code,
      clientId: selfId,
      baseUrl: config.signalingRelay,
      relay: config.signalingRelay !== "",
      local: local,
    });
  }

  /** Ably is optional; the public relay is the zero-config default. */
  function pickSignaling(code) {
    if (config.ablyKey && window.PolyTrackTransportAbly) {
      return window.PolyTrackTransportAbly.createAblyTransport(
        code,
        selfId,
        config.ablyKey
      )
        .then(function (t) {
          return {
            name: "ably",
            label: "online (Ably)",
            relayed: true,
            send: t.send,
            onMessage: t.onMessage,
            close: t.close,
          };
        })
        .catch(function () {
          return directSignaling(code);
        });
    }
    return directSignaling(code);
  }

  /** Signaling only: SDP and ICE. Room traffic uses the data channel. */
  function handlePayload(from, payload) {
    if (!link || !payload || typeof payload !== "object") return;
    if (payload.t === "mp") link.handleSignal(from, payload);
  }

  // ------------------------------------------------------- peer room channel

  function peerList() {
    return link ? link.peerList() : [];
  }

  /** Sends a room payload over the data channels (optionally to one peer). */
  function sendRoom(payload, onlyPeer) {
    var peers = onlyPeer ? [onlyPeer] : peerList();
    if (!peers.length) return false;
    var text;
    try {
      text = JSON.stringify(payload);
    } catch (err) {
      return false;
    }
    for (var i = 0; i < peers.length; i++) {
      try {
        peers[i].send(text);
      } catch (err) {
        /* the peer closed mid-broadcast */
      }
    }
    return true;
  }

  function peerByPlayerId(playerId) {
    var peers = peerList();
    for (var i = 0; i < peers.length; i++) {
      if (peers[i].playerId === playerId) return peers[i];
    }
    return null;
  }

  function handleRoomData(peer, text) {
    var payload;
    try {
      payload = JSON.parse(text);
    } catch (err) {
      return;
    }
    if (!peer || !payload || typeof payload !== "object") return;
    receiveRoomPayload(peer.playerId, payload);
  }

  /** The room state machine, driven by messages on the data channel. */
  function receiveRoomPayload(from, payload) {
    if (!from || !payload || typeof payload !== "object") return;
    if (payload.t === "raceReady") {
      markRaceReady(from);
      return;
    }
    if (payload.t === "raceCountdown") {
      if (!room.ownsRoom() && from === room.snapshot().hostId) {
        startRaceCountdown(payload.seconds);
      }
      return;
    }
    if (payload.colors && protocol && from !== selfId) {
      remoteInfo[protocol.playerIdHash(from)] = {
        name: payload.name || "Player",
        colors: payload.colors,
      };
    }
    room.handleMessage(from, payload);
    if (payload.t === "start") startRaceOnTrack(payload.track);
    if (payload.t === "hello") {
      // Answer only the peer that said hello; a broadcast reply would be a
      // message storm in a full room.
      var peer = peerByPlayerId(from);
      sendRoom(
        {
          t: "welcome",
          name: selfName,
          host: room.ownsRoom(),
          colors: currentCarColors(),
        },
        peer
      );
      if (room.snapshot().isHost) sendRoom(room.settingsMessage(), peer);
      if (localState) sendRoom(room.stateMessage(localState), peer);
    }
    if (payload.t === "welcome" || payload.t === "settings") refreshOpenView();
  }

  /** Announces a freshly opened peer, and answers its hello on the same link. */
  function registerPeer(peer) {
    // The data channel is the room channel, so the roster is updated here
    // rather than waiting for a broadcast: a hidden tab still renders the
    // other car, and the lobby shows the peer immediately.
    room.handleMessage(peer.playerId, { t: "hello", name: peer.nickname });
    sendRoom(helloMessage(), peer);
    if (room.snapshot().isHost) sendRoom(room.settingsMessage(), peer);
    if (localState) sendRoom(room.stateMessage(localState), peer);
  }

  // ---------------------------------------------------- peer-to-peer netcode

  function startRenderLoop() {
    if (renderLoop !== null || !carRenderer) return;
    var last = 0;
    function frame(time) {
      renderLoop = window.requestAnimationFrame(frame);
      var dt = last ? Math.min(0.1, (time - last) / 1000) : 0.016;
      last = time;
      try {
        carRenderer.sync(net.remoteCars ? net.remoteCars() : [], dt);
      } catch (err) {
        /* a bad remote car must never break the game loop */
      }
    }
    renderLoop = window.requestAnimationFrame(frame);
  }

  function startLink(asHost) {
    if (!linkModule || !protocol || !signaling) return;
    if (link) link.close();
    remoteStates = {};
    remoteInfo = {};
    link = linkModule.createLink({
      role: asHost ? "host" : "guest",
      signaling: signaling,
      self: { id: selfId, name: selfName, carStyle: currentCarColors() },
      maxPlayers: room.maxPlayers,
      iceServers: config.iceServers,
      onPeer: function (peer) {
        remoteInfo[protocol.playerIdHash(peer.playerId)] = {
          name: peer.nickname,
          colors: peer.carStyle,
        };
        peer.onMessage(function (data) {
          if (typeof data === "string") handleRoomData(peer, data);
          else handleCarData(data, peer);
        });
        registerPeer(peer);
        refreshOpenView();
      },
      onPeerLeave: function (peer) {
        if (peer && peer.playerId) room.handleMessage(peer.playerId, { t: "bye" });
        refreshOpenView();
      },
      onError: function (message) {
        statusDetail = message;
        refreshOpenView();
      },
    });
    remoteInfo[protocol.playerIdHash(selfId)] = {
      name: selfName,
      colors: currentCarColors(),
    };
    link.connect();
    // The host's socket is the room's front door: tell any guest that is
    // already waiting that it can stop waiting for the retry timer.
    if (asHost) link.announce();
    if (!asHost && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", function () {
        if (document.hidden || !link || link.peerList().length) return;
        link.retryJoin();
      });
    }
    startRenderLoop();
  }

  /** Host relays car updates; every client stores the newest state per car. */
  function handleCarData(data, fromPeer) {
    if (!protocol) return;
    var message;
    try {
      // Peers exchange the client -> host CarUpdate the game itself sends;
      // the host -> client layout belongs on the host's reliable stream.
      message = protocol.parseFromClient(data);
    } catch (err) {
      return;
    }
    if (message.type !== "carUpdate") return;
    remoteStates[message.id] = { state: message.state, at: Date.now() };
    if (room.snapshot().isHost && link) {
      var peers = link.peerList();
      for (var i = 0; i < peers.length; i++) {
        if (peers[i] !== fromPeer) peers[i].sendUnreliable(data);
      }
    }
  }

  function sendCarState() {
    if (!link || !protocol || !localFullState) return;
    var peers = link.peerList();
    if (!peers.length) return;
    var bytes;
    try {
      bytes = protocol.carUpdate(protocol.playerIdHash(selfId), 0, localFullState);
    } catch (err) {
      return;
    }
    for (var i = 0; i < peers.length; i++) peers[i].sendUnreliable(bytes);
  }

  function connect(code, asHost) {
    leave();
    room.setHost(!!asHost);
    var normalized = core.normalizeRoomCode(code);
    if (!normalized) {
      status = "error";
      statusDetail = "Codes are " + core.CODE_LENGTH + " letters or digits";
      return false;
    }
    room.join(normalized);
    if (asHost) room.setSettings(hostSettings);
    status = "connecting";
    statusDetail = "";
    openLobby();

    pickSignaling(normalized)
      .then(function (sig) {
        signaling = sig;
        signaling.onMessage(handlePayload);
        startLink(asHost);
        status = "joined";
        statusDetail = sig.relayed
          ? ""
          : "Online relay unavailable - same-browser tabs only.";
        startLoop();
        openLobby();
      })
      .catch(function (err) {
        status = "error";
        statusDetail = err && err.message ? err.message : String(err);
        openLobby();
      });
    return true;
  }

  function host() {
    if (!hostSettings.track) {
      status = "error";
      statusDetail = "Select a track first";
      refreshOpenView();
      return false;
    }
    return connect(core.makeRoomCode(), true);
  }

  function join(code) {
    return connect(code, false);
  }

  function leave() {
    stopLoop();
    if (link) {
      try {
        sendRoom(room.bye());
      } catch (err) {
        /* peer already gone */
      }
      try {
        link.close();
      } catch (err) {
        /* already closed */
      }
      link = null;
    }
    remoteStates = {};
    remoteInfo = {};
    clearCountdown();
    if (carRenderer) carRenderer.reset();
    if (signaling) {
      try {
        signaling.close();
      } catch (err) {
        /* already closed */
      }
      signaling = null;
    }
    room.leave();
    status = "idle";
    statusDetail = "";
  }

  function startLoop() {
    stopLoop();
    loop = window.setInterval(function () {
      if (!signaling) return;
      room.tick();
      sendCarState();
      if (localState) {
        room.setLocalState(localState);
        // Nobody is listening while alone in the room, and a peer that joins
        // asks for the current state with its hello. Not broadcasting saves a
        // message every 80 ms during solo practice runs.
        if (room.snapshot().count > 1) sendRoom(room.stateMessage(localState));
      } else if (Date.now() - lastHeartbeatAt > LOBBY_HEARTBEAT_MS) {
        // Presence only: a state message with no car state refreshes lastSeen
        // and adds a peer whose hello was missed, without provoking a reply.
        sendRoom(room.stateMessage(null));
        lastHeartbeatAt = Date.now();
      }
    }, STATE_INTERVAL_MS);
  }

  function stopLoop() {
    if (loop !== null) {
      window.clearInterval(loop);
      loop = null;
    }
  }

  // -------------------------------------------------------------------- API

  net.currentNickname = currentNickname;
  net.matchTrackFile = matchTrackFile;
  net.watchGameTrackScreen = watchGameTrackScreen;
  net.remoteCars = function () {
    var snap = room.snapshot();
    var now = Date.now();
    var out = [];
    for (var i = 0; i < snap.players.length; i++) {
      var p = snap.players[i];
      if (p.isLocal || !p.state) continue;
      var hash = protocol ? protocol.playerIdHash(p.id) : null;
      var info = (hash !== null && remoteInfo[hash]) || {};
      var network = hash !== null ? remoteStates[hash] : null;
      out.push({
        id: p.id,
        hash: hash,
        name: info.name || p.name,
        colors: info.colors || "",
        state: p.state,
        networkState:
          network && now - network.at < 3000 ? network.state : null,
        receivedAt: network ? network.at : 0,
        age: p.age,
      });
    }
    return out;
  };
  net.remoteRenderer = carRenderer;
  net.link = function () {
    return link;
  };
  // Debug/testing hook: lets a driver wait until the capture-phase track
  // interceptor is bound to the screen it is about to click.
  net.trackPick = function () {
    return trackPick;
  };
  net.host = host;
  net.join = join;
  net.leave = leave;
  net.room = room;
  net.selfId = selfId;

  // --------------------------------------------------------------------- UI

  var uiRoot = null;
  var overlay = null;
  var overlayKind = null; // "join" | "host" | "lobby" | "tracks"
  var raceChip = null;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function iconButton(className, label, iconSrc, text) {
    var button = el("button", "mp-button " + className);
    button.type = "button";
    if (iconSrc) {
      var img = el("img");
      img.src = iconSrc;
      img.alt = "";
      button.appendChild(img);
    }
    button.appendChild(document.createTextNode(text !== undefined ? text : label));
    return button;
  }

  function prettyTrackName(file) {
    if (!file) return "";
    return file
      .replace(/^.*\//, "")
      .replace(/\.track$/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, function (c) {
        return c.toUpperCase();
      });
  }

  /** True while the node is still in the page. Cheap: no layout is read. */
  function isAttached(node) {
    return !!node && !!document.body && document.body.contains(node);
  }

  function mountRoot() {
    if (uiRoot && document.body.contains(uiRoot)) return uiRoot;
    uiRoot = el("div", "mp-root");
    var host = document.getElementById("ui") || document.body;
    host.appendChild(uiRoot);
    return uiRoot;
  }

  function openOverlay(kind, windowNode) {
    closeOverlay();
    mountRoot();
    overlay = el("div", "mp-overlay");
    overlay.appendChild(windowNode);
    uiRoot.appendChild(overlay);
    overlayKind = kind;
  }

  function closeOverlay() {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    overlayKind = null;
  }

  function refreshOpenView() {
    if (overlayKind === "lobby") openLobby();
    else if (overlayKind === "host") openHost();
    else if (overlayKind === "join") openJoin();
    renderRaceChip();
  }

  // --- menu entry -----------------------------------------------------------

  function findTileByIcon(container, needle) {
    var tiles = container.querySelectorAll("button.button-image");
    for (var i = 0; i < tiles.length; i++) {
      var img = tiles[i].querySelector("img");
      if (img && img.getAttribute("src") && img.getAttribute("src").indexOf(needle) !== -1) {
        return tiles[i];
      }
    }
    return null;
  }

  function findTileByText(container, text) {
    var tiles = container.querySelectorAll("button.button-image");
    for (var i = 0; i < tiles.length; i++) {
      if ((tiles[i].textContent || "").trim() === text) return tiles[i];
    }
    return null;
  }

  var menuTileNode = null;

  function injectMenuTile() {
    // The menu is rebuilt whenever the player returns to it. Remembering the
    // tile we inserted lets a pass bail out with one property check instead of
    // scanning the document (this runs while the game is drawing frames).
    if (isAttached(menuTileNode)) return;
    menuTileNode = null;

    // 0.6.3 uses .menu-ui > .main-buttons-container. The old 0.5.2 layout is
    // kept as a fallback so the same module still runs on the older bundle.
    var container =
      document.querySelector(".menu-ui > .main-buttons-container") ||
      document.querySelector(".menu > .main-buttons-container");
    if (!container) return;
    var existing = container.querySelector("[data-mp-tile]");
    if (existing) {
      menuTileNode = existing;
      return;
    }

    // 0.6.3 already has a Multiplayer tile. Clone it (which drops the game's
    // click listener) and open the custom invite-code rooms instead of the
    // official matchmaking screen.
    var nativeTile = findTileByText(container, "Multiplayer");
    var tile;
    if (nativeTile) {
      tile = nativeTile.cloneNode(true);
      nativeTile.parentNode.replaceChild(tile, nativeTile);
    } else {
      var playTile = findTileByText(container, "Play");
      tile = el("button", "button button-image");
      tile.type = "button";
      tile.style.setProperty("--image-url", "url('images/globe.svg')");
      tile.innerHTML = '<div class="cover"></div>';
      tile.appendChild(document.createTextNode("Multiplayer"));
      if (playTile) container.insertBefore(tile, playTile);
      else container.appendChild(tile);
    }
    tile.setAttribute("data-mp-tile", "1");
    tile.addEventListener("click", function () {
      openJoin();
    });
    menuTileNode = tile;
  }

  // --- garage additions -----------------------------------------------------

  function findProfileTile() {
    return document.querySelector("[data-mp-profile-tile]");
  }

  // The game's profile dialog is created inside #ui while the garage is a
  // sibling screen on top of it, so the garage steps aside until it closes.
  var profileSwitch = { garageHidden: false };

  function hideGarage() {
    var garage = document.querySelector(".customization-ui, .customization");
    if (!garage) return;
    garage.style.display = "none";
    profileSwitch.garageHidden = true;
  }

  function restoreGarage() {
    var garage = document.querySelector(".customization-ui, .customization");
    if (garage && garage.style.display === "none") garage.style.display = "";
    profileSwitch.garageHidden = false;
  }

  /** Switches the active profile slot the way the game itself does. */
  function switchProfile(slot) {
    try {
      // The game stores this key with JSON.stringify, and reads it at boot.
      window.localStorage.setItem("polytrack_v4_prod_user_slot", JSON.stringify(slot));
    } catch (err) {
      status = "error";
      statusDetail = "Could not save the profile slot";
      refreshOpenView();
      return;
    }
    window.location.reload();
  }

  /**
   * Profile switcher built by us: the game's own screen is unreachable from
   * here (its click handler builds it inside an async callback that never
   * fires), so this reproduces it from the same stored slots.
   */
  function openProfileMenu() {
    var windowNode = el("div", "mp-window");
    windowNode.appendChild(el("p", "mp-title", "Profiles"));

    var body = el("div", "mp-body");
    if (status === "error" && statusDetail) {
      body.appendChild(el("p", "mp-error", statusDetail));
    }

    var section = el("div", "mp-section");
    section.appendChild(el("p", "mp-label", "Choose a profile"));

    var storage = null;
    try {
      storage = window.localStorage;
    } catch (err) {
      storage = null;
    }
    var current = storage ? activeProfileSlot(storage) : 0;
    var filled = 0;

    for (var slot = 0; slot < 3; slot++) {
      var profile = storage ? readProfile(storage, slot) : null;
      if (profile) filled += 1;
      var option = el("button", "mp-button mp-profile-option");
      option.type = "button";
      option.style.display = "block";
      option.style.width = "100%";
      option.style.margin = "0 0 8px 0";
      option.style.textAlign = "left";
      option.textContent =
        (profile ? profile.nickname : "Empty slot") +
        (slot === current ? "   current" : "");
      if (!profile) option.disabled = true;
      if (slot === current) option.classList.add("mp-selected");
      addProfileOptionHandler(option, slot, !!profile, slot === current);
      section.appendChild(option);
    }

    if (!filled) {
      section.appendChild(
        el("p", "mp-note", "No profiles yet - the game creates one on first launch.")
      );
    }
    section.appendChild(el("p", "mp-note", "Switching profiles reloads the game."));
    body.appendChild(section);
    windowNode.appendChild(body);

    var footer = el("div", "mp-footer");
    var back = iconButton("mp-back", "Back", "images/back.svg");
    // The garage is already visible again behind this dialog, so Back just
    // closes us rather than reopening a second garage screen.
    back.addEventListener("click", closeOverlay);
    footer.appendChild(back);
    footer.appendChild(el("span", "mp-spacer"));
    windowNode.appendChild(footer);

    openOverlay("profiles", windowNode);
  }

  function addProfileOptionHandler(option, slot, hasProfile, isCurrent) {
    option.addEventListener("click", function () {
      if (!hasProfile || isCurrent) {
        closeOverlay();
        return;
      }
      switchProfile(slot);
    });
  }

  /**
   * Tries the game's own profile menu first (that is the screen the old Profile
   * tile showed) and falls back to our own switcher if it does not appear.
   */
  function openProfilePicker() {
    var tile = findProfileTile();
    if (!tile) {
      openProfileMenu();
      return;
    }
    hideGarage();
    tile.click();
    window.setTimeout(function () {
      if (document.querySelector(".profile-selection")) {
        syncProfileScreen();
        return;
      }
      restoreGarage();
      openProfileMenu();
    }, 250);
  }

  function syncProfileScreen() {
    var screenNode = document.querySelector(".profile-selection");
    if (screenNode) {
      if (screenNode.classList && !screenNode.classList.contains("mp-profile-screen")) {
        screenNode.classList.add("mp-profile-screen");
      }
      return;
    }
    if (profileSwitch.garageHidden) restoreGarage();
  }

  var garageCache = { node: null, top: null, nameNode: null, barHeight: 0 };

  /** Adds the profile header (name + Switch Profile) to the game's garage. */
  function injectGarage() {
    var garage = isAttached(garageCache.node)
      ? garageCache.node
      : document.querySelector(".customization-ui, .customization");
    if (!garage) {
      garageCache.node = null;
      garageCache.top = null;
      garageCache.nameNode = null;
      garageCache.barHeight = 0;
      return;
    }
    if (garage !== garageCache.node) {
      garageCache.node = garage;
      garageCache.top = null;
      garageCache.nameNode = null;
      garageCache.barHeight = 0;
    }

    var top = isAttached(garageCache.top) ? garageCache.top : garage.querySelector(".top");
    garageCache.top = top;
    // 0.6.3 already has a native Switch Profile button in the garage toolbar.
    var nativeSwitch = false;
    if (top) {
      var topButtons = top.querySelectorAll("button");
      for (var b = 0; b < topButtons.length; b++) {
        if (/Switch Profile/.test(topButtons[b].textContent || "")) nativeSwitch = true;
      }
    }
    if (top && !nativeSwitch && !garage.querySelector("[data-mp-switch-profile]")) {
      var button = el("button", "button mp-garage-switch");
      button.type = "button";
      button.setAttribute("data-mp-switch-profile", "1");
      button.innerHTML = '<img class="button-icon" src="images/switch_profile.svg"> ';
      button.appendChild(document.createTextNode("Switch Profile"));
      button.addEventListener("click", openProfilePicker);
      top.appendChild(button);
    }

    var nameNode = isAttached(garageCache.nameNode)
      ? garageCache.nameNode
      : garage.querySelector("[data-mp-profile-name]");
    if (!nameNode) {
      nameNode = el("div", "mp-profile-name");
      nameNode.setAttribute("data-mp-profile-name", "1");
      garage.appendChild(nameNode);
    }
    garageCache.nameNode = nameNode;

    // Sit directly under the tool bar. Measured rather than hard-coded so the
    // tab lines up at any UI scale; the stylesheet's 68px stays as a fallback
    // for when the bar is not laid out yet. Measuring reads layout, so it is
    // done once per garage (and again after a resize) instead of every pass.
    if (top && !garageCache.barHeight && garage.style.display !== "none") {
      if (typeof top.getBoundingClientRect === "function") {
        var barHeight = top.getBoundingClientRect().height;
        if (barHeight > 0) garageCache.barHeight = Math.round(barHeight);
      }
    }
    if (garageCache.barHeight > 0) {
      var topPx = garageCache.barHeight + "px";
      if (nameNode.style.top !== topPx) nameNode.style.top = topPx;
    }

    var nickname = currentNickname();
    if (nameNode.textContent !== nickname) nameNode.textContent = nickname;

    syncProfileScreen();
  }

  // --- screen watcher -------------------------------------------------------
  //
  // The game rewrites HUD text (speed, the race timer) every frame. Observing
  // the whole document for that put our screening work - document scans and, in
  // the garage, a forced layout - inside the render loop, which is what made
  // the game feel sluggish. Now only element mounts/removals schedule a pass,
  // passes are coalesced and rate-limited, and everything they do is cached.

  var DOM_PASS_MIN_MS = 200;
  var passScheduled = false;
  var passTimer = 0;
  var lastPassAt = 0;

  function hasElementNode(nodes) {
    if (!nodes) return false;
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i] && nodes[i].nodeType === 1) return true;
    }
    return false;
  }

  function runDomPass() {
    lastPassAt = Date.now();
    injectMenuTile();
    injectGarage();
    watchGameTrackScreen();
  }

  function scheduleDomPass(immediate) {
    if (passScheduled || passTimer) return;
    var waited = Date.now() - lastPassAt;
    if (!immediate && waited < DOM_PASS_MIN_MS) {
      passTimer = window.setTimeout(function () {
        passTimer = 0;
        scheduleDomPass(true);
      }, DOM_PASS_MIN_MS - waited);
      return;
    }
    passScheduled = true;
    var run = function () {
      passScheduled = false;
      runDomPass();
    };
    // requestAnimationFrame freezes in a background tab, which is the normal
    // state of the second window during a race. Timers keep running there.
    if (document.hidden) window.setTimeout(run, 50);
    else window.requestAnimationFrame(run);
  }

  function watchMenu() {
    injectMenuTile();
    if (typeof MutationObserver !== "function" || !document.body) return;
    var host = document.getElementById("ui") || document.body;
    var observer = new MutationObserver(function (records) {
      // Text-only changes are HUD updates: they cannot add or remove a screen.
      if (!records || records.length === 0) {
        scheduleDomPass();
        return;
      }
      for (var i = 0; i < records.length; i++) {
        var record = records[i];
        if (record.type !== "childList") continue;
        if (hasElementNode(record.addedNodes) || hasElementNode(record.removedNodes)) {
          scheduleDomPass();
          return;
        }
      }
    });
    observer.observe(host, { childList: true, subtree: true });

    // The game builds its track screen asynchronously, and it may already be
    // mounted (or mutate only while this tab is hidden), so mutations alone
    // can leave a pending start waiting forever. Poll only while one is open.
    if (typeof window.setInterval === "function") {
      window.setInterval(function () {
        if (!trackPick.active && !trackPick.pending) return;
        // Call the watcher directly: a pass scheduled through rAF before this
        // tab was hidden never runs, and its `passScheduled` flag would block
        // every later pass - leaving the host stuck on the track list.
        try {
          watchGameTrackScreen();
        } catch (err) {
          /* the next tick retries */
        }
      }, 250);
    }
  }

  // --- join dialog ----------------------------------------------------------

  function openJoin() {
    var windowNode = el("div", "mp-window");
    windowNode.appendChild(el("p", "mp-title", "Join Multiplayer Game"));

    var body = el("div", "mp-body");
    if (status === "error" && statusDetail) {
      body.appendChild(el("p", "mp-error", statusDetail));
    }
    var input = el("input", "mp-input");
    input.type = "text";
    input.placeholder = "Enter invite code";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.maxLength = core.CODE_LENGTH + 3;
    body.appendChild(input);
    windowNode.appendChild(body);

    var footer = el("div", "mp-footer");
    var back = iconButton("mp-back", "Back", "images/back.svg");
    back.addEventListener("click", closeOverlay);
    var hostButton = el("button", "mp-button mp-secondary", "Host");
    hostButton.type = "button";
    hostButton.addEventListener("click", openHost);
    var joinButton = iconButton("mp-join", "Join", null, "Join");
    joinButton.type = "button";
    joinButton.disabled = true;
    var playIcon = el("img");
    playIcon.src = "images/play.svg";
    playIcon.alt = "";
    joinButton.appendChild(playIcon);
    joinButton.addEventListener("click", function () {
      var code = core.normalizeRoomCode(input.value);
      if (code) connect(code, false);
    });

    footer.appendChild(back);
    footer.appendChild(hostButton);
    footer.appendChild(el("span", "mp-spacer"));
    footer.appendChild(joinButton);
    windowNode.appendChild(footer);

    function syncEnabled() {
      joinButton.disabled = core.normalizeRoomCode(input.value) === null;
    }
    input.addEventListener("input", function () {
      var caretEnd = input.value.length;
      input.value = input.value.toUpperCase();
      if (caretEnd) input.setSelectionRange(caretEnd, caretEnd);
      syncEnabled();
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !joinButton.disabled) {
        var code = core.normalizeRoomCode(input.value);
        if (code) connect(code, false);
      }
    });

    openOverlay("join", windowNode);
    window.setTimeout(function () {
      input.focus();
    }, 0);
  }

  // --- host dialog ----------------------------------------------------------

  var MODE_COPY = {
    casual: "Players play to improve their personal best times.",
    competitive: "Players race head to head, and the best time wins.",
  };

  function openHost() {
    var windowNode = el("div", "mp-window");
    windowNode.appendChild(el("p", "mp-title", "Host Multiplayer Game"));

    var body = el("div", "mp-body");

    // Game mode
    var modeSection = el("div", "mp-section");
    modeSection.appendChild(el("p", "mp-label", "Game Mode"));
    var segmented = el("div", "mp-segmented");
    var modeButtons = {};
    core.GAME_MODES.forEach(function (mode) {
      var label = mode.charAt(0).toUpperCase() + mode.slice(1);
      var button = el("button", "mp-button", label);
      button.type = "button";
      modeButtons[mode] = button;
      button.addEventListener("click", function () {
        hostSettings = core.normalizeSettings(
          Object.assign({}, hostSettings, { mode: mode })
        );
        syncModeButtons();
      });
      segmented.appendChild(button);
    });
    modeSection.appendChild(segmented);
    var modeNote = el("p", "mp-note", MODE_COPY[hostSettings.mode]);
    modeSection.appendChild(modeNote);
    body.appendChild(modeSection);

    function syncModeButtons() {
      core.GAME_MODES.forEach(function (mode) {
        modeButtons[mode].classList.toggle("mp-selected", hostSettings.mode === mode);
        modeButtons[mode].classList.toggle("mp-secondary", hostSettings.mode !== mode);
      });
      modeNote.textContent = MODE_COPY[hostSettings.mode];
    }
    syncModeButtons();

    // Player count
    var playerSection = el("div", "mp-section");
    var playerLabel = el(
      "p",
      "mp-label",
      "Maximum Players: " + hostSettings.maxPlayers
    );
    playerSection.appendChild(playerLabel);
    var sliderRow = el("div", "mp-slider-row");
    var slider = el("input");
    slider.type = "range";
    slider.min = String(core.MIN_PLAYERS);
    slider.max = String(core.MAX_PLAYERS);
    slider.step = "1";
    slider.value = String(hostSettings.maxPlayers);
    slider.addEventListener("input", function () {
      hostSettings = core.normalizeSettings(
        Object.assign({}, hostSettings, { maxPlayers: slider.value })
      );
      slider.value = String(hostSettings.maxPlayers);
      playerLabel.textContent = "Maximum Players: " + hostSettings.maxPlayers;
    });
    sliderRow.appendChild(slider);
    playerSection.appendChild(sliderRow);
    body.appendChild(playerSection);

    // Track selection
    var trackSection = el("div", "mp-section");
    trackSection.style.padding = "0";
    var trackTile = el("button", "mp-track-tile");
    trackTile.type = "button";
    var thumb = el("span", "mp-thumb");
    var thumbImage = el("img");
    thumbImage.src = "images/car_thumbnail_placeholder.png";
    thumbImage.alt = "";
    thumb.appendChild(thumbImage);
    trackTile.appendChild(thumb);
    var trackName = el(
      "span",
      "mp-track-name",
      hostSettings.track ? prettyTrackName(hostSettings.track) : "Select Track"
    );
    trackTile.appendChild(trackName);
    trackTile.addEventListener("click", function () {
      openGameTrackScreen();
    });
    trackSection.appendChild(trackTile);
    body.appendChild(trackSection);

    windowNode.appendChild(body);

    var footer = el("div", "mp-footer");
    var back = iconButton("mp-back", "Back", "images/back.svg");
    back.addEventListener("click", function () {
      openJoin();
    });
    var startButton = el("button", "mp-button mp-start", "Host");
    startButton.type = "button";
    startButton.disabled = !hostSettings.track;
    if (!hostSettings.track) startButton.classList.add("mp-secondary");
    startButton.addEventListener("click", function () {
      host();
    });
    footer.appendChild(back);
    footer.appendChild(el("span", "mp-spacer"));
    footer.appendChild(startButton);
    windowNode.appendChild(footer);

    openOverlay("host", windowNode);
    syncModeButtons();
    void trackName;
  }

  var trackList = null;

  function loadTracks() {
    if (trackList) return Promise.resolve(trackList);
    return fetch("./multiplayer/tracks.json", { cache: "no-cache" })
      .then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json();
      })
      .then(function (data) {
        trackList = data;
        return trackList;
      });
  }

  // --- track picker (reuses the game's own Play-menu screen) ----------------

  var trackPick = { active: false, bound: null, seen: false, pending: null, playClickedAt: 0 };

  function closestWithClass(node, className) {
    var current = node;
    while (current && current.classList) {
      if (current.classList.contains(className)) return current;
      current = current.parentNode;
    }
    return null;
  }

  /** Maps a track's displayed title back to its file name when possible. */
  function matchTrackFile(title) {
    var wanted = String(title === undefined || title === null ? '' : title).trim().toLowerCase();
    if (!wanted || !trackList) return title;
    var all = []
      .concat(trackList.official || [])
      .concat(trackList.community || [])
      .concat(trackList.custom || []);
    for (var i = 0; i < all.length; i++) {
      if (prettyTrackName(all[i]).toLowerCase() === wanted) return all[i];
    }
    for (var j = 0; j < all.length; j++) {
      if (prettyTrackName(all[j]).toLowerCase().indexOf(wanted) !== -1) return all[j];
    }
    // Custom tracks live in the game profile, not on disk: keep the given name.
    return title;
  }

  /**
   * Opens the game's own track screen (the Play menu) so the host dialog gets
   * real track previews, every category, and the search box for free. Selecting
   * a track is intercepted before the game can start the race.
   */
  function openGameTrackScreen() {
    var container = document.querySelector('.menu > .main-buttons-container');
    var play = container ? findTileByIcon(container, 'play.svg') : null;
    if (!play) {
      status = 'error';
      statusDetail = 'Could not open the track screen';
      openHost();
      return;
    }
    closeOverlay();
    trackPick.active = true;
    // The screen is built asynchronously by the game, so the watcher must not
    // treat its absence as a cancel until it has actually been seen.
    trackPick.seen = false;
    play.click();
  }

  function bindGameTrackScreen(screenNode) {
    trackPick.bound = screenNode;
    // Capture phase, so the game's own 'start this track' handler never runs.
    screenNode.addEventListener(
      'click',
      function (event) {
        if (!trackPick.active) return;
        var card = closestWithClass(event.target, 'track');
        if (!card) return;
        var titleNode = card.querySelector('.track-title p');
        if (!titleNode) return;
        event.preventDefault();
        event.stopPropagation();
        hostSettings = core.normalizeSettings(
          Object.assign({}, hostSettings, { track: matchTrackFile(titleNode.textContent) })
        );
        trackPick.active = false;
        trackPick.seen = false;
        closeGameTrackScreen();
        openHost();
      },
      true
    );
  }

  function closeGameTrackScreen() {
    var screenNode = document.querySelector('.track-selection');
    if (!screenNode) return;
    var buttons = screenNode.querySelectorAll('.bar > .button');
    for (var i = 0; i < buttons.length; i++) {
      var image = buttons[i].querySelector('img');
      if (image && String(image.getAttribute('src')).indexOf('back.svg') !== -1) {
        buttons[i].click();
        return;
      }
    }
    if (buttons.length) buttons[0].click();
  }

  // --------------------------------------------------------------- countdown

  // Movement keys are swallowed while the countdown holds the cars. The game
  // listens on window; this capture listener is registered first, so
  // stopImmediatePropagation keeps the physics worker from seeing a key.
  var COUNTDOWN_KEYS = {
    ArrowUp: 1,
    ArrowDown: 1,
    ArrowLeft: 1,
    ArrowRight: 1,
    KeyW: 1,
    KeyA: 1,
    KeyS: 1,
    KeyD: 1,
    Space: 1,
    KeyR: 1,
  };

  function blockCountdownKeys(event) {
    if (!countdown || !countdown.holding) return;
    if (COUNTDOWN_KEYS[event.code]) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function ensureCountdownStyles() {
    if (document.getElementById("mp-countdown-style")) return;
    var style = document.createElement("style");
    style.id = "mp-countdown-style";
    style.textContent =
      ".mp-countdown{position:fixed;inset:0;z-index:10000;display:flex;" +
      "align-items:center;justify-content:center;flex-direction:column;" +
      "pointer-events:none;color:#fff;font-family:system-ui,-apple-system," +
      "'Segoe UI',sans-serif;text-shadow:0 6px 28px rgba(0,0,0,.65)}" +
      ".mp-countdown-number{font-size:clamp(96px,18vw,210px);font-weight:900;" +
      "line-height:.9;letter-spacing:-.02em;opacity:0}" +
      ".mp-countdown.is-counting .mp-countdown-number{opacity:1}" +
      ".mp-countdown.is-go .mp-countdown-number{color:#8dff7a}" +
      ".mp-countdown.is-counting .mp-countdown-note{display:none}" +
      ".mp-countdown-note{margin-top:14px;font-size:18px;font-weight:700;" +
      "letter-spacing:.08em;text-transform:uppercase;opacity:.9}" +
      ".mp-countdown-pop{animation:mp-countdown-pop .18s ease-out}" +
      "@keyframes mp-countdown-pop{0%{transform:scale(1.3);opacity:.5}" +
      "100%{transform:scale(1);opacity:1}}";
    (document.head || document.documentElement).appendChild(style);
  }

  /**
   * Mounts the countdown as soon as a race screen exists. Every client sends
   * "raceReady"; the host starts 3-2-1 only once all of them are on track, so
   * a slow-loading guest gets the same start as the host.
   */
  function beginRaceCountdown() {
    if (status !== "joined") return;
    var snap = room.snapshot();
    if (snap.phase !== "racing") return;
    if (countdown && countdown.token === raceToken) return;
    if (countdownDoneToken === raceToken) return;
    ensureCountdownStyles();
    var root = el("div", "mp-countdown");
    var number = el("div", "mp-countdown-number", String(COUNTDOWN_SECONDS));
    var note = el("div", "mp-countdown-note", "Waiting for players…");
    root.appendChild(number);
    root.appendChild(note);
    document.body.appendChild(root);
    countdown = {
      token: raceToken,
      stage: "waiting",
      holding: true,
      ready: {},
      root: root,
      number: number,
      note: note,
      startedAt: Date.now(),
      lastReadyAt: Date.now(),
      timer: null,
      waitTimer: null,
      lastNumber: "",
      endsAt: 0,
      goAt: 0,
    };
    sendRoom({ t: "raceReady" });
    countdown.waitTimer = window.setInterval(countdownWaitTick, 500);
    if (room.ownsRoom()) {
      countdown.ready[selfId] = true;
      for (var id in earlyReady) countdown.ready[id] = true;
      updateCountdownNote();
      maybeStartCountdown();
    }
  }

  function countdownWaitTick() {
    if (!countdown || countdown.stage !== "waiting") return;
    if (room.ownsRoom()) {
      maybeStartCountdown();
      if (Date.now() - countdown.startedAt > COUNTDOWN_LIMIT_MS) {
        startHostCountdown();
      }
    } else if (Date.now() - countdown.lastReadyAt > 1500) {
      countdown.lastReadyAt = Date.now();
      sendRoom({ t: "raceReady" });
    }
  }

  function updateCountdownNote() {
    if (!countdown || !room.ownsRoom()) return;
    var snap = room.snapshot();
    var ready = 0;
    for (var i = 0; i < snap.players.length; i++) {
      if (countdown.ready[snap.players[i].id]) ready += 1;
    }
    countdown.note.textContent =
      "Waiting for players · " + ready + "/" + snap.players.length;
  }

  /** A guest announced that its race screen is up. */
  function markRaceReady(from) {
    if (!room.ownsRoom() || !from) return;
    var players = room.snapshot().players;
    var known = false;
    for (var i = 0; i < players.length; i++) {
      if (players[i].id === from) {
        known = true;
        break;
      }
    }
    if (!known) return;
    if (!countdown) {
      if (countdownDoneToken === raceToken) {
        var late = peerByPlayerId(from);
        if (late) sendRoom({ t: "raceCountdown", seconds: 0 }, late);
      } else {
        earlyReady[from] = true;
      }
      return;
    }
    if (countdown.stage === "waiting") {
      countdown.ready[from] = true;
      updateCountdownNote();
      maybeStartCountdown();
    } else if (countdown.stage === "counting") {
      var peer = peerByPlayerId(from);
      if (peer) {
        sendRoom(
          {
            t: "raceCountdown",
            seconds: Math.max(
              1,
              Math.ceil((countdown.endsAt - Date.now()) / 1000)
            ),
          },
          peer
        );
      }
    } else {
      var finished = peerByPlayerId(from);
      if (finished) sendRoom({ t: "raceCountdown", seconds: 0 }, finished);
    }
  }

  function maybeStartCountdown() {
    if (!countdown || countdown.stage !== "waiting" || !room.ownsRoom()) {
      return false;
    }
    var players = room.snapshot().players;
    for (var i = 0; i < players.length; i++) {
      if (!countdown.ready[players[i].id]) return false;
    }
    startHostCountdown();
    return true;
  }

  function startHostCountdown() {
    if (!countdown || countdown.stage !== "waiting" || !room.ownsRoom()) return;
    countdown.stage = "arming";
    sendRoom({ t: "raceCountdown", seconds: COUNTDOWN_SECONDS });
    startRaceCountdown(COUNTDOWN_SECONDS);
  }

  function startRaceCountdown(seconds) {
    if (!countdown) return;
    if (countdown.stage === "counting" || countdown.stage === "go") return;
    var secs = Number(seconds);
    if (!isFinite(secs) || secs <= 0) {
      clearCountdown();
      return;
    }
    secs = Math.max(1, Math.min(10, Math.round(secs)));
    countdown.stage = "counting";
    countdown.endsAt = Date.now() + secs * 1000;
    countdown.holding = true;
    countdown.lastNumber = "";
    countdown.root.className = "mp-countdown is-counting";
    countdown.note.textContent = "";
    if (countdown.waitTimer !== null) {
      window.clearInterval(countdown.waitTimer);
      countdown.waitTimer = null;
    }
    countdown.timer = window.setInterval(tickCountdown, 80);
    tickCountdown();
  }

  function tickCountdown() {
    if (!countdown) return;
    var remaining = countdown.endsAt - Date.now();
    if (remaining > 0) {
      var text = String(Math.ceil(remaining / 1000));
      if (text !== countdown.lastNumber) {
        countdown.lastNumber = text;
        countdown.number.textContent = text;
        countdown.number.classList.remove("mp-countdown-pop");
        void countdown.number.offsetWidth;
        countdown.number.classList.add("mp-countdown-pop");
      }
      return;
    }
    if (countdown.stage !== "go") {
      countdown.stage = "go";
      countdown.holding = false;
      countdown.goAt = Date.now();
      countdown.number.textContent = "GO!";
      countdown.root.className = "mp-countdown is-counting is-go";
      countdown.number.classList.remove("mp-countdown-pop");
      void countdown.number.offsetWidth;
      countdown.number.classList.add("mp-countdown-pop");
      return;
    }
    if (Date.now() - countdown.goAt > 900) clearCountdown();
  }

  function clearCountdown() {
    if (!countdown) return;
    if (countdown.timer !== null) window.clearInterval(countdown.timer);
    if (countdown.waitTimer !== null) window.clearInterval(countdown.waitTimer);
    if (countdown.root && countdown.root.parentNode) {
      countdown.root.parentNode.removeChild(countdown.root);
    }
    countdownDoneToken = countdown.token;
    countdown = null;
  }

  /**
   * Sends every player to the host's track by driving the game's own track
   * screen: open the Play menu, then click the matching card. Our capture-phase
   * interceptor is switched off first, so the game's real "start this track"
   * handler runs and the race begins normally.
   */
  function findMenuPlayTile() {
    var container = document.querySelector('.menu > .main-buttons-container');
    return container ? findTileByIcon(container, 'play.svg') : null;
  }

  function startRaceOnTrack(track) {
    if (!track) return;
    // A new race gets a fresh countdown; the factory hook mounts it once the
    // race screen (and its car renderer) is really up.
    clearCountdown();
    raceToken += 1;
    earlyReady = {};
    var play = findMenuPlayTile();
    if (!play) {
      // The player is not on the main menu (garage, results screen, ...).
      status = "error";
      statusDetail =
        "Race started on " + prettyTrackName(track) + " — open Play and pick that track";
      openLobby();
      return;
    }
    trackPick.active = false;
    trackPick.seen = false;
    // A guest that has never opened the Play menu loads every track card
    // from scratch, which can take a while on a slow device. Ten seconds was
    // short enough that the guest gave up and stayed in the lobby while the
    // host raced.
    trackPick.pending = {
      track: track,
      stage: "card",
      deadline: Date.now() + 60000,
      playClickedAt: Date.now(),
    };
    closeOverlay();
    play.click();
  }

  /** The game's own Play button on the track preview screen. */
  function findPreviewPlay() {
    var buttons = document.querySelectorAll(".menu button.play");
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i].getBoundingClientRect().width > 0) return buttons[i];
    }
    return null;
  }

  /**
   * Drives the game's two-step start: click the matching card on the track
   * list, which opens that track's preview, then click Play there. Clicking a
   * card alone only previews the track - it does not start a race.
   */
  function startPendingRace() {
    var pending = trackPick.pending;
    if (!pending) return false;
    if (document.hidden) {
      // The game builds its screens on requestAnimationFrame, which a
      // background tab freezes. Expiring a start here would strand a guest
      // whose screen was off or whose tab was behind another window.
      pending.deadline = Math.max(pending.deadline, Date.now() + 30000);
      return false;
    }
    if (pending.stage === "card") {
      var screenNode = document.querySelector(".track-selection");
      if (screenNode) {
        var card = findTrackCard(screenNode, pending.track);
        if (card) {
          pending.stage = "play";
          pending.deadline = Date.now() + 15000;
          // The game's handler lives on the card's button.
          (card.querySelector("button") || card).click();
          return true;
        }
      } else if (Date.now() - pending.playClickedAt > 1500) {
        // A click made while the tab was hidden can be swallowed: the game's
        // menu builds on requestAnimationFrame, which background tabs freeze.
        // Re-open it until the screen actually appears.
        var playTile = findMenuPlayTile();
        if (playTile) {
          pending.playClickedAt = Date.now();
          playTile.click();
        }
      }
    } else {
      var playButton = findPreviewPlay();
      if (playButton) {
        trackPick.pending = null;
        playButton.click();
        return true;
      }
    }
    if (Date.now() > pending.deadline) {
      var wanted = prettyTrackName(pending.track);
      trackPick.pending = null;
      status = "error";
      statusDetail = 'Track "' + wanted + '" could not be opened';
      closeGameTrackScreen();
      openLobby();
    }
    return false;
  }

  function findTrackCard(screenNode, track) {
    var cards = screenNode.querySelectorAll('.track');
    for (var i = 0; i < cards.length; i++) {
      var titleNode = cards[i].querySelector('.track-title p');
      if (!titleNode) continue;
      var title = titleNode.textContent.trim();
      // matchTrackFile needs tracks.json; before it loads it returns the title
      // unchanged, so compare both the mapped name and the raw title.
      if (matchTrackFile(title) === track || title === track) return cards[i];
    }
    return null;
  }

  /** Keeps our state in step with the game's screen appearing and closing. */
  function watchGameTrackScreen() {
    // Nothing to watch unless the host is picking a track or a race start is
    // waiting for the screen; this keeps races free of track-screen scans.
    if (!trackPick.active && !trackPick.pending) {
      trackPick.bound = null;
      return;
    }
    var screenNode = document.querySelector('.track-selection');
    if (screenNode) {
      trackPick.seen = true;
      if (trackPick.bound !== screenNode) bindGameTrackScreen(screenNode);
      // The track list stays open while the player chooses: only a pending
      // start has anything to do here. Falling through would treat the open
      // screen as "closed without a selection".
      if (trackPick.pending) startPendingRace();
      return;
    }
    trackPick.bound = null;
    // A preview opened by a pending start replaces the list, so advance the
    // start even though no track screen is mounted right now.
    if (trackPick.pending) {
      startPendingRace();
      return;
    }
    if (trackPick.active && trackPick.seen) {
      // Closed without a selection (Back), so return to the host dialog.
      trackPick.active = false;
      trackPick.seen = false;
      openHost();
    }
  }

  // --- lobby ----------------------------------------------------------------

  function openLobby() {
    var snap = room.snapshot();
    var windowNode = el("div", "mp-window");
    var title =
      status === "connecting"
        ? "Connecting…"
        : snap.isHost
        ? "Hosting Multiplayer Game"
        : "Multiplayer Lobby";
    windowNode.appendChild(el("p", "mp-title", title));

    var body = el("div", "mp-body");
    if (status === "error" && statusDetail) {
      body.appendChild(el("p", "mp-error", statusDetail));
    } else if (statusDetail) {
      body.appendChild(el("p", "mp-note", statusDetail));
    }

    var codeSection = el("div", "mp-section");
    codeSection.appendChild(el("p", "mp-label", "Invite Code"));
    codeSection.appendChild(el("p", "mp-code", snap.roomCode || "—"));
    var settingsLine = [];
    settingsLine.push(snap.settings.mode === "competitive" ? "Competitive" : "Casual");
    settingsLine.push(snap.maxPlayers + " players max");
    if (snap.settings.track) settingsLine.push(prettyTrackName(snap.settings.track));
    codeSection.appendChild(el("p", "mp-note", settingsLine.join(" · ")));
    if (link) {
      var peerCount = link.peerList().length;
      codeSection.appendChild(
        el(
          "p",
          "mp-note",
          "Connection: WebRTC · " +
            peerCount +
            (peerCount === 1 ? " peer" : " peers")
        )
      );
    } else if (signaling && signaling.label) {
      codeSection.appendChild(el("p", "mp-note", "Signaling: " + signaling.label));
    } else {
      codeSection.appendChild(el("p", "mp-note", "Signaling: connecting..."));
    }
    if (signaling && !signaling.relayed) {
      codeSection.appendChild(
        el("p", "mp-note", "Online relay unavailable - only tabs of this browser can join.")
      );
    }
    body.appendChild(codeSection);

    var playersSection = el("div", "mp-section");
    playersSection.appendChild(
      el("p", "mp-label", "Players (" + snap.count + "/" + snap.maxPlayers + ")")
    );
    if (snap.count === 0) {
      playersSection.appendChild(el("p", "mp-note", "No players yet."));
    }
    snap.players.forEach(function (player) {
      var row = el("div", "mp-player-row" + (player.isLocal ? " mp-is-self" : ""));
      var name = el("span", "mp-player-name", player.name);
      var meta = el(
        "span",
        "mp-player-meta",
        (player.id === snap.hostId ? "host" : "player") +
          (player.state && typeof player.state.v === "number"
            ? " · " + player.state.v + " km/h"
            : " · idle")
      );
      row.appendChild(name);
      row.appendChild(meta);
      playersSection.appendChild(row);
    });
    body.appendChild(playersSection);
    windowNode.appendChild(body);

    var footer = el("div", "mp-footer");
    var back = iconButton("mp-back", "Back", "images/back.svg");
    back.addEventListener("click", function () {
      leave();
      closeOverlay();
    });
    footer.appendChild(back);
    footer.appendChild(el("span", "mp-spacer"));

    // Only the host can start, and only once a track is chosen: every peer has
    // to open the same track, so an unnamed track would leave them stranded.
    if (snap.isHost) {
      var startLabel = snap.settings.track ? "Start Race" : "Select a track to start";
      var start = iconButton("mp-start", "Start Race", null, startLabel);
      start.disabled = !snap.settings.track;
      start.title = snap.settings.track
        ? "Start the race on " + prettyTrackName(snap.settings.track)
        : "Pick a track in the host dialog first";
      start.addEventListener("click", function () {
        var message = room.beginRace();
        if (!message) return;
        sendRoom(message);
        startRaceOnTrack(message.track);
      });
      footer.appendChild(start);
    }
    windowNode.appendChild(footer);

    openOverlay("lobby", windowNode);
    renderRaceChip();
  }

  // --- in-race chip ---------------------------------------------------------

  var raceChipText = null;

  function renderRaceChip() {
    var active = status === "joined" && room.roomCode;
    if (!active) {
      if (raceChip && raceChip.style.display !== "none") {
        raceChip.style.display = "none";
        raceChipText = null;
      }
      return;
    }
    if (!isAttached(raceChip)) {
      raceChip = el("div", "mp-race-status");
      raceChip.style.whiteSpace = "pre-line";
      (document.getElementById("ui") || document.body).appendChild(raceChip);
      raceChipText = null;
    }
    if (raceChip.style.display !== "block") raceChip.style.display = "block";
    var snap = room.snapshot();
    var lines = [snap.roomCode + " · " + snap.count + "/" + snap.maxPlayers];
    snap.players.forEach(function (player) {
      if (player.isLocal) return;
      var speed =
        player.state && typeof player.state.v === "number"
          ? player.state.v + " km/h"
          : "idle";
      lines.push(player.name + " · " + speed);
    });
    // Re-writing identical text still triggers layout and a DOM mutation, so
    // only touch the chip when something actually changed.
    var text = lines.join("\n");
    if (text !== raceChipText) {
      raceChip.textContent = text;
      raceChipText = text;
    }
  }

  function boot() {
    watchMenu();
    // Peer speeds arrive ~12 Hz; refresh the chip a few times a second so it
    // stays live without rebuilding the lobby under the user's cursor.
    // Track titles are matched back to file names from this list.
    loadTracks().catch(function () {});
    window.addEventListener("resize", function () {
      // The garage toolbar's height is cached; a resize invalidates it.
      garageCache.top = null;
      garageCache.barHeight = 0;
    });
    window.setInterval(function () {
      renderRaceChip();
      // Screens are created and destroyed as the player navigates, and the
      // nickname changes when a profile is switched. The pass is coalesced and
      // does almost nothing while none of our screens are up.
      scheduleDomPass();
    }, 500);
    window.addEventListener("keydown", blockCountdownKeys, true);
    window.addEventListener("keyup", blockCountdownKeys, true);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && overlay) closeOverlay();
    });
    // A start that arrived while this tab was hidden can resume when the
    // player comes back to it.
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && trackPick.pending) startPendingRace();
    });
    window.addEventListener("beforeunload", function () {
      sendRoom(room.bye());
    });
    renderRaceChip();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
