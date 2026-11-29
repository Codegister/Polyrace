/*
 * PolyTrack multiplayer - wire protocol.
 *
 * Reverse-engineered from the official 0.6.3 build
 * (app-polytrack.kodub.com/0.6.3/main.bundle.js). The original runs
 * host-authoritative sessions over two WebRTC data channels:
 *
 *   id 0  "reliable"    ordered,  reliable   -> roster, sessions, kicks, invites
 *   id 1  "unreliable"  unordered, no retry  -> car updates, pings
 *
 * Message ids and layouts below are the ones the official build encodes and
 * parses byte for byte (see `tn` / `Xt` enums in the bundle). The one change is
 * what a CarState carries: 0.6.3 ships a carStyle model with steering and skid
 * data, 0.5.2's simulation worker exposes a slightly different set of fields.
 * The layout is identical; the fields the 0.5.2 renderer needs (wheel
 * transforms) are rebuilt locally by remote-cars.js because the original does
 * not put them on the wire either.
 *
 * Loaded as a plain script (window.PolyTrackProtocol) and via require() in the
 * Node test suite.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PolyTrackProtocol = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Host -> client, from the bundle's `tn` enum.
  var HOST = {
    PlayerUpdate: 0,
    RemovePlayer: 1,
    CarReset: 2,
    CarUpdate: 3,
    Kick: 4,
    TrackId: 5,
    TrackChunk: 6,
    EndSession: 7,
    NewSession: 8,
    Ping: 9,
    PingData: 10,
    Invite: 11,
    ModCustomMessage: 255,
  };

  // Client -> host, from the bundle's `Xt` enum.
  var CLIENT = {
    CarReset: 0,
    CarUpdate: 1,
    Record: 2,
    Pong: 3,
    RenewInvite: 4,
    ModCustomMessage: 255,
  };

  var MODE = { Casual: 0, Competitive: 1 };

  var MAX_STATE_BYTES = 512;
  var MAX_COLLISION_IMPULSES = 4;
  var MAX_NICKNAME_BYTES = 255;
  var MAX_STYLE_BYTES = 255;

  // --------------------------------------------------------------- utilities

  function utf8Encode(text) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(text);
    var out = [];
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
      else out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder === "function") return new TextDecoder().decode(bytes);
    var out = "";
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }

  function readU24(view, offset) {
    return view.getUint8(offset) | (view.getUint8(offset + 1) << 8) | (view.getUint8(offset + 2) << 16);
  }

  function writeU24(view, offset, value) {
    value = value >>> 0;
    view.setUint8(offset, value & 255);
    view.setUint8(offset + 1, (value >>> 8) & 255);
    view.setUint8(offset + 2, (value >>> 16) & 255);
  }

  function isNum(value) {
    return typeof value === "number" && isFinite(value);
  }

  /**
   * Hash of a room player id, so the fixed-width wire format can address
   * players without a string table. FNV-1a, never zero (zero means "no car").
   */
  function playerIdHash(id) {
    var text = String(id);
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    return hash === 0 ? 1 : hash;
  }

  // -------------------------------------------------------------- car state

  /**
   * Encodes the subset of a 0.5.2 carState the official 0.6.3 build puts on
   * the wire. Missing optional fields collapse to their flags being clear.
   */
  function encodeCarState(state) {
    var contacts = state && state.wheelContact ? state.wheelContact : [null, null, null, null];
    var impulses = state && state.collisionImpulses ? state.collisionImpulses : [];
    var count = Math.min(impulses.length, MAX_COLLISION_IMPULSES);
    var hasFinish = state && state.finishFrames !== null && state.finishFrames !== undefined;

    var size = 3 + 4 + 1 + (hasFinish ? 3 : 0) + 2 + 12 + 16 + 1 + count * 4 + 16 * 4 + 4 + 1;
    for (var c = 0; c < 4; c++) if (contacts[c]) size += 24;

    var bytes = new Uint8Array(size);
    var view = new DataView(bytes.buffer);
    var at = 0;

    writeU24(view, at, (state && state.frames) || 0);
    at += 3;
    view.setFloat32(at, (state && state.speedKmh) || 0, true);
    at += 4;

    var flags = 0;
    if (state && state.hasStarted) flags |= 1;
    if (hasFinish) flags |= 2;
    if (state && state.hasCheckpointToRespawnAt) flags |= 4;
    for (var w = 0; w < 4; w++) if (contacts[w]) flags |= 8 << w;
    view.setUint8(at, flags);
    at += 1;

    if (hasFinish) {
      writeU24(view, at, state.finishFrames);
      at += 3;
    }
    view.setUint16(at, (state && state.nextCheckpointIndex) || 0, true);
    at += 2;

    var position = (state && state.position) || {};
    view.setFloat32(at, position.x || 0, true);
    view.setFloat32(at + 4, position.y || 0, true);
    view.setFloat32(at + 8, position.z || 0, true);
    at += 12;

    var quaternion = (state && state.quaternion) || { x: 0, y: 0, z: 0, w: 1 };
    view.setFloat32(at, quaternion.x || 0, true);
    view.setFloat32(at + 4, quaternion.y || 0, true);
    view.setFloat32(at + 8, quaternion.z || 0, true);
    view.setFloat32(at + 12, quaternion.w === undefined ? 1 : quaternion.w, true);
    at += 16;

    view.setUint8(at, count);
    at += 1;
    for (var i = 0; i < count; i++) {
      view.setFloat32(at, impulses[i] || 0, true);
      at += 4;
    }

    for (var k = 0; k < 4; k++) {
      var contact = contacts[k];
      if (!contact) continue;
      var cp = contact.position || {};
      var cn = contact.normal || {};
      view.setFloat32(at, cp.x || 0, true);
      view.setFloat32(at + 4, cp.y || 0, true);
      view.setFloat32(at + 8, cp.z || 0, true);
      at += 12;
      view.setFloat32(at, cn.x || 0, true);
      view.setFloat32(at + 4, cn.y || 0, true);
      view.setFloat32(at + 8, cn.z || 0, true);
      at += 12;
    }

    var arrays = [
      state && state.wheelSuspensionLength,
      state && state.wheelSuspensionVelocity,
      state && state.wheelDeltaRotation,
      state && state.wheelSkidInfo,
    ];
    for (var a = 0; a < arrays.length; a++) {
      var values = arrays[a] || [0, 0, 0, 0];
      for (var j = 0; j < 4; j++) {
        view.setFloat32(at, isNum(values[j]) ? values[j] : 0, true);
        at += 4;
      }
    }

    view.setFloat32(at, state && isNum(state.steering) ? state.steering : 0, true);
    at += 4;

    var controls = (state && state.controls) || {};
    view.setUint8(
      at,
      (controls.up ? 1 : 0) |
        ((controls.right ? 1 : 0) << 1) |
        ((controls.down ? 1 : 0) << 2) |
        ((controls.left ? 1 : 0) << 3) |
        ((controls.reset ? 1 : 0) << 4) |
        ((state && state.brakeLightEnabled ? 1 : 0) << 5)
    );
    at += 1;

    return bytes;
  }

  /** Decodes a CarState at `offset`; returns { bytesRead, state }. */
  function decodeCarState(bytes, offset) {
    var at = offset || 0;
    var start = at;
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var short = "CarState data is too short";

    function need(n) {
      if (at + n > bytes.length) throw new Error(short);
    }

    need(3);
    var frames = readU24(view, at);
    at += 3;

    need(4);
    var speedKmh = view.getFloat32(at, true);
    at += 4;

    need(1);
    var flags = bytes[at];
    at += 1;

    var hasStarted = !!(flags & 1);
    var hasFinish = !!(flags & 2);
    var hasCheckpoint = !!(flags & 4);
    var contactFlags = [!!(flags & 8), !!(flags & 16), !!(flags & 32), !!(flags & 64)];

    var finishFrames = null;
    if (hasFinish) {
      need(3);
      finishFrames = readU24(view, at);
      at += 3;
    }

    need(2);
    var nextCheckpointIndex = view.getUint16(at, true);
    at += 2;

    need(12);
    var position = { x: view.getFloat32(at, true), y: view.getFloat32(at + 4, true), z: view.getFloat32(at + 8, true) };
    at += 12;

    need(16);
    var quaternion = {
      x: view.getFloat32(at, true),
      y: view.getFloat32(at + 4, true),
      z: view.getFloat32(at + 8, true),
      w: view.getFloat32(at + 12, true),
    };
    at += 16;

    need(1);
    var impulseCount = bytes[at];
    at += 1;
    if (impulseCount > MAX_COLLISION_IMPULSES) throw new Error("Number of collision impulses exceeds maximum allowed");
    var collisionImpulses = [];
    for (var i = 0; i < impulseCount; i++) {
      need(4);
      collisionImpulses.push(view.getFloat32(at, true));
      at += 4;
    }

    var wheelContact = [null, null, null, null];
    for (var c = 0; c < 4; c++) {
      if (!contactFlags[c]) continue;
      need(24);
      wheelContact[c] = {
        position: { x: view.getFloat32(at, true), y: view.getFloat32(at + 4, true), z: view.getFloat32(at + 8, true) },
        normal: { x: view.getFloat32(at + 12, true), y: view.getFloat32(at + 16, true), z: view.getFloat32(at + 20, true) },
      };
      at += 24;
    }

    function read4() {
      need(16);
      var out = [0, 0, 0, 0];
      for (var j = 0; j < 4; j++) out[j] = view.getFloat32(at + j * 4, true);
      at += 16;
      return out;
    }

    var wheelSuspensionLength = read4();
    var wheelSuspensionVelocity = read4();
    var wheelDeltaRotation = read4();
    var wheelSkidInfo = read4();

    need(4);
    var steering = view.getFloat32(at, true);
    at += 4;

    need(1);
    var controlFlags = bytes[at];
    at += 1;

    var state = {
      frames: frames,
      speedKmh: speedKmh,
      hasStarted: hasStarted,
      finishFrames: finishFrames,
      nextCheckpointIndex: nextCheckpointIndex,
      hasCheckpointToRespawnAt: hasCheckpoint,
      position: position,
      quaternion: quaternion,
      collisionImpulses: collisionImpulses,
      wheelContact: wheelContact,
      wheelSuspensionLength: wheelSuspensionLength,
      wheelSuspensionVelocity: wheelSuspensionVelocity,
      wheelDeltaRotation: wheelDeltaRotation,
      wheelSkidInfo: wheelSkidInfo,
      steering: steering,
      brakeLightEnabled: !!(controlFlags & 32),
      controls: {
        up: !!(controlFlags & 1),
        right: !!(controlFlags & 2),
        down: !!(controlFlags & 4),
        left: !!(controlFlags & 8),
        reset: !!(controlFlags & 16),
      },
    };

    return { bytesRead: at - start, state: state };
  }

  // ------------------------------------------------------------- host -> client

  function carUpdate(id, resetCounter, state) {
    var payload = encodeCarState(state);
    var bytes = new Uint8Array(9 + payload.length);
    var view = new DataView(bytes.buffer);
    view.setUint8(0, CLIENT.CarUpdate);
    view.setUint32(1, id >>> 0, true);
    view.setUint32(5, resetCounter >>> 0, true);
    bytes.set(payload, 9);
    return bytes;
  }

  function carReset(id, resetCounter) {
    var bytes = new Uint8Array(9);
    var view = new DataView(bytes.buffer);
    view.setUint8(0, CLIENT.CarReset);
    view.setUint32(1, id >>> 0, true);
    view.setUint32(5, resetCounter >>> 0, true);
    return bytes;
  }

  function record(id, frames) {
    var bytes = new Uint8Array(8);
    var view = new DataView(bytes.buffer);
    view.setUint8(0, CLIENT.Record);
    view.setUint32(1, id >>> 0, true);
    writeU24(view, 5, frames);
    return bytes;
  }

  function pong(pingId) {
    return new Uint8Array([CLIENT.Pong, pingId & 255]);
  }

  function renewInvite() {
    return new Uint8Array([CLIENT.RenewInvite]);
  }

  /** Decodes a client -> host message. */
  function parseFromClient(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 1) throw new Error("empty message");
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var type = bytes[0];
    switch (type) {
      case CLIENT.CarReset: {
        if (bytes.length < 9) throw new Error("incomplete CarReset");
        return { type: "carReset", id: view.getUint32(1, true), resetCounter: view.getUint32(5, true) };
      }
      case CLIENT.CarUpdate: {
        if (bytes.length < 9) throw new Error("incomplete CarUpdate");
        var decoded = decodeCarState(bytes, 9);
        return {
          type: "carUpdate",
          id: view.getUint32(1, true),
          resetCounter: view.getUint32(5, true),
          state: decoded.state,
        };
      }
      case CLIENT.Record: {
        if (bytes.length < 8) throw new Error("incomplete Record");
        return { type: "record", id: view.getUint32(1, true), frames: readU24(view, 5) };
      }
      case CLIENT.Pong:
        if (bytes.length < 2) throw new Error("incomplete Pong");
        return { type: "pong", pingId: bytes[1] };
      case CLIENT.RenewInvite:
        return { type: "renewInvite" };
      default:
        return { type: "unknown", id: type };
    }
  }

  // ------------------------------------------------------- client -> host / both

  function playerUpdate(id, nickname, countryCode, carStyle, recordFrames) {
    var name = utf8Encode(String(nickname || "Player").slice(0, 50)).slice(0, MAX_NICKNAME_BYTES);
    var style = utf8Encode(String(carStyle || "")).slice(0, MAX_STYLE_BYTES);
    var country = countryCode ? String(countryCode) : null;
    var size = 5 + 1 + name.length + (country ? country.length : 0) + 1 + style.length + 1 + 1 + (recordFrames ? 3 : 0);
    var bytes = new Uint8Array(size);
    var view = new DataView(bytes.buffer);
    var at = 0;
    view.setUint8(at++, HOST.PlayerUpdate);
    view.setUint32(at, id >>> 0, true);
    at += 4;
    view.setUint8(at++, name.length);
    bytes.set(name, at);
    at += name.length;
    if (country) {
      for (var i = 0; i < country.length; i++) bytes[at++] = country.charCodeAt(i) & 255;
    }
    bytes[at++] = 0;
    bytes.set(style, at);
    at += style.length;
    bytes[at++] = 0;
    if (recordFrames) {
      bytes[at++] = 1;
      writeU24(view, at, recordFrames);
      at += 3;
    } else {
      bytes[at++] = 0;
    }
    return bytes.subarray(0, at);
  }

  function removePlayer(id, kicked) {
    var bytes = new Uint8Array(6);
    var view = new DataView(bytes.buffer);
    view.setUint8(0, HOST.RemovePlayer);
    view.setUint32(1, id >>> 0, true);
    view.setUint8(5, kicked ? 1 : 0);
    return bytes;
  }

  function newSession(sessionId, mode, maxPlayers) {
    var bytes = new Uint8Array(7);
    var view = new DataView(bytes.buffer);
    view.setUint8(0, HOST.NewSession);
    view.setUint32(1, sessionId >>> 0, true);
    view.setUint8(5, mode === "competitive" ? MODE.Competitive : MODE.Casual);
    view.setUint8(6, Math.max(2, Math.min(255, maxPlayers | 0)));
    return bytes;
  }

  function endSession() {
    return new Uint8Array([HOST.EndSession]);
  }

  function kick() {
    return new Uint8Array([HOST.Kick]);
  }

  function ping(pingId) {
    return new Uint8Array([HOST.Ping, pingId & 255]);
  }

  function pingData(entries) {
    var list = entries || [];
    var bytes = new Uint8Array(1 + list.length * 6);
    var view = new DataView(bytes.buffer);
    view.setUint8(0, HOST.PingData);
    for (var i = 0; i < list.length; i++) {
      var at = 1 + i * 6;
      view.setUint32(at, list[i].id >>> 0, true);
      view.setUint16(at + 4, Math.min(65535, list[i].ping | 0), true);
    }
    return bytes;
  }

  /** Decodes a host -> client message. */
  function parseFromHost(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 1) throw new Error("empty message");
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var type = bytes[0];
    switch (type) {
      case HOST.PlayerUpdate: {
        if (bytes.length < 6) throw new Error("incomplete PlayerUpdate");
        var at = 1;
        var id = view.getUint32(at, true);
        at += 4;
        var nameLength = bytes[at];
        at += 1;
        if (bytes.length < at + nameLength) throw new Error("incomplete PlayerUpdate nickname");
        var nickname = utf8Decode(bytes.subarray(at, at + nameLength));
        at += nameLength;
        var countryEnd = at;
        while (countryEnd < bytes.length && bytes[countryEnd] !== 0) countryEnd++;
        var countryCode = countryEnd > at ? utf8Decode(bytes.subarray(at, countryEnd)) : null;
        at = countryEnd + 1;
        var styleEnd = at;
        while (styleEnd < bytes.length && bytes[styleEnd] !== 0) styleEnd++;
        var carStyle = utf8Decode(bytes.subarray(at, styleEnd));
        at = styleEnd + 1;
        var hasRecord = bytes[at] === 1;
        at += 1;
        var recordFrames = hasRecord ? readU24(view, at) : null;
        return { type: "playerUpdate", id: id, nickname: nickname, countryCode: countryCode, carStyle: carStyle, recordFrames: recordFrames };
      }
      case HOST.RemovePlayer: {
        if (bytes.length < 6) throw new Error("incomplete RemovePlayer");
        return { type: "removePlayer", id: view.getUint32(1, true), kicked: bytes[5] === 1 };
      }
      case HOST.CarReset: {
        if (bytes.length < 9) throw new Error("incomplete CarReset");
        return { type: "carReset", id: view.getUint32(1, true), resetCounter: view.getUint32(5, true) };
      }
      case HOST.CarUpdate: {
        if (bytes.length < 9) throw new Error("incomplete CarUpdate");
        var decoded = decodeCarState(bytes, 9);
        return {
          type: "carUpdate",
          id: view.getUint32(1, true),
          resetCounter: view.getUint32(5, true),
          state: decoded.state,
        };
      }
      case HOST.Kick:
        return { type: "kick" };
      case HOST.EndSession:
        return { type: "endSession" };
      case HOST.NewSession: {
        if (bytes.length < 7) throw new Error("incomplete NewSession");
        return {
          type: "newSession",
          sessionId: view.getUint32(1, true),
          mode: bytes[5] === MODE.Competitive ? "competitive" : "casual",
          maxPlayers: bytes[6],
        };
      }
      case HOST.Ping:
        if (bytes.length < 2) throw new Error("incomplete Ping");
        return { type: "ping", pingId: bytes[1] };
      case HOST.PingData: {
        var entries = [];
        for (var offset = 1; offset + 6 <= bytes.length; offset += 6) {
          entries.push({ id: view.getUint32(offset, true), ping: view.getUint16(offset + 4, true) });
        }
        return { type: "pingData", entries: entries };
      }
      default:
        return { type: "unknown", id: type };
    }
  }

  return {
    HOST: HOST,
    CLIENT: CLIENT,
    MODE: MODE,
    MAX_STATE_BYTES: MAX_STATE_BYTES,
    playerIdHash: playerIdHash,
    encodeCarState: encodeCarState,
    decodeCarState: decodeCarState,
    carUpdate: carUpdate,
    carReset: carReset,
    record: record,
    pong: pong,
    renewInvite: renewInvite,
    playerUpdate: playerUpdate,
    removePlayer: removePlayer,
    newSession: newSession,
    endSession: endSession,
    kick: kick,
    ping: ping,
    pingData: pingData,
    parseFromClient: parseFromClient,
    parseFromHost: parseFromHost,
  };
});
