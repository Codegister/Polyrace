/*
 * PolyTrack multiplayer - signaling transports.
 *
 * WebRTC needs one thing before two machines can talk: a way to exchange an
 * SDP offer, an answer and ICE candidates. The official 0.6.3 build uses
 * the game's own server for that; this mirror must not, and a GitHub Pages
 * deployment has no server of its own.
 *
 * The relay below is a public pub/sub (ntfy.sh by default). It is used
 * strictly for signaling: a handful of small JSON messages per room. Gameplay
 * never touches it - car updates and room traffic run over the WebRTC data
 * channels. That keeps the relay's rate limits irrelevant once a race starts.
 *
 * Messages are published with a plain POST and received over a WebSocket.
 * A WebSocket is deliberate: SSE streams are buffered by some HTTP proxies,
 * which delays the handshake by a minute or more, while WebSocket frames pass
 * straight through.
 *
 * Same-browser tabs also get a BroadcastChannel, so a local pair connects
 * instantly and keeps working even when the relay is unreachable. Both
 * transports publish the same messages; the link dedupes them by session.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PolyTrackSignaling = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var DEFAULT_RELAY = "https://ntfy.sh";
  // A host that connects a moment late still sees a join request published in
  // the last few seconds. The room code is random per session, so replay stays
  // scoped to that session.
  var RELAY_WINDOW = "15s";
  // ntfy turns bodies over ~4 KB into file attachments, so an SDP offer that
  // big would never reach the peer. A data-only offer is well under 1 KB.
  var MAX_BODY = 3800;
  var OPEN_TIMEOUT_MS = 6000;
  var RECONNECT_MS = 1000;
  var MAX_RECONNECT_MS = 5000;

  function topicFor(code) {
    var clean = code === undefined || code === null ? "" : String(code);
    return "polytrack-mp-" + clean.trim().toLowerCase();
  }

  function relayEndpoint(baseUrl, code) {
    var base = String(baseUrl || DEFAULT_RELAY).replace(/\/+$/, "");
    return base + "/" + encodeURIComponent(topicFor(code));
  }

  function relaySocketUrl(baseUrl, code) {
    var base = String(baseUrl || DEFAULT_RELAY)
      .replace(/\/+$/, "")
      .replace(/^https:/i, "wss:")
      .replace(/^http:/i, "ws:");
    return base + "/" + encodeURIComponent(topicFor(code)) + "/ws?since=" + RELAY_WINDOW;
  }

  /** The relay envelope, kept pure so the Node tests can exercise it. */
  function encodeEnvelope(from, payload, at) {
    return JSON.stringify({
      from: String(from),
      at: typeof at === "number" ? at : Date.now(),
      payload: payload,
    });
  }

  function decodeEnvelope(text) {
    if (typeof text !== "string" || !text) return null;
    var data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      return null;
    }
    if (!data || typeof data !== "object") return null;
    if (typeof data.from !== "string" || !data.from) return null;
    if (!data.payload || typeof data.payload !== "object") return null;
    return {
      from: data.from,
      at: typeof data.at === "number" ? data.at : 0,
      payload: data.payload,
    };
  }

  /**
   * Subscribes to the room topic and resolves once the socket is open, so a
   * caller never publishes into a channel it is not listening on.
   *
   * options: code, clientId, baseUrl, timeoutMs,
   *          webSocketFactory(url) -> WebSocket, fetchImpl(url, init)
   */
  function createRelaySignaling(options) {
    var opts = options || {};
    var clientId = opts.clientId;
    var postUrl = relayEndpoint(opts.baseUrl, opts.code);
    var socketUrl = relaySocketUrl(opts.baseUrl, opts.code);
    var handlers = [];
    var socket = null;
    var transport = null;
    var closed = false;
    var ready = false;
    var retryTimer = 0;
    var reconnectDelay = RECONNECT_MS;

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timeoutMs = typeof opts.timeoutMs === "number" ? opts.timeoutMs : OPEN_TIMEOUT_MS;
      var timer = setTimeout(function () {
        fail(new Error("The online relay did not answer"));
      }, timeoutMs);

      function stopTimer() {
        if (!timer) return;
        clearTimeout(timer);
        timer = 0;
      }

      function closeSocket() {
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = 0;
        }
        if (!socket) return;
        var current = socket;
        socket = null;
        try {
          current.close();
        } catch (err) {
          /* already closed */
        }
      }

      function fail(err) {
        if (settled) return;
        settled = true;
        stopTimer();
        closeSocket();
        reject(err);
      }

      function dispatch(envelope) {
        if (closed || !envelope || envelope.from === clientId) return;
        for (var i = 0; i < handlers.length; i++) {
          try {
            handlers[i](envelope.from, envelope.payload);
          } catch (err) {
            if (typeof console !== "undefined") console.error("[PolyTrackSignaling]", err);
          }
        }
      }

      function onOpen() {
        ready = true;
        if (settled) return;
        settled = true;
        stopTimer();
        resolve(transport);
      }

      var factory = opts.webSocketFactory;
      if (!factory) {
        if (typeof WebSocket !== "function") {
          fail(new Error("WebSocket is not available"));
          return;
        }
        factory = function (target) {
          return new WebSocket(target);
        };
      }

      function open() {
        if (closed) return;
        try {
          socket = factory(socketUrl);
        } catch (err) {
          fail(err);
          return;
        }

        socket.onopen = onOpen;

        socket.onmessage = function (event) {
          var data;
          try {
            data = JSON.parse(event && event.data);
          } catch (err) {
            return;
          }
          if (!data || typeof data !== "object") return;
          // ntfy announces the subscription with an `open` event; the WebSocket
          // handshake itself only proves the TCP connection.
          if (data.event === "open") {
            onOpen();
            return;
          }
          if (data.event !== "message" || typeof data.message !== "string") return;
          dispatch(decodeEnvelope(data.message));
        };

        socket.onclose = function () {
          socket = null;
          if (closed) return;
          if (!ready) {
            fail(new Error("The online relay closed the connection"));
            return;
          }
          // Keep listening across a dropped socket; signaling is over in
          // seconds, but a missed ICE candidate would still stall the link.
          retryTimer = setTimeout(function () {
            retryTimer = 0;
            open();
          }, reconnectDelay);
          reconnectDelay = Math.min(MAX_RECONNECT_MS, reconnectDelay * 2);
        };

        socket.onerror = function () {
          /* onclose follows and decides whether to retry */
        };
      }

      var doFetch = opts.fetchImpl || (typeof fetch === "function" ? fetch : null);

      transport = {
        name: "relay",
        label: "online relay",
        relayed: true,
        send: function (payload) {
          if (closed || !doFetch) return;
          var body = encodeEnvelope(clientId, payload, Date.now());
          if (body.length > MAX_BODY) {
            if (typeof console !== "undefined") {
              console.error("[PolyTrackSignaling] signal too large for the relay");
            }
            return;
          }
          try {
            var request = doFetch(postUrl, {
              method: "POST",
              mode: "cors",
              headers: { "content-type": "text/plain;charset=UTF-8" },
              body: body,
              keepalive: true,
            });
            // A lost signal is retried by the link; never let a rejected
            // fetch surface as an unhandled rejection.
            if (request && typeof request.catch === "function") request.catch(function () {});
          } catch (err) {
            /* same: the link retries */
          }
        },
        onMessage: function (handler) {
          handlers.push(handler);
        },
        close: function () {
          if (closed) return;
          closed = true;
          closeSocket();
        },
      };

      open();
    });
  }

  /** One transport interface over the local channel and/or the relay. */
  function combine(local, relay) {
    var handlers = [];
    var closed = false;

    function dispatch(from, payload) {
      if (closed) return;
      for (var i = 0; i < handlers.length; i++) {
        try {
          handlers[i](from, payload);
        } catch (err) {
          if (typeof console !== "undefined") console.error("[PolyTrackSignaling]", err);
        }
      }
    }

    if (local) local.onMessage(dispatch);
    if (relay) relay.onMessage(dispatch);

    return {
      name: relay ? "direct" : "local",
      label: relay ? relay.label : "same-browser tabs only",
      relayed: !!relay,
      send: function (payload) {
        if (closed) return;
        // Publishing on both is deliberate: tabs of one browser take the
        // instant local path, and a remote device takes the relay.
        if (local) local.send(payload);
        if (relay) relay.send(payload);
      },
      onMessage: function (handler) {
        handlers.push(handler);
      },
      close: function () {
        if (closed) return;
        closed = true;
        if (local) {
          try {
            local.close();
          } catch (err) {
            /* already closed */
          }
        }
        if (relay) {
          try {
            relay.close();
          } catch (err) {
            /* already closed */
          }
        }
      },
    };
  }

  /**
   * Signaling for a room with no account or key: the relay when reachable,
   * plus the local tab channel when the browser has one. Rejects only when
   * neither exists, so a blocked relay still leaves same-browser play working.
   */
  function createDirectSignaling(options) {
    var opts = options || {};
    var local = opts.local || null;
    var relayPromise;

    if (opts.relay === false) {
      relayPromise = Promise.resolve(null);
    } else {
      relayPromise = createRelaySignaling(opts).catch(function (err) {
        if (typeof console !== "undefined") {
          console.warn(
            "[PolyTrackSignaling] " +
              (err && err.message ? err.message : String(err)) +
              " - using same-browser tabs only"
          );
        }
        return null;
      });
    }

    return relayPromise.then(function (relay) {
      if (!local && !relay) throw new Error("No multiplayer transport available");
      return combine(local, relay);
    });
  }

  return {
    DEFAULT_RELAY: DEFAULT_RELAY,
    RELAY_WINDOW: RELAY_WINDOW,
    MAX_BODY: MAX_BODY,
    OPEN_TIMEOUT_MS: OPEN_TIMEOUT_MS,
    topicFor: topicFor,
    relayEndpoint: relayEndpoint,
    relaySocketUrl: relaySocketUrl,
    encodeEnvelope: encodeEnvelope,
    decodeEnvelope: decodeEnvelope,
    createRelaySignaling: createRelaySignaling,
    createDirectSignaling: createDirectSignaling,
    combine: combine,
  };
});
