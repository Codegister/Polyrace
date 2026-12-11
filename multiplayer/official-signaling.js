/*
 * PolyTrack 0.6.3 official multiplayer - signaling bridge.
 *
 * The official client opens `WebSocket` connections to
 * `/v6/multiplayer/host` and `/v6/multiplayer/join`. GitHub Pages cannot run
 * that server, so this file gives the client the same WebSocket interface and
 * moves the small JSON signaling messages over the mirror's public relay.
 * The game still runs its own official lobby, WebRTC links and car netcode.
 *
 * The bridge has no game logic. It assigns an invite code, forwards join and
 * ICE messages, and answers the client's createInvite request.
 */
(function () {
  "use strict";

  var signaling = window.PolyTrackSignaling;
  if (!signaling) {
    if (typeof console !== "undefined") {
      console.error("[PolyTrackOfficialSignaling] signaling module is missing");
    }
    return;
  }

  var CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var CODE_LENGTH = 5;
  var INVITE_TIMEOUT_MS = 3600000;
  var DEDUPE_MS = 5000;
  var TOPIC_PREFIX = "official-";
  var ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    {
      urls: "turn:openrelay.metered.ca:80",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
    {
      urls: "turn:openrelay.metered.ca:443",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
    {
      urls: "turns:openrelay.metered.ca:443",
      username: "openrelayproject",
      credential: "openrelayproject",
    },
  ];
  // The official join client creates its peer connection without ICE servers.
  // Add the same servers the host receives so both sides can gather relay
  // candidates and connect on mobile networks.
  (function patchPeerConnection() {
    var NativePeerConnection = window.RTCPeerConnection;
    if (!NativePeerConnection) return;
    function PatchedPeerConnection(config) {
      var next = config || {};
      if (!next.iceServers || next.iceServers.length === 0) {
        next.iceServers = ICE_SERVERS;
      }
      return new NativePeerConnection(next);
    }
    PatchedPeerConnection.prototype = NativePeerConnection.prototype;
    window.RTCPeerConnection = PatchedPeerConnection;
  })();

  function makeCode() {
    var out = "";
    for (var i = 0; i < CODE_LENGTH; i++) {
      out += CODE_ALPHABET.charAt(Math.floor(Math.random() * CODE_ALPHABET.length));
    }
    return out;
  }

  function makeClientId() {
    return (
      "s" +
      Math.random().toString(36).slice(2, 10) +
      Date.now().toString(36).slice(-4)
    );
  }

  function makeSession() {
    return (
      "r" +
      Math.random().toString(36).slice(2, 10) +
      Date.now().toString(36).slice(-4)
    );
  }

  function FakeSocket(role) {
    this.role = role;
    this.clientId = makeClientId();
    this.readyState = 0;
    this.listeners = { open: [], message: [], close: [], error: [] };
    this.queue = [];
    this.transport = null;
    this.code = null;
    this.key = null;
    this.session = role === "join" ? makeSession() : null;
    this.closed = false;
    this.seen = new Map();
    this.joins = new Set();
    var self = this;
    setTimeout(function () {
      self.open();
    }, 0);
  }

  FakeSocket.prototype.addEventListener = function (type, handler) {
    if (typeof handler !== "function") return;
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(handler);
  };

  FakeSocket.prototype.removeEventListener = function (type, handler) {
    var list = this.listeners[type];
    if (!list) return;
    var index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  };

  FakeSocket.prototype.emit = function (type, event) {
    var property = this["on" + type];
    if (typeof property === "function") {
      try {
        property.call(this, event);
      } catch (err) {
        if (typeof console !== "undefined") console.error(err);
      }
    }
    var list = this.listeners[type];
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      try {
        list[i].call(this, event);
      } catch (err) {
        if (typeof console !== "undefined") console.error(err);
      }
    }
  };

  FakeSocket.prototype.open = function () {
    if (this.closed) return;
    this.readyState = 1;
    this.emit("open", {});
  };

  FakeSocket.prototype.send = function (text) {
    if (this.closed) return;
    var message;
    try {
      message = JSON.parse(String(text));
    } catch (err) {
      return;
    }
    if (!message || typeof message !== "object") return;

    // The official server answers its own keep-alive. Do the same locally so
    // the invite and join sockets do not time out while the relay is quiet.
    if (message.type === "ping") {
      this.emit("message", {
        data: JSON.stringify({ version: "0.6.3", type: "pong" }),
      });
      return;
    }

    if (this.role === "host" && message.type === "createInvite") {
      this.createInvite(message);
      return;
    }
    if (
      this.role === "join" &&
      (message.type === "joinInvite" ||
        (message.type === undefined &&
          "inviteCode" in message &&
          "offer" in message))
    ) {
      this.joinInvite(message);
      return;
    }
    // The join client sends its first ICE candidates without a type or a
    // session. The official server tags them with the new session before it
    // forwards them to the host.
    if (
      this.role === "join" &&
      message.type === undefined &&
      "candidate" in message
    ) {
      this.sendPayload({
        version: "0.6.3",
        type: "iceCandidate",
        session: this.session,
        candidate: message.candidate,
      });
      return;
    }
    this.sendPayload(message);
  };

  FakeSocket.prototype.createInvite = function (message) {
    this.key = typeof message.key === "string" ? message.key : makeCode();
    if (this.code !== null) {
      this.answerCreateInvite(this.key);
      return;
    }
    this.code = makeCode();
    this.start(this.code, this.key);
  };

  FakeSocket.prototype.joinInvite = function (message) {
    if (typeof message.inviteCode !== "string" || !message.inviteCode) {
      this.fail("Missing invite code");
      return;
    }
    this.code = message.inviteCode;
    // The official server adds the session and the ICE server list to the
    // join request before the host sees it. The host validates both.
    message.type = "joinInvite";
    message.session = this.session;
    message.iceServers = ICE_SERVERS;
    this.start(this.code, null);
    this.queue.push(JSON.stringify(message));
  };

  FakeSocket.prototype.answerCreateInvite = function (key) {
    this.emit("message", {
      data: JSON.stringify({
        version: "0.6.3",
        type: "createInvite",
        inviteCode: this.code,
        key: key,
        timeoutMilliseconds: INVITE_TIMEOUT_MS,
        censoredNickname: null,
      }),
    });
  };

  FakeSocket.prototype.start = function (code, key) {
    var self = this;
    var local = null;
    try {
      if (
        window.PolyTrackTransportLocal &&
        window.PolyTrackTransportLocal.supports()
      ) {
        local = window.PolyTrackTransportLocal.createLocalTransport(
          TOPIC_PREFIX + code,
          this.clientId
        );
      }
    } catch (err) {
      local = null;
    }

    signaling
      .createDirectSignaling({
        code: TOPIC_PREFIX + code,
        clientId: this.clientId,
        relay: true,
        local: local,
      })
      .then(function (transport) {
        if (self.closed) {
          try {
            transport.close();
          } catch (err) {
            /* already closed */
          }
          return;
        }
        self.transport = transport;
        transport.onMessage(function (from, payload) {
          self.receive(payload);
        });
        if (self.role === "host") self.answerCreateInvite(key);
        self.flush();
      })
      .catch(function (err) {
        self.fail(err && err.message ? err.message : String(err));
      });
  };

  FakeSocket.prototype.flush = function () {
    if (!this.transport) return;
    var queued = this.queue;
    this.queue = [];
    for (var i = 0; i < queued.length; i++) {
      var message;
      try {
        message = JSON.parse(queued[i]);
      } catch (err) {
        continue;
      }
      this.sendPayload(message);
    }
  };

  FakeSocket.prototype.sendPayload = function (message) {
    if (this.transport) {
      this.transport.send(message);
    } else {
      this.queue.push(JSON.stringify(message));
    }
  };

  FakeSocket.prototype.receive = function (payload) {
    if (this.closed || !payload || typeof payload !== "object") return;
    if (
      this.role === "join" &&
      typeof payload.session === "string" &&
      payload.session !== this.session
    ) {
      return;
    }
    if (this.role === "host" && payload.type === "joinInvite") {
      if (typeof payload.session === "string" && this.joins.has(payload.session)) {
        return;
      }
      if (typeof payload.session === "string") this.joins.add(payload.session);
    }
    var signature;
    try {
      signature = JSON.stringify(payload);
    } catch (err) {
      return;
    }
    // The local tab channel and the relay both carry the same message. Keep
    // one copy so the official client does not apply an answer twice.
    if (this.seen.has(signature)) return;
    this.seen.set(signature, true);
    var self = this;
    setTimeout(function () {
      self.seen.delete(signature);
    }, DEDUPE_MS);
    this.emit("message", { data: signature });
  };

  FakeSocket.prototype.fail = function (message) {
    if (this.closed) return;
    this.emit("error", { message: message });
    this.close();
  };

  FakeSocket.prototype.close = function () {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    if (this.transport) {
      try {
        this.transport.close();
      } catch (err) {
        /* already closed */
      }
      this.transport = null;
    }
    this.emit("close", {});
  };

  window.PolyTrackOfficialSignaling = {
    hostWebSocket: function () {
      return new FakeSocket("host");
    },
    joinWebSocket: function () {
      return new FakeSocket("join");
    },
    makeCode: makeCode,
  };
})();
