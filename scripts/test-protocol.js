/*
 * Tests for the reverse-engineered PolyTrack multiplayer wire protocol.
 * Pure Node: no DOM, no WebRTC.
 */
const assert = require("assert");
const protocol = require("../multiplayer/net/protocol.js");
const remoteCars = require("../multiplayer/remote-cars.js");

let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("\u2714 " + name);
  } catch (err) {
    console.error("\u2716 " + name);
    throw err;
  }
}

function close(actual, expected, epsilon) {
  const limit = epsilon === undefined ? 1e-5 : epsilon;
  const a = Array.isArray(actual) ? actual : [actual.x, actual.y, actual.z, actual.w].filter((v) => v !== undefined);
  const e = Array.isArray(expected) ? expected : [expected.x, expected.y, expected.z, expected.w].filter((v) => v !== undefined);
  assert.strictEqual(a.length, e.length, "length mismatch");
  for (let i = 0; i < a.length; i++) {
    assert.ok(Math.abs(a[i] - e[i]) < limit, `${a[i]} != ${e[i]} at ${i}`);
  }
}

function sampleState(overrides) {
  return Object.assign(
    {
      frames: 1234,
      speedKmh: 187.5,
      hasStarted: true,
      finishFrames: null,
      nextCheckpointIndex: 7,
      hasCheckpointToRespawnAt: true,
      position: { x: 1.5, y: -2.25, z: 30.125 },
      quaternion: { x: 0.1, y: 0.2, z: 0.3, w: 0.9273618495 },
      collisionImpulses: [0.5, -1.25],
      wheelContact: [
        { position: { x: 1, y: 0, z: 2 }, normal: { x: 0, y: 1, z: 0 } },
        null,
        { position: { x: -1, y: 0, z: -2 }, normal: { x: 0, y: 1, z: 0 } },
        null,
      ],
      wheelSuspensionLength: [0.1, 0.2, 0.3, 0.4],
      wheelSuspensionVelocity: [1, 2, 3, 4],
      wheelDeltaRotation: [0.01, 0.02, 0.03, 0.04],
      wheelSkidInfo: [0.9, 0.8, 0.7, 0.6],
      steering: 0.25,
      brakeLightEnabled: true,
      controls: { up: true, right: false, down: true, left: false, reset: false },
    },
    overrides || {}
  );
}

test("CarState round-trips every field the 0.5.2 renderer needs", () => {
  const state = sampleState();
  const decoded = protocol.decodeCarState(protocol.encodeCarState(state), 0).state;
  close(decoded.position, state.position);
  close(decoded.quaternion, state.quaternion);
  assert.strictEqual(decoded.frames, state.frames);
  assert.strictEqual(decoded.speedKmh, state.speedKmh);
  assert.strictEqual(decoded.hasStarted, true);
  assert.strictEqual(decoded.hasCheckpointToRespawnAt, true);
  assert.strictEqual(decoded.nextCheckpointIndex, 7);
  close(decoded.collisionImpulses, state.collisionImpulses);
  close(decoded.wheelSuspensionLength, state.wheelSuspensionLength);
  close(decoded.wheelDeltaRotation, state.wheelDeltaRotation);
  assert.strictEqual(decoded.brakeLightEnabled, true);
  assert.deepStrictEqual(decoded.controls, state.controls);
  assert.strictEqual(decoded.wheelContact[0].position.z, 2);
  assert.strictEqual(decoded.wheelContact[1], null);
});

test("CarState carries finish frames only when present", () => {
  const finished = protocol.decodeCarState(
    protocol.encodeCarState(sampleState({ finishFrames: 999, hasStarted: true })),
    0
  ).state;
  assert.strictEqual(finished.finishFrames, 999);
  const running = protocol.decodeCarState(protocol.encodeCarState(sampleState()), 0).state;
  assert.strictEqual(running.finishFrames, null);
});

test("CarUpdate round-trips through the client -> host parser", () => {
  const bytes = protocol.carUpdate(0xdeadbeef, 42, sampleState());
  const message = protocol.parseFromClient(bytes);
  assert.strictEqual(message.type, "carUpdate");
  assert.strictEqual(message.id, 0xdeadbeef);
  assert.strictEqual(message.resetCounter, 42);
  assert.strictEqual(message.state.speedKmh, 187.5);
});

test("CarReset and Record use the official message ids", () => {
  const reset = protocol.carReset(7, 3);
  assert.strictEqual(reset[0], protocol.CLIENT.CarReset);
  assert.strictEqual(protocol.parseFromClient(reset).resetCounter, 3);
  const record = protocol.record(7, 5000);
  assert.strictEqual(record[0], protocol.CLIENT.Record);
  assert.strictEqual(protocol.parseFromClient(record).frames, 5000);
});

test("PlayerUpdate decodes nickname, colours and record", () => {
  const bytes = protocol.playerUpdate(5, "Racer", "FI", "aabbccddeeff001122334455", 600);
  const message = protocol.parseFromHost(bytes);
  assert.strictEqual(message.type, "playerUpdate");
  assert.strictEqual(message.id, 5);
  assert.strictEqual(message.nickname, "Racer");
  assert.strictEqual(message.countryCode, "FI");
  assert.strictEqual(message.carStyle, "aabbccddeeff001122334455");
  assert.strictEqual(message.recordFrames, 600);
});

test("NewSession, RemovePlayer and PingData match the official layout", () => {
  const session = protocol.parseFromHost(protocol.newSession(9, "competitive", 12));
  assert.deepStrictEqual(
    { type: session.type, sessionId: session.sessionId, mode: session.mode, maxPlayers: session.maxPlayers },
    { type: "newSession", sessionId: 9, mode: "competitive", maxPlayers: 12 }
  );
  const removed = protocol.parseFromHost(protocol.removePlayer(4, true));
  assert.strictEqual(removed.kicked, true);
  const pings = protocol.parseFromHost(protocol.pingData([{ id: 1, ping: 42 }, { id: 2, ping: 65535 }]));
  assert.deepStrictEqual(pings.entries, [{ id: 1, ping: 42 }, { id: 2, ping: 65535 }]);
});

test("Host message ids stay byte-compatible with 0.6.3", () => {
  assert.strictEqual(protocol.HOST.PlayerUpdate, 0);
  assert.strictEqual(protocol.HOST.CarUpdate, 3);
  assert.strictEqual(protocol.HOST.NewSession, 8);
  assert.strictEqual(protocol.HOST.Invite, 11);
  assert.strictEqual(protocol.CLIENT.CarUpdate, 1);
  assert.strictEqual(protocol.CLIENT.RenewInvite, 4);
});

test("Player ids hash consistently and never to zero", () => {
  assert.strictEqual(protocol.playerIdHash("pabc-123"), protocol.playerIdHash("pabc-123"));
  assert.notStrictEqual(protocol.playerIdHash("pabc-123"), protocol.playerIdHash("pabc-124"));
  for (const id of ["", "a", "player-1", "zzzz"]) {
    assert.notStrictEqual(protocol.playerIdHash(id), 0);
  }
});

test("Remote car state rebuilds the wheel transforms 0.5.2 renders", () => {
  const state = remoteCars.buildState(sampleState({ quaternion: { x: 0, y: 0, z: 0, w: 1 } }));
  assert.strictEqual(state.wheelPosition.length, 4);
  assert.strictEqual(state.wheelQuaternion.length, 4);
  assert.strictEqual(state.wheelRotation.length, 4);
  // Front-right wheel sits at the model offset when the car is unrotated.
  assert.ok(Math.abs(state.wheelPosition[0].x - (1.5 + 0.627909)) < 1e-6);
  assert.ok(Math.abs(state.wheelPosition[0].z - (30.125 + 1.3478)) < 1e-6);
  assert.deepStrictEqual(state.controls, sampleState().controls);
});

test("Car colours parse from the 24-hex profile blob", () => {
  assert.deepStrictEqual(remoteCars.parseColors("112233445566778899aabbcc"), {
    primary: "#112233",
    secondary: { r: 0x44 / 255, g: 0x55 / 255, b: 0x66 / 255 },
    frame: "#778899",
    rims: "#aabbcc",
  });
  assert.strictEqual(remoteCars.parseColors("not-a-colour"), null);
});

test("Truncated messages are rejected instead of read out of bounds", () => {
  const bytes = protocol.carUpdate(1, 0, sampleState());
  assert.throws(() => protocol.parseFromClient(bytes.subarray(0, 20)));
  assert.throws(() => protocol.parseFromClient(new Uint8Array(0)));
});

console.log(`\nAll ${passed} protocol tests passed.`);
