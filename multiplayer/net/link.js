/*
 * PolyTrack multiplayer - WebRTC peer link.
 *
 * The official 0.6.3 build is host-authoritative: the host keeps one
 * RTCPeerConnection per guest and every client exchanges gameplay messages
 * over two negotiated data channels ("reliable" id 0, "unreliable" id 1).
 * A small JSON WebSocket protocol is used only to exchange SDP offers,
 * answers and ICE candidates; the 0.6.3 bundle's messages are
 * createInvite / joinInvite / acceptJoin / declineJoin / iceCandidate /
 * joinDisconnect, and this module keeps those names and payload shapes.
 *
 * The one difference is where signaling lives. The original service is not
 * ours to use, so the JSON messages travel over whatever room transport the page
 * already has (BroadcastChannel for same-browser tabs, Ably for real online
 * play). Gameplay never depends on that transport: it runs peer to peer over
 * the data channels.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PolyTrackLink = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var SIGNAL_TYPE = "mp";
  var JOIN_RETRY_MS = 2000;
  var JOIN_TIMEOUT_MS = 30000;
  var PENDING_TIMEOUT_MS = 30000;

  function randomSession() {
    return (
      "s" +
      Math.random().toString(36).slice(2, 10) +
      Date.now().toString(36).slice(-4)
    );
  }

  function channelPair(pc) {
    var reliable = pc.createDataChannel("reliable", { negotiated: true, id: 0 });
    reliable.binaryType = "arraybuffer";
    var unreliable = pc.createDataChannel("unreliable", {
      negotiated: true,
      id: 1,
      ordered: false,
      maxRetransmits: 0,
    });
    unreliable.binaryType = "arraybuffer";
    return { reliable: reliable, unreliable: unreliable };
  }

  /** RTCIceCandidate is not structured-cloneable; signal a plain object. */
  function plainCandidate(candidate) {
    if (!candidate) return null;
    if (typeof candidate.toJSON === "function") return candidate.toJSON();
    return {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
      usernameFragment: candidate.usernameFragment,
    };
  }

  /** RTCIceCandidate is not structured-cloneable; signal a plain object. */
  function plainCandidate(candidate) {
    if (!candidate) return null;
    if (typeof candidate.toJSON === "function") return candidate.toJSON();
    return {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
      usernameFragment: candidate.usernameFragment,
    };
  }

  function safeClose(pc) {
    try {
      pc.close();
    } catch (err) {
      /* already closed */
    }
  }

  function createPeerRecord(fields) {
    var listeners = [];
    return {
      id: fields.id,
      playerId: fields.playerId,
      nickname: fields.nickname,
      countryCode: fields.countryCode || null,
      carStyle: fields.carStyle || "",
      session: fields.session,
      pc: fields.pc,
      reliable: fields.reliable,
      unreliable: fields.unreliable,
      open: false,
      ping: null,
      onMessage: function (handler) {
        listeners.push(handler);
      },
      emit: function (data) {
        for (var i = 0; i < listeners.length; i++) {
          try {
            listeners[i](data);
          } catch (err) {
            if (typeof console !== "undefined") console.error("[PolyTrackLink]", err);
          }
        }
      },
      send: function (bytes) {
        if (this.reliable.readyState === "open") this.reliable.send(bytes);
      },
      sendUnreliable: function (bytes) {
        if (this.unreliable.readyState !== "open") return;
        try {
          this.unreliable.send(bytes);
        } catch (err) {
          /* a dropped unreliable packet is not an error */
        }
      },
      close: function () {
        safeClose(fields.pc);
      },
    };
  }

  /**
   * options:
   *   role        "host" | "guest"
   *   signaling   { send(payload) } - room-scoped JSON transport
   *   self        { id, name, carStyle, countryCode }
   *   maxPlayers  host only
   *   iceServers  RTCConfiguration.iceServers
   *   onPeer(peer), onPeerLeave(peer), onError(message)
   */
  function createLink(options) {
    var opts = options || {};
    var role = opts.role === "host" ? "host" : "guest";
    var signaling = opts.signaling;
    var self = opts.self || { id: "anon", name: "Player", carStyle: "" };
    var iceServers = opts.iceServers || [{ urls: "stun:stun.l.google.com:19302" }];
    var maxPlayers = Math.max(2, opts.maxPlayers || 16);
    var onPeer = opts.onPeer || function () {};
    var onPeerLeave = opts.onPeerLeave || function () {};
    var onError = opts.onError || function () {};

    var peers = {}; // session -> peer
    var pending = {}; // session -> { pc, reliable, unreliable, ice, createdAt }
    var earlyIce = {}; // session -> candidates that arrived before the offer
    var nextClientId = 1;
    var closed = false;
    var log = [];
    var guestSession = randomSession();
    var guestPc = null;
    var guestOffer = null;
    var joinTimer = 0;
    var joinDeadline = 0;

    function note(text) {
      log.push(Math.round(Date.now() % 100000) + " " + text);
      if (log.length > 120) log.shift();
      if (typeof window !== "undefined" && window.POLYTRACK_MP_DEBUG) console.log("[PolyTrackLink] " + text);
    }

    function sendSignal(message) {
      note("send " + message.type + (message.session ? " " + message.session.slice(0, 6) : ""));
      message.t = SIGNAL_TYPE;
      try {
        signaling.send(message);
      } catch (err) {
        onError(err && err.message ? err.message : String(err));
      }
    }

    function attachIce(pc, session) {
      pc.addEventListener("icecandidate", function (event) {
        sendSignal({ type: "iceCandidate", session: session, candidate: plainCandidate(event.candidate) });
      });
    }

    function watchConnection(pc, session, cleanup) {
      function check() {
        var state = pc.connectionState;
        note("pc " + state + " ice " + pc.iceConnectionState);
        if (state === "failed" || state === "disconnected" || state === "closed") cleanup();
      }
      pc.addEventListener("connectionstatechange", check);
      pc.addEventListener("iceconnectionstatechange", check);
    }

    function bindChannel(peer) {
      peer.reliable.onopen = function () {
        if (closed) return;
        note("channel open " + String(peer.session).slice(0, 6));
        peer.open = true;
        onPeer(peer);
      };
      peer.reliable.onclose = function () {
        dropPeer(peer);
      };
      peer.reliable.onmessage = function (event) {
        peer.emit(event.data);
      };
      peer.unreliable.onmessage = function (event) {
        peer.emit(event.data);
      };
    }

    function dropPeer(peer) {
      if (peer.dropped) return;
      peer.dropped = true;
      delete peers[peer.session];
      peer.close();
      onPeerLeave(peer);
    }

    // ------------------------------------------------------------- host side

    function hostAccept(message, from) {
      if (closed || role !== "host") return;
      if (!message || message.type !== "joinInvite") return;
      var session = message.session;
      note("host: joinInvite " + String(session).slice(0, 6));
      if (typeof session !== "string" || typeof message.offer !== "string") return;
      if (peers[session]) return; // duplicate retry
      if (Object.keys(peers).length + Object.keys(pending).length >= maxPlayers) {
        sendSignal({ type: "declineJoin", session: session, reason: "SessionFull" });
        return;
      }
      if (pending[session]) return;

      var pc = new RTCPeerConnection({ iceServers: iceServers });
      var channels = channelPair(pc);
      var record = {
        pc: pc,
        reliable: channels.reliable,
        unreliable: channels.unreliable,
        ice: [],
        offerSet: false,
        createdAt: Date.now(),
        playerId: message.playerId,
        nickname: message.nickname,
        countryCode: message.countryCode,
        carStyle: message.carStyle,
      };
      pending[session] = record;

      var cleanup = function () {
        if (pending[session] === record) delete pending[session];
        var peer = peers[session];
        if (peer) dropPeer(peer);
        safeClose(pc);
      };
      watchConnection(pc, session, cleanup);

      pc.addEventListener("icecandidate", function (event) {
        sendSignal({ type: "iceCandidate", session: session, candidate: plainCandidate(event.candidate) });
      });

      var peer = createPeerRecord({
        id: nextClientId++,
        playerId: message.playerId,
        nickname: message.nickname,
        countryCode: message.countryCode,
        carStyle: message.carStyle,
        session: session,
        pc: pc,
        reliable: channels.reliable,
        unreliable: channels.unreliable,
      });
      bindChannel(peer);

      pc.setRemoteDescription({ type: "offer", sdp: message.offer })
        .then(function () {
          // The guest starts gathering as soon as it builds its offer, so some
          // of its candidates can arrive here before the offer itself did.
          var early = earlyIce[session] || [];
          delete earlyIce[session];
          for (var i = 0; i < early.length; i++) {
            if (early[i]) pc.addIceCandidate(early[i]).catch(function () {});
          }
          return pc.createAnswer();
        })
        .then(function (answer) {
          return pc.setLocalDescription(answer).then(function () {
            return answer;
          });
        })
        .then(function (answer) {
          if (closed) return;
          record.offerSet = true;
          peers[session] = peer;
          delete pending[session];
          note("host: answer ready");
          sendSignal({
            type: "acceptJoin",
            session: session,
            answer: answer.sdp,
            mods: [],
            isModsVanillaCompatible: true,
            clientId: peer.id,
            // The guest has no room transport to learn who the host is, so
            // the host's identity rides along with the answer.
            hostId: self.id,
            hostName: self.name,
            hostColors: self.carStyle || "",
          });
          return flushIce(session, record, message.from || from);
        })
        .catch(function (err) {
          sendSignal({ type: "declineJoin", session: session, reason: "WebRTCError" });
          cleanup();
          onError("WebRTC answer failed: " + (err && err.message ? err.message : err));
        });
    }

    function flushIce(session, record, peerConnection) {
      // Candidates that arrived before the offer was applied.
      var peer = peers[session];
      var pc = peer ? peer.pc : null;
      if (!pc) return;
      for (var i = 0; i < record.ice.length; i++) {
        pc.addIceCandidate(record.ice[i]).catch(function () {});
      }
      record.ice.length = 0;
    }

    // ------------------------------------------------------------ guest side

    function guestBegin() {
      if (closed || role !== "guest") return;
      if (guestPc) return;
      note("guest: begin");
      joinDeadline = Date.now() + JOIN_TIMEOUT_MS;
      guestPc = new RTCPeerConnection({ iceServers: iceServers });
      var channels = channelPair(guestPc);
      var peer = createPeerRecord({
        id: 0,
        playerId: self.id,
        nickname: self.name,
        countryCode: self.countryCode,
        carStyle: self.carStyle,
        session: guestSession,
        pc: guestPc,
        reliable: channels.reliable,
        unreliable: channels.unreliable,
      });
      bindChannel(peer);
      peers[guestSession] = peer;

      attachIce(guestPc, guestSession);
      watchConnection(guestPc, guestSession, function () {
        if (peer.open) dropPeer(peer);
        guestReset();
      });

      guestPc
        .createOffer()
        .then(function (offer) {
          guestOffer = offer;
          return guestPc.setLocalDescription(offer);
        })
        .then(function () {
          note("guest: offer ready");
          sendJoin();
          joinTimer = setInterval(function () {
            if (closed) return;
            if (peer.open) {
              stopJoinTimer();
              return;
            }
            if (Date.now() > joinDeadline) {
              stopJoinTimer();
              // An answer that is still being negotiated must not be thrown
              // away just because ICE is slow.
              if (!peer.answered) {
                guestReset();
                onError("No host answered the join request");
              }
              return;
            }
            sendJoin();
          }, JOIN_RETRY_MS);
        })
        .catch(function (err) {
          onError("WebRTC offer failed: " + (err && err.message ? err.message : err));
          guestReset();
        });
    }

    function sendJoin() {
      if (!guestOffer || !guestOffer.sdp) return;
      sendSignal({
        type: "joinInvite",
        session: guestSession,
        offer: guestOffer.sdp,
        version: "0.6.3",
        mods: [],
        isModsVanillaCompatible: true,
        nickname: self.name,
        countryCode: self.countryCode || null,
        carStyle: self.carStyle || "",
        playerId: self.id,
      });
    }

    function stopJoinTimer() {
      if (joinTimer) {
        clearInterval(joinTimer);
        joinTimer = 0;
      }
    }

    function guestReset() {
      stopJoinTimer();
      if (guestPc) safeClose(guestPc);
      guestPc = null;
      guestOffer = null;
      delete peers[guestSession];
    }

    // ------------------------------------------------------------- dispatch

    function handleSignal(from, message) {
      if (closed || !message || message.t !== SIGNAL_TYPE) return;
      var type = message.type;
      if (role === "host") {
        if (type === "joinInvite") {
          message.from = from;
          hostAccept(message, from);
          return;
        }
        if (type === "iceCandidate") {
          var record = pending[message.session];
          var peer = peers[message.session];
          var pc = peer ? peer.pc : record ? record.pc : null;
          if (!message.candidate) return;
          if (!pc) {
            if (!earlyIce[message.session]) earlyIce[message.session] = [];
            if (earlyIce[message.session].length < 40) earlyIce[message.session].push(message.candidate);
            return;
          }
          if (record && !record.offerSet) record.ice.push(message.candidate);
          else pc.addIceCandidate(message.candidate).catch(function () {});
          return;
        }
        if (type === "joinDisconnect") {
          var leaving = peers[message.session];
          if (leaving) dropPeer(leaving);
          var queued = pending[message.session];
          if (queued) {
            safeClose(queued.pc);
            delete pending[message.session];
          }
          return;
        }
        return;
      }

      // Guest
      if (type === "hostReady") {
        // The host just came online. A join published before that reached
        // nobody, so offer again now instead of waiting for the retry timer.
        var waiting = peers[guestSession];
        if (guestPc && guestOffer && waiting && !waiting.answered) sendJoin();
        return;
      }
      if (type === "acceptJoin") {
        if (!guestPc || message.session !== guestSession) return;
        if (typeof message.answer !== "string" || typeof message.clientId !== "number") return;
        var guest = peers[guestSession];
        if (!guest) return;
        // Both signaling paths (tab + relay) may deliver the same answer.
        if (guest.answered) return;
        note("guest: acceptJoin");
        guest.id = message.clientId;
        if (typeof message.hostId === "string" && message.hostId) {
          guest.playerId = message.hostId;
        }
        if (typeof message.hostName === "string" && message.hostName) {
          guest.nickname = message.hostName;
        }
        if (typeof message.hostColors === "string") {
          guest.carStyle = message.hostColors;
        }
        guest.answered = true;
        stopJoinTimer();
        guestPc
          .setRemoteDescription({ type: "answer", sdp: message.answer })
          .then(function () {
            note("guest: answer applied");
            return flushGuestIce();
          })
          .catch(function (err) {
            note("guest: answer rejected " + (err && err.message ? err.message : err));
            onError("WebRTC answer rejected: " + (err && err.message ? err.message : err));
          });
        return;
      }
      if (type === "declineJoin" && message.session === guestSession) {
        guestReset();
        onError("Join declined: " + (message.reason || "unknown"));
        return;
      }
      if (type === "iceCandidate" && message.session === guestSession) {
        if (!guestPc) return;
        if (guestPc.remoteDescription) {
          if (message.candidate) guestPc.addIceCandidate(message.candidate).catch(function () {});
        } else {
          guestIce.push(message.candidate);
        }
      }
    }

    var guestIce = [];
    function flushGuestIce() {
      if (!guestPc) return;
      for (var i = 0; i < guestIce.length; i++) {
        if (guestIce[i]) guestPc.addIceCandidate(guestIce[i]).catch(function () {});
      }
      guestIce.length = 0;
    }

    // ---------------------------------------------------------------- public

    var link = {
      role: role,
      selfId: self.id,
      peers: peers,
      log: log,
      handleSignal: handleSignal,
      /** Guest: begin sending join requests. Host: no-op. */
      connect: function () {
        if (role === "guest") guestBegin();
      },
      /** Guest: re-offer after a hidden tab's retry timer was throttled. */
      retryJoin: function () {
        if (role !== "guest" || !guestPc || !guestOffer) return;
        var peer = peers[guestSession];
        if (peer && peer.open) return;
        sendJoin();
      },
      /** Host broadcasts "I am here" so guests can start immediately. */
      announce: function () {
        if (role === "host") sendSignal({ type: "hostReady" });
      },
      peerList: function () {
        var list = [];
        for (var key in peers) if (peers[key].open) list.push(peers[key]);
        return list;
      },
      close: function () {
        if (closed) return;
        closed = true;
        stopJoinTimer();
        for (var key in peers) {
          if (peers[key].open) sendSignal({ type: "joinDisconnect", session: peers[key].session });
          safeClose(peers[key].pc);
        }
        for (var pendingKey in pending) safeClose(pending[pendingKey].pc);
        peers = {};
        pending = {};
        guestPc = null;
      },
    };

    if (role === "guest") {
      // The guest starts on its own: the host's room presence is announced by
      // the caller, who calls connect() once it has seen the host.
      joinDeadline = 0;
    }

    // Expire joins that never completed, so a broken offer cannot occupy a
    // slot for the whole session.
    var sweepTimer = setInterval(function () {
      if (closed) {
        clearInterval(sweepTimer);
        return;
      }
      var now = Date.now();
      for (var session in pending) {
        if (now - pending[session].createdAt > PENDING_TIMEOUT_MS) {
          safeClose(pending[session].pc);
          delete pending[session];
        }
      }
    }, 5000);

    return link;
  }

  return {
    SIGNAL_TYPE: SIGNAL_TYPE,
    randomSession: randomSession,
    createLink: createLink,
    channelPair: channelPair,
  };
});
