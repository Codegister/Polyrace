#!/usr/bin/env node
/* eslint-disable no-console */
// Tests for multiplayer/net/signaling.js. No network is touched.

const path = require("path");
const assert = require("assert");

const signaling = require(path.join(
  __dirname,
  "..",
  "multiplayer",
  "net",
  "signaling.js"
));

const tests = [];

function addTest(name, fn) {
  tests.push({ name, fn });
}

class FakeSocket {
  constructor(url) {
    this.url = url;
    this.closed = false;
    FakeSocket.last = this;
  }

  open() {
    if (this.onopen) this.onopen({ type: "open" });
  }

  emit(payload) {
    if (!this.onmessage) return;
    this.onmessage({ data: JSON.stringify(payload) });
  }

  drop() {
    this.closed = true;
    if (this.onclose) this.onclose({ type: "close" });
  }

  close() {
    this.drop();
  }
}

function fakeFetch() {
  const calls = [];
  const fn = (url, init) => {
    calls.push({ url, init });
    return Promise.resolve({ ok: true, status: 200 });
  };
  fn.calls = calls;
  return fn;
}

function socketFactory(url) {
  return new FakeSocket(url);
}

addTest("Relay topics and URLs are namespaced and case-folded", () => {
  assert.strictEqual(signaling.topicFor("ABCDE"), "polytrack-mp-abcde");
  assert.strictEqual(signaling.topicFor(" ab-cde "), "polytrack-mp-ab-cde");
  assert.strictEqual(
    signaling.relayEndpoint("https://ntfy.sh/", "ABCDE"),
    "https://ntfy.sh/polytrack-mp-abcde"
  );
  assert.strictEqual(
    signaling.relaySocketUrl("https://ntfy.sh", "ABCDE"),
    "wss://ntfy.sh/polytrack-mp-abcde/ws?since=15s"
  );
  assert.strictEqual(
    signaling.relaySocketUrl("http://relay.test", "abcde"),
    "ws://relay.test/polytrack-mp-abcde/ws?since=15s"
  );
});

addTest("Envelopes round-trip and reject junk", () => {
  const text = signaling.encodeEnvelope(
    "p1",
    { t: "mp", type: "joinInvite", offer: "v=0" },
    123
  );
  assert.deepStrictEqual(signaling.decodeEnvelope(text), {
    from: "p1",
    at: 123,
    payload: { t: "mp", type: "joinInvite", offer: "v=0" },
  });
  assert.strictEqual(signaling.decodeEnvelope("not json"), null);
  assert.strictEqual(signaling.decodeEnvelope(""), null);
  assert.strictEqual(signaling.decodeEnvelope(null), null);
  assert.strictEqual(signaling.decodeEnvelope('{"from":"p1"}'), null);
  assert.strictEqual(signaling.decodeEnvelope('{"payload":{}}'), null);
});

addTest("Relay signals both ways and ignores its own messages", async () => {
  const fetchImpl = fakeFetch();
  const pending = signaling.createRelaySignaling({
    code: "ABCDE",
    clientId: "me",
    baseUrl: "https://relay.test",
    webSocketFactory: socketFactory,
    fetchImpl,
    timeoutMs: 100,
  });
  const socket = FakeSocket.last;
  assert.strictEqual(socket.url, "wss://relay.test/polytrack-mp-abcde/ws?since=15s");
  socket.open();
  const transport = await pending;

  const received = [];
  transport.onMessage((from, payload) => received.push([from, payload]));
  socket.emit({
    event: "message",
    message: signaling.encodeEnvelope("peer", { t: "mp", type: "acceptJoin" }, 1),
  });
  socket.emit({
    event: "message",
    message: signaling.encodeEnvelope("me", { t: "mp", type: "acceptJoin" }, 2),
  });
  socket.emit({ event: "open", topic: "x" });
  socket.emit({ event: "keepalive", topic: "x" });
  assert.deepStrictEqual(received, [["peer", { t: "mp", type: "acceptJoin" }]]);

  transport.send({ t: "mp", type: "joinInvite" });
  assert.strictEqual(fetchImpl.calls.length, 1);
  assert.strictEqual(fetchImpl.calls[0].url, "https://relay.test/polytrack-mp-abcde");
  assert.strictEqual(fetchImpl.calls[0].init.method, "POST");
  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.strictEqual(body.from, "me");
  assert.deepStrictEqual(body.payload, { t: "mp", type: "joinInvite" });

  transport.close();
  assert.strictEqual(socket.closed, true);
});

addTest("The relay's open event resolves even without a socket onopen", async () => {
  const pending = signaling.createRelaySignaling({
    code: "ABCDE",
    clientId: "me",
    webSocketFactory: socketFactory,
    fetchImpl: fakeFetch(),
    timeoutMs: 100,
  });
  FakeSocket.last.emit({ event: "open", topic: "x" });
  const transport = await pending;
  assert.strictEqual(transport.relayed, true);
  transport.close();
});

addTest("An oversized signal is dropped, not turned into an attachment", async () => {
  const fetchImpl = fakeFetch();
  const pending = signaling.createRelaySignaling({
    code: "ABCDE",
    clientId: "me",
    webSocketFactory: socketFactory,
    fetchImpl,
    timeoutMs: 100,
  });
  FakeSocket.last.open();
  const transport = await pending;
  transport.send({ t: "mp", offer: "x".repeat(signaling.MAX_BODY) });
  assert.strictEqual(fetchImpl.calls.length, 0);
  transport.close();
});

addTest("A blocked relay falls back to same-browser tabs", async () => {
  const sent = [];
  const local = {
    send(payload) {
      sent.push(payload);
    },
    onMessage(handler) {
      this.handler = handler;
    },
    close() {},
  };
  // Never opens, so the relay times out and is dropped.
  const transport = await signaling.createDirectSignaling({
    code: "ABCDE",
    clientId: "me",
    local,
    timeoutMs: 20,
    webSocketFactory: socketFactory,
    fetchImpl: fakeFetch(),
  });
  assert.strictEqual(transport.relayed, false);
  assert.strictEqual(transport.label, "same-browser tabs only");

  const got = [];
  transport.onMessage((from, payload) => got.push([from, payload]));
  local.handler("peer", { t: "mp" });
  assert.deepStrictEqual(got, [["peer", { t: "mp" }]]);

  transport.send({ t: "mp", type: "joinInvite" });
  assert.strictEqual(sent.length, 1);
});

addTest("Relay plus local publishes on both and dispatches from both", async () => {
  const sent = [];
  const local = {
    send(payload) {
      sent.push(payload);
    },
    onMessage(handler) {
      this.handler = handler;
    },
    close() {},
  };
  const pending = signaling.createDirectSignaling({
    code: "ABCDE",
    clientId: "me",
    local,
    webSocketFactory: socketFactory,
    fetchImpl: fakeFetch(),
    timeoutMs: 100,
  });
  FakeSocket.last.open();
  const transport = await pending;
  assert.strictEqual(transport.relayed, true);
  assert.strictEqual(transport.label, "online relay");

  const got = [];
  transport.onMessage((from) => got.push(from));
  local.handler("tab-peer", { t: "mp" });
  FakeSocket.last.emit({
    event: "message",
    message: signaling.encodeEnvelope("net-peer", { t: "mp" }, 1),
  });
  assert.deepStrictEqual(got, ["tab-peer", "net-peer"]);

  transport.send({ t: "mp" });
  assert.strictEqual(sent.length, 1);
});

(async () => {
  let failed = 0;
  for (const item of tests) {
    try {
      await item.fn();
      console.log("ok - " + item.name);
    } catch (err) {
      failed += 1;
      console.error("not ok - " + item.name);
      console.error(
        "  " + (err && err.stack ? err.stack.split("\n").slice(0, 4).join("\n  ") : err)
      );
    }
  }
  if (failed) {
    console.error(`\n${failed} of ${tests.length} signaling tests failed`);
    process.exit(1);
  }
  console.log(`\n${tests.length} signaling tests passed`);
})();
