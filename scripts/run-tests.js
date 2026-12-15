#!/usr/bin/env node
/* eslint-disable no-console */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const repoRoot = path.resolve(__dirname, "..");
// The game that ships is the 0.6.3 bundle with scripts/patch-0.6.3-fixes.js
// applied to the copy in dist/. Test the shipped code, not the plain source.
const bundlePath = path.join(repoRoot, "dist", "main.bundle.js");
if (!fs.existsSync(bundlePath)) {
  throw new Error("dist/main.bundle.js is missing: run `npm run build` first");
}
const bundle = fs.readFileSync(bundlePath, "utf8");

const tests = [];
const skipped = [];

function addTest(name, fn) {
  tests.push({ name, fn });
}

// Kept for behaviour the 0.5.2 bundle had and the shipped 0.6.3 mirror does not.
function skipTest(name, reason) {
  skipped.push({ name, reason });
}

function ensure(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function listTrackFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".track"))
    .map((entry) => entry.name);
}

addTest("Required build artifacts exist", () => {
  ["index.html", "main.bundle.js", "error_screen.bundle.js"].forEach((file) => {
    const exists = fs.existsSync(path.join(repoRoot, file));
    ensure(exists, `Expected ${file} to exist`);
  });
});

addTest("Official and community track directories contain tracks", () => {
  const officialDir = path.join(repoRoot, "tracks", "official");
  const communityDir = path.join(repoRoot, "tracks", "community");
  [officialDir, communityDir].forEach((dir) => {
    ensure(fs.existsSync(dir), `Missing directory: ${dir}`);
  });
  const officialTracks = listTrackFiles(officialDir);
  const communityTracks = listTrackFiles(communityDir);
  ensure(
    officialTracks.length > 0,
    "tracks/official must contain at least one .track file"
  );
  ensure(
    communityTracks.length > 0,
    "tracks/community must contain at least one .track file"
  );
});

addTest("Bundle ships every track that is on disk", () => {
  // The 0.6.3 bundle has no runtime directory scan: its track list is built
  // into main.bundle.js, so each file on disk must have a URL there.
  ["official", "community"].forEach((dir) => {
    const missing = listTrackFiles(path.join(repoRoot, "tracks", dir)).filter(
      (name) => !bundle.includes(`tracks/${dir}/${name}`)
    );
    ensure(
      missing.length === 0,
      `tracks/${dir} has files the bundle cannot load: ${missing.join(", ")}`
    );
  });
});

addTest("Leaderboard fetch asks for verified runs and pages through them", () => {
  ensure(
    bundle.includes(
      'getLeaderboard((0,R.gn)(this,Uo,"f").getCurrentUserProfile().tokenHash,(0,R.gn)(this,Po,"f"),a,i,(0,R.gn)(this,Jo,"f"))'
    ),
    "The leaderboard fetch must pass the verified filter"
  );
  ensure(
    bundle.includes('"&onlyVerified="+a.toString()'),
    "Every leaderboard request must carry onlyVerified"
  );
  ensure(
    bundle.includes('const i=20,a=(0,R.gn)(this,Xo,"f")*i;'),
    "The leaderboard must page 20 rows at a time"
  );
});

skipTest(
  "HTML Unblocked Games host allowed",
  "the 0.6.3 bundle has no host allow-list; api-base.js decides the API base"
);

addTest("Game API is served from our own origin", () => {
  ensure(
    !bundle.includes("polytrack-backend.htmlunblockedgames.workers.dev"),
    "The client bundle must not hard-code the third-party backend host"
  );
  ensure(
    bundle.includes('\"/api/\"'),
    "Client bundle should default to the same-origin /api/ path"
  );
});

addTest("Backend base resolves to the proxy or the public relay by host", () => {
  const src = fs.readFileSync(path.join(repoRoot, "api-base.js"), "utf8");
  const sandbox = {
    location: { hostname: "codegister.github.io" },
    console: { error() {} },
  };
  vm.runInNewContext(src, sandbox);

  const resolve = sandbox.__POLYTRACK_RESOLVE_API_BASE__;
  ensure(
    typeof resolve === "function",
    "api-base.js must expose __POLYTRACK_RESOLVE_API_BASE__ for tests"
  );
  const relay = resolve("codegister.github.io");
  ensure(
    /^https:\/\/[^/]+\/api\/$/.test(relay),
    `GitHub Pages must use the public relay, got ${relay}`
  );
  ensure(
    !/preview/i.test(relay),
    `the relay must be a published host, not a preview: ${relay}`
  );
  ensure(resolve("localhost") === "/api/", "Local development must keep the /api/ proxy");
  ensure(
    resolve("site-e4b041c1ac354d00b91adf711e469db5.freebuff.page") === "/api/",
    "Freebuff Sites runs the Worker, so it must use the same-origin proxy"
  );
  ensure(resolve("") === "/api/", "An unknown/empty host must keep the current default");
  ensure(
    sandbox.__POLYTRACK_API_BASE__ === relay,
    "Loading the script must set the relay from location.hostname"
  );
});

addTest("Static-host API fallback is wired into the page and bundle", () => {
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(html.includes('src="./api-base.js"'), "index.html must load api-base.js");
  ensure(
    html.indexOf("./api-base.js") < html.indexOf("./main.bundle.js"),
    "api-base.js must be loaded before main.bundle.js"
  );
  ensure(
    bundle.includes("window.__POLYTRACK_API_BASE__"),
    "main.bundle.js must resolve the API base at runtime"
  );
});

addTest("The Pages workflow reapplies the bundle patches before deploy", () => {
  const yml = fs.readFileSync(
    path.join(repoRoot, ".github", "workflows", "pages.yml"),
    "utf8"
  );
  // A bundle copied without the patch script can ship without a lag fix, as the
  // ghost reset guard once did. `npm run build` runs build-site.js and then
  // patch-0.6.3-fixes.js, which stops on a patch that does not match.
  ensure(
    /^\s*run: npm run build\s*$/m.test(yml),
    "the Pages workflow must run the patch script through `npm run build`"
  );
  ensure(
    !/^\s*run: node scripts\/build-site\.js\s*$/m.test(yml),
    "the Pages workflow must not copy the site without the patch script"
  );
  ensure(
    yml.indexOf("npm run build") < yml.indexOf("upload-pages-artifact"),
    "the patched build must finish before the artifact is uploaded"
  );
});

addTest("Bundle patches are idempotent on the shipped bundle", () => {
  // The repo bundle is kept patched, and CI copies it and patches it again.
  // An insert-before patch whose new text still contains the old match must
  // not insert a second copy of itself.
  const { patchMain } = require(path.join(
    repoRoot,
    "scripts",
    "patch-0.6.3-fixes.js"
  ));
  const source = fs.readFileSync(
    path.join(repoRoot, "main.bundle.js"),
    "utf8"
  );
  const once = patchMain(source);
  ensure(once === source, "patching the shipped bundle must not change it");
  ensure(patchMain(once) === once, "a second patch pass must be a no-op");
  ensure(
    source.split("setSelectionLimit(e)").length - 1 === 1,
    "the bundle must not carry a duplicate selection-limit method"
  );
});

addTest("Proxies forward the sanitised leaderboard query with its question mark", () => {
  const worker = fs.readFileSync(path.join(repoRoot, "worker", "index.js"), "utf8");
  ensure(
    worker.includes('search = "?" + sanitized.toString();'),
    "The Worker must rebuild the upstream query with a leading ?"
  );
  const serve = fs.readFileSync(path.join(repoRoot, "scripts", "serve.js"), "utf8");
  ensure(
    serve.includes('"?" + policy.sanitizeLeaderboardSearch'),
    "The dev proxy must rebuild the upstream query with a leading ?"
  );
});

addTest("Worker proxies /api to the backend", () => {
  const worker = fs.readFileSync(path.join(repoRoot, "worker", "index.js"), "utf8");
  ensure(
    worker.includes('url.pathname.startsWith("/api/")') &&
      worker.includes("export default"),
    "Worker should route /api/ through the proxy before fetching assets"
  );
});

addTest("Page exposes title, description and readable text", () => {
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(
    /<title>[^<]*PolyTrack[^<]*<\/title>/i.test(html),
    "index.html needs a PolyTrack <title>"
  );
  ensure(
    /<meta\s+name="description"\s+content="[^"]{40,}"/i.test(html),
    "index.html needs a substantive meta description"
  );
  ensure(/<html lang="en">/i.test(html), "index.html should declare a language");
  ensure(
    /<h1>PolyTrack<\/h1>/.test(html),
    "index.html should contain visible page text for classifiers to read"
  );
  ensure(
    /<p class="boot-credit">Made by Aarit A<\/p>/.test(html),
    "the loading screen must credit the author"
  );
});

addTest("The in-game loading bar credits the author", () => {
  const bundle = fs.readFileSync(path.join(repoRoot, "main.bundle.js"), "utf8");
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(
    bundle.includes('o.textContent = "Made by Aarit A"'),
    "main.bundle.js must add the author credit to the loading screen"
  );
  ensure(
    bundle.includes('o.className = "loading-credit"'),
    "the credit must be its own element so it fades with the loading bar"
  );
  ensure(
    /#ui \.loading-ui > p\.loading-credit \{[^}]*color: #ffffff/.test(html),
    "index.html must render the credit as white text under the bar"
  );
});

addTest("The car pattern texture is reused on reset but the pool stays bounded", () => {
  ensure(
    /const (\w+)=document\.createElement\("canvas"\);\1\.width=2048,\1\.height=2048;/.test(
      bundle
    ),
    "createTexture must build a texture for the car that asks for it"
  );
  ensure(
    bundle.includes("window.PolyTrackCarTexturePool") &&
      bundle.includes("maxFree:1"),
    "the pattern texture pool must be capped so the garage previews cannot fill it"
  );
  ensure(
    bundle.includes("tex.dispose=function(){carTexRelease") &&
      bundle.includes("oldest.realDispose.call(oldest.texture)"),
    "unused textures must be freed when the pool drops them"
  );
  ensure(
    !bundle.includes("PolyTrackStripeTextures") &&
      !bundle.includes("stripeTextureCache"),
    "the old unbounded shared cache must not come back"
  );
  ensure(
    bundle.includes('(0,l.gn)(this,Se,"f").dispose()'),
    "a car must dispose its pattern texture so the pool can free it"
  );

  // Run the shipped createTexture with fake canvas, texture and renderer
  // objects. Twelve simulated resets must reuse one texture, and a sequence of
  // different patterns must free the ones no car holds.
  const start = bundle.indexOf("Oe=function(e,t,n,ln){");
  const end = bundle.indexOf(",Ve=function(e){", start);
  ensure(start !== -1 && end !== -1, "the car pattern texture builder is missing");
  const source = bundle.slice(start + 3, end);
  let built = 0;
  let disposed = 0;
  class FakeTexture {
    constructor(canvas) {
      built += 1;
      this.canvas = canvas;
      this.flipY = true;
      this.anisotropy = 0;
      this.needsUpdate = false;
    }
    dispose() {
      disposed += 1;
    }
  }
  const context = {
    clearRect() {},
    drawImage() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    measureText() {
      return { width: 10 };
    },
    fillText() {},
  };
  const patterns = [];
  for (let i = 0; i < 16; i++) patterns.push({});
  const sandbox = {
    window: {},
    console,
    document: {
      createElement(tag) {
        ensure(tag === "canvas", `unexpected element: ${tag}`);
        return {
          width: 0,
          height: 0,
          getContext() {
            return context;
          },
        };
      },
    },
    B: { patterns },
    c: { gPd: FakeTexture },
  };
  vm.runInNewContext("var Oe=" + source + ";globalThis.__Oe=Oe;", sandbox);
  const Oe = sandbox.__Oe;
  const renderer = { getMaxAnisotropy() { return 1; } };
  const style = { pattern: 0, liveryType: 2, liveryNumber: 0, liveryPlacement: 0 };
  const first = Oe(renderer, 0, style, "AAA");
  ensure(built === 1, "the first car must build one texture");
  first.dispose();
  for (let i = 0; i < 12; i++) {
    const reused = Oe(renderer, 0, style, "AAA");
    ensure(reused === first, "a reset with the same car style must reuse the texture");
    ensure(built === 1, "a reset must not build another 2048 texture");
    reused.dispose();
  }
  for (let i = 0; i < 16; i++) {
    const texture = Oe(
      renderer,
      i,
      { pattern: i, liveryType: 0, liveryNumber: 0, liveryPlacement: 0 },
      ""
    );
    texture.dispose();
  }
  ensure(
    disposed >= 15,
    "the pool must free textures that no car holds instead of keeping all 16 garage previews"
  );
  ensure(
    disposed < built,
    "the pool must keep one unused texture so a reset can reuse it"
  );
});

addTest("The compressed track is cached until the track changes", () => {
  ensure(
    bundle.includes("if(null!=this.__polyTrackSaveString)return this.__polyTrackSaveString"),
    "toSaveString must return the cached compressed track"
  );
  ensure(
    bundle.includes("return this.__polyTrackSaveString=g.l(a.result)"),
    "the finished compressed track must be cached"
  );
  ensure(
    bundle.split("this.__polyTrackSaveString=null").length - 1 === 3,
    "adding a part, changing the environment or changing the sun must drop the cached track"
  );

  // Run the shipped toSaveString with a fake track. Two calls must compress
  // once; after an edit clears the cache, the next call must compress again.
  const start = bundle.indexOf("toSaveString(){");
  const end = bundle.indexOf("}toExportString(e){", start);
  ensure(start !== -1 && end !== -1, "the track serializer is missing");
  const source = bundle.slice(start, end + 1);
  let runs = 0;
  const sandbox = {
    d: {
      gn(self, set, kind, fn) {
        return fn;
      },
    },
    i: new WeakSet(),
    h() {
      runs += 1;
      return new Uint8Array([0, 1, 2]);
    },
    u: {
      Ay: {
        Deflate: class Deflate {
          constructor() {}
          push() {}
          get result() {
            return new Uint8Array([1, 2, 3]);
          }
        },
      },
    },
    g: { l: () => "compressed-track" },
  };
  vm.runInNewContext("var track={" + source + "};globalThis.__track=track;", sandbox);
  const track = sandbox.__track;
  const first = track.toSaveString();
  const second = track.toSaveString();
  ensure(first === "compressed-track" && second === first, "the cached string must be returned");
  ensure(runs === 1, "a second car must not compress the same track again");
  track.__polyTrackSaveString = null;
  track.toSaveString();
  ensure(runs === 2, "a changed track must be compressed again");
});

addTest("A start reset reuses ghost cars instead of rebuilding them", () => {
  ensure(
    bundle.includes("e.replay.replay.sample(0)") &&
      bundle.includes("e.car.setCarState(r,!0)"),
    "the reset must rewind an existing ghost car to the first replay frame"
  );
  ensure(
    bundle.includes("As.set(this,120)"),
    "ghosts must not ask the worker to simulate 10,000 frames past the recording"
  );
  ensure(
    bundle.includes("(t.frames>=n||null!=t.finishFrames)&&null!=e.carId&&("),
    "a ghost's worker car must be released when its recording finishes"
  );
});

addTest("A start reset rewinds a ghost only when its replay matches", () => {
  ensure(
    bundle.includes("null!=e.replay&&e.settings.recording==e.replay.recording"),
    "a reset must not rewind a replay from a different recording"
  );
  // A stale replay must still go through the swap and rebuild that follows.
  ensure(
    bundle.includes("e.settings.recording!=e.replay?.recording&&(null!=e.carId&&"),
    "a changed recording must still drop the old replay and car"
  );
  ensure(
    bundle.includes("e.hasEnded=!1,e.loadedFrames=0;continue"),
    "a rewound ghost must reset its loaded frame count"
  );
});

// The shipped replay buffer, extracted from the bundle so the real decimation
// and interpolation code runs rather than a copy of it.
function ghostReplayFixture(diag) {
  const start = bundle.indexOf("const ghostStateBytes=function(e){");
  ensure(start !== -1, "the ghost replay size estimate must be in the bundle");
  ensure(
    bundle.indexOf(
      "const qt=class{constructor(){Kt.set(this,[]),this.loadedFrame=0,this.keyframeStep=16"
    ) > start,
    "the ghost replay buffer must follow its size estimate"
  );
  const end = bundle.indexOf(';if(location.search.includes("replaytest"))', start);
  ensure(end !== -1, "the end of the ghost replay buffer is missing");
  const sandbox = {};
  if (diag) sandbox.window = { PolyTrackReplayDiag: diag };
  vm.runInNewContext(
    [
      "var Kt = new WeakMap();",
      "var R = { gn: function (e, t) { return t.get(e); } };",
      "var xt = { A: function (e) { this.numberOfFrames = e; } };",
      bundle.slice(start, end),
      "globalThis.__Replay = qt;",
      "globalThis.__frames = Kt;",
    ].join("\n"),
    sandbox
  );
  return sandbox;
}

const GHOST_CONTACT = [null, null, null, null];
const GHOST_SUSPENSION = [0.12, 0.12, 0.12, 0.12];
const GHOST_ZERO4 = [0, 0, 0, 0];
const GHOST_ONE4 = [1, 1, 1, 1];
const GHOST_WHEELS = [
  { x: 0.7, y: 0, z: 1.3 },
  { x: -0.7, y: 0, z: 1.3 },
  { x: 0.7, y: 0, z: -1.4 },
  { x: -0.7, y: 0, z: -1.4 },
];
const GHOST_WHEEL_QUATS = [
  { x: 0, y: 0, z: 0, w: 1 },
  { x: 0, y: 0, z: 0, w: 1 },
  { x: 0, y: 0, z: 0, w: 1 },
  { x: 0, y: 0, z: 0, w: 1 },
];
const GHOST_CONTROLS = {
  up: true,
  right: false,
  down: false,
  left: false,
  reset: false,
};

function ghostReplayState(frames, x) {
  return {
    id: 7,
    frames,
    speedKmh: 120,
    hasStarted: true,
    finishFrames: null,
    nextCheckpointIndex: 0,
    hasCheckpointToRespawnAt: false,
    position: { x, y: 0, z: -x },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    collisionImpulses: [],
    wheelContact: GHOST_CONTACT,
    wheelSuspensionLength: GHOST_SUSPENSION,
    wheelSuspensionVelocity: GHOST_ZERO4,
    wheelRotation: GHOST_ZERO4,
    wheelDeltaRotation: GHOST_ZERO4,
    wheelSkidInfo: GHOST_ONE4,
    wheelPosition: GHOST_WHEELS,
    wheelQuaternion: GHOST_WHEEL_QUATS,
    brakeLightEnabled: false,
    controls: GHOST_CONTROLS,
  };
}

addTest("A long ghost replay keeps display-rate keyframes and interpolates them", () => {
  const sandbox = ghostReplayFixture();
  const Replay = sandbox.__Replay;
  const FRAMES = 180000; // three minutes of 1 kHz simulation
  const replay = new Replay();
  replay.push(ghostReplayState(0, 0));
  for (let f = 1; f <= FRAMES; f += 1) {
    replay.push(ghostReplayState(f, f * 0.02));
  }

  const stored = sandbox.__frames.get(replay).length;
  ensure(
    stored <= FRAMES / 15,
    `a ghost must keep at most one state per 16 ms: ${stored} for ${FRAMES} frames`
  );
  // A serialized CarState was ~1,076 bytes on a real run: this is the difference
  // between tens of megabytes a minute and a few.
  ensure(
    stored * 1076 < 15 * 1024 * 1024,
    `a three minute ghost must stay well under 15 MB: ${((stored * 1076) / 1048576).toFixed(1)} MB`
  );
  ensure(
    replay.getLastFrame().numberOfFrames === FRAMES,
    "the loaded frame must still report the true end of the stream"
  );
  ensure(
    replay.getFrame(0) !== null && replay.getFrame(0).frames === 0,
    "a rewind must still find frame 0"
  );
  ensure(replay.getFrame(FRAMES) !== null, "the final keyframe must be addressable");

  // Playback at 60 fps: one interpolated state per rendered frame, between the
  // two keyframes that bracket the player's frame.
  const seen = new Set();
  let previous = -Infinity;
  let rendered = 0;
  for (let frame = 1; frame <= FRAMES; frame += 1000 / 60) {
    const at = Math.floor(frame);
    const state = replay.sample(at);
    ensure(state !== null, `frame ${at} must be drawable`);
    ensure(state.frames === at, `sample frame ${state.frames} must equal ${at}`);
    ensure(state.smooth === true, "a sampled state must be marked smooth");
    ensure(
      Math.abs(state.position.x - at * 0.02) < 1e-6,
      `the interpolated pose must sit on the recorded path at frame ${at}`
    );
    ensure(state.position.x > previous, "the ghost must keep moving between keyframes");
    previous = state.position.x;
    seen.add(state);
    rendered += 1;
  }
  ensure(rendered > 5000, `the run must cover a long playback: ${rendered} frames`);
  ensure(
    seen.size <= 2,
    `samples must reuse two scratch states instead of allocating per frame: ${seen.size}`
  );
  ensure(
    rendered < FRAMES / 10,
    `one state per rendered frame, not per simulated millisecond: ${rendered}`
  );

  // A 120 Hz display also gets an interpolated pose per frame, not duplicates.
  let highRate = 0;
  let highPrevious = -Infinity;
  for (let frame = FRAMES - 1000; frame <= FRAMES; frame += 1000 / 120) {
    const state = replay.sample(Math.floor(frame));
    ensure(state !== null && state.smooth === true, "a 120 Hz sample must be drawable");
    ensure(state.position.x > highPrevious, "a 120 Hz sample must still advance");
    highPrevious = state.position.x;
    highRate += 1;
  }
  ensure(highRate > 100, `the 120 Hz pass must cover a real playback: ${highRate}`);

  // Keyframes are sampled like any other frame, so the car never alternates
  // between a smooth sample and a stored object.
  const key = replay.sample(FRAMES - 16);
  ensure(key !== null && key.smooth === true, "a keyframe sample must be smooth");
  ensure(key.frames === FRAMES - 16, "a keyframe sample must keep its frame");

  // The end of the stream still ends the replay.
  ensure(replay.sample(FRAMES) !== null, "the final frame must be drawable");
  ensure(replay.sample(FRAMES + 1) === null, "a frame past the stream must end the replay");

  let backwards = false;
  try {
    replay.push(ghostReplayState(FRAMES - 5, 0));
  } catch (err) {
    backwards = true;
  }
  ensure(backwards, "a backwards state must still be refused");

  // A reset in the recording teleports the car; it must not slide across the map.
  const jump = new Replay();
  jump.push(ghostReplayState(0, 0));
  for (let f = 1; f <= 64; f += 1) {
    jump.push(ghostReplayState(f, f * 0.02 + (f >= 40 ? 60 : 0)));
  }
  const across = jump.sample(44);
  ensure(across !== null, "a teleport must still be drawable");
  ensure(across.smooth === false, "a teleport must not be interpolated across");
  ensure(
    across.position.x > 59,
    `a teleport must snap to the recorded pose: ${across.position.x}`
  );
});

addTest("Ghost replays are sampled once per rendered frame in play and watch", () => {
  ensure(
    bundle.includes("this.keyframeStep=16"),
    "the replay buffer must keep one keyframe per display refresh"
  );
  ensure(
    bundle.includes("e.replay?.replay.sample(t)"),
    "play must apply one interpolated sample per frame"
  );
  ensure(
    bundle.includes("t.replay.sample(e)"),
    "watch must apply one interpolated sample per frame"
  );
  ensure(
    !bundle.includes("e.replay?.replay.getFrame(n)"),
    "play must not replay every simulated millisecond"
  );
  ensure(
    !bundle.includes("t.replay.getFrame(e)"),
    "watch must not replay every simulated millisecond"
  );
  const worker = fs.readFileSync(
    path.join(repoRoot, "dist", "simulation_worker.bundle.js"),
    "utf8"
  );
  ensure(
    worker.includes(
      "(15&t.frames)===0||t.frames+1>=t.targetSimulationFrames?i.push(n(t,e)):n(t,e,!0)"
    ),
    "the ghost worker must build a state on one step in sixteen"
  );
  ensure(
    worker.includes("x?null:new Uint8Array"),
    "the worker must skip the state clone on steps between keyframes"
  );
});

addTest("A ghost keeps the state it finishes on, even between keyframes", () => {
  const sandbox = ghostReplayFixture();
  const Replay = sandbox.__Replay;
  const replay = new Replay();
  replay.push(ghostReplayState(0, 0));
  for (let f = 1; f <= 96; f += 1) replay.push(ghostReplayState(f, f * 0.02));
  ensure(
    replay.stats().keyframes === 7,
    `one keyframe per 16 ms: ${replay.stats().keyframes}`
  );

  // A real run finishes on an arbitrary frame, not on a keyframe boundary. The
  // finish state carries the exact last pose and finishFrames; dropping it would
  // freeze the ghost short of the line and swallow its finish transition.
  const finish = ghostReplayState(100, 2);
  finish.finishFrames = 100;
  replay.push(finish);
  const stats = replay.stats();
  ensure(stats.frames === 100, `loaded frame: ${stats.frames}`);
  ensure(
    stats.keyframes === 8,
    `the state a ghost finishes on must be kept: ${stats.keyframes}`
  );
  const at = replay.sample(100);
  ensure(at !== null && at.finishFrames === 100, "a sampled finish must keep finishFrames");
  ensure(Math.abs(at.position.x - 2) < 1e-9, `the finish pose: ${at.position.x}`);

  // And it must not be kept twice when the finish does land on a keyframe.
  const aligned = new Replay();
  aligned.push(ghostReplayState(0, 0));
  for (let f = 1; f <= 32; f += 1) aligned.push(ghostReplayState(f, f * 0.02));
  const last = ghostReplayState(48, 0.96);
  last.finishFrames = 48;
  aligned.push(last);
  ensure(
    aligned.stats().keyframes === 4,
    `an aligned finish must be stored once: ${aligned.stats().keyframes}`
  );
});

addTest("The replay buffer reports keyframes, bytes and applied samples", () => {
  const registered = [];
  const sandbox = ghostReplayFixture({
    register: (replay) => {
      registered.push(replay);
      return true;
    }
  });
  const Replay = sandbox.__Replay;
  const replay = new Replay();
  ensure(
    registered.length === 1 && registered[0] === replay,
    "the buffer must register itself with PolyTrackReplayDiag"
  );
  replay.push(ghostReplayState(0, 0));
  for (let f = 1; f <= 32; f += 1) replay.push(ghostReplayState(f, f * 0.02));
  const stats = replay.stats();
  ensure(stats.frames === 32, `loaded frames: ${stats.frames}`);
  ensure(stats.keyframes === 3, `keyframes: ${stats.keyframes}`);
  ensure(stats.retained > 0, "the retained-byte estimate must be counted");
  ensure(
    stats.retained / stats.keyframes > 400,
    `the estimate must include the nested wheel and contact objects: ${stats.retained}`
  );

  replay.sample(8);
  replay.sample(33);
  const after = replay.stats();
  ensure(
    after.calls === 2 && after.applied === 1 && after.misses === 1,
    `sample accounting: ${JSON.stringify(after)}`
  );

  replay.push(ghostReplayState(48, 60));
  replay.sample(40);
  ensure(replay.stats().snaps === 1, "a teleport sample must count as a snap");

  // Without the diagnostic the buffer must not pay for the size model.
  const plain = new (ghostReplayFixture().__Replay)();
  plain.push(ghostReplayState(0, 0));
  ensure(plain.stats().retained === 0, "no size estimate without ?replaydiag=1");
});

addTest("The ghost replay diagnostic is shipped, opt-in and reports the savings", () => {
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(
    html.includes('src="./replay-diag.js"'),
    "index.html must load replay-diag.js"
  );
  ensure(
    html.indexOf("./replay-diag.js") < html.indexOf("./main.bundle.js"),
    "replay-diag.js must load before the game creates its replay buffers"
  );
  const buildScript = fs.readFileSync(
    path.join(repoRoot, "scripts", "build-site.js"),
    "utf8"
  );
  ensure(
    buildScript.includes('"replay-diag.js"'),
    "build-site.js must publish replay-diag.js"
  );
  ensure(
    bundle.includes("window.PolyTrackReplayDiag.register(this)"),
    "the replay buffer must register with the diagnostic"
  );

  const src = fs.readFileSync(path.join(repoRoot, "replay-diag.js"), "utf8");
  ensure(src.includes("replaydiag"), "the diagnostic must be behind ?replaydiag=1");
  ensure(
    src.includes("if (!enabled) return;"),
    "the diagnostic must be inert without its URL flag"
  );

  const sandbox = { location: { search: "?replaydiag=1" } };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox);
  const api = sandbox.PolyTrackReplayDiag;
  ensure(api, "the diagnostic must expose PolyTrackReplayDiag when enabled");

  const state = {
    frames: 960,
    keyframes: 61,
    retained: 73200,
    calls: 62,
    applied: 60,
    snaps: 1,
    misses: 2
  };
  const replay = { stats: () => state };
  ensure(api.register(replay) === true, "a replay must register");
  ensure(api.register(replay) === true, "registering twice must be idempotent");
  const live = api.stats();
  ensure(live.memory.ghosts === 1, `live ghosts: ${live.memory.ghosts}`);
  ensure(live.memory.keyframes === 61, `keyframes: ${live.memory.keyframes}`);
  ensure(
    live.memory.retainedBytes === 73200,
    `retained: ${live.memory.retainedBytes}`
  );

  const prev = {
    frames: 0,
    keyframes: 0,
    retained: 0,
    calls: 0,
    applied: 0,
    snaps: 0,
    misses: 0
  };
  const r = api._rates([{ prev, next: state }], 60, 1);
  ensure(r.simMs === 960, `simMs: ${r.simMs}`);
  ensure(r.applied === 60, `applied: ${r.applied}`);
  ensure(r.perFrame === 1, `states/frame: ${r.perFrame}`);
  ensure(r.oldPerFrame === 16, `old states/frame: ${r.oldPerFrame}`);
  ensure(r.savedTimes === 16, `fewer: ${r.savedTimes}`);

  const mem = api._memory([state]);
  ensure(mem.bytesPerState === 1200, `bytes per state: ${mem.bytesPerState}`);
  ensure(mem.oldBytes === 960 * 1200, `old bytes: ${mem.oldBytes}`);
  ensure(mem.savedPct > 90, `saved pct: ${mem.savedPct}`);

  const json = JSON.parse(api.exportJSON());
  ensure(json.harness === "polytrack-replay-diag/1", "the export must be tagged");
  ensure(json.live.length === 1, "the export must carry the live replay");
  ensure(json.memory.retainedBytes === 73200, "the export must carry the memory estimate");
  ensure(json.totals.simMs === 0, "no window ran without requestAnimationFrame");

  const off = { location: { search: "" } };
  off.window = off;
  vm.runInNewContext(src, off);
  ensure(off.PolyTrackReplayDiag === undefined, "no API without ?replaydiag=1");
});

addTest("Repo docs inside shipped directories are not published", () => {
  const buildScript = fs.readFileSync(path.join(repoRoot, "scripts", "build-site.js"), "utf8");
  ensure(
    /\.\(md\|markdown\)/i.test(buildScript),
    "build-site.js must filter Markdown out of copied directories"
  );

  // When a build is present, assert the real output carries no docs. This is
  // what caught `tracks/README.md` being served on the live origin.
  const distDir = path.join(repoRoot, "dist");
  if (fs.existsSync(distDir)) {
    const stray = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(md|markdown)$/i.test(entry.name)) stray.push(path.relative(distDir, full));
      }
    };
    walk(distDir);
    ensure(stray.length === 0, `dist/ publishes docs: ${stray.join(", ")}`);
  }
});

addTest("Leaderboard renders verified, pending and invalid rows distinctly", () => {
  [
    '.button.only-verified',
    'verified-state pending',
    'verified-state verified',
    'verified-state invalid',
    'images/state_verified.svg',
    'T.className="verified-state pending"',
  ].forEach((needle) => {
    ensure(bundle.includes(needle), `Missing leaderboard verification UI: ${needle}`);
  });
});

skipTest(
  "Leaderboard survives a backend that omits verification state",
  "the 0.6.3 mirror rejects an entry without verifiedState, and api-v6-client.js always supplies it"
);

addTest("Adaptive render scale is shipped and wired before the game", () => {
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(html.includes('src="./perf.js"'), "index.html must load perf.js");
  ensure(
    html.indexOf("./perf.js") < html.indexOf("./main.bundle.js"),
    "perf.js must load before the game reads the pixel ratio"
  );
  const buildScript = fs.readFileSync(
    path.join(repoRoot, "scripts", "build-site.js"),
    "utf8"
  );
  ensure(buildScript.includes('"perf.js"'), "build-site.js must publish perf.js");
});

addTest("Adaptive render scale ladder and thresholds are sane", () => {
  const src = fs.readFileSync(path.join(repoRoot, "perf.js"), "utf8");
  const sandbox = {};
  vm.runInNewContext(src, sandbox);
  const helpers = sandbox.__POLYTRACK_PERF__;
  ensure(helpers, "perf.js must expose __POLYTRACK_PERF__ for tests");

  // A 3x phone still caps at 2x; the ladder only ever descends, ends at the
  // floor, and a low-density screen is left alone at the top.
  const ladder = helpers.buildLadder(3);
  ensure(ladder[0] === helpers.MAX_RATIO, `ladder top: ${ladder[0]}`);
  ensure(
    ladder[ladder.length - 1] >= helpers.MIN_RATIO - 0.001,
    `ladder floor: ${ladder[ladder.length - 1]}`
  );
  for (let i = 1; i < ladder.length; i++) {
    ensure(ladder[i] < ladder[i - 1], "the ladder must descend");
  }
  ensure(helpers.buildLadder(1)[0] === 1, "native ratio is kept when it is already low");

  ensure(helpers.classify(40) === "slow", "40 ms frames are slow");
  ensure(helpers.classify(16.7) === "fast", "60 Hz frames are fast");
  ensure(
    helpers.classify(20) === "slow",
    "a 50 fps average (10 dropped frames a second) must count as slow"
  );
  ensure(helpers.classify(18.5) === "ok", "in-between frames change nothing");

  // The floor is relative to the device: real-device A/B runs showed the old
  // absolute 0.7 rung was 35% of native on a 2x screen, soft yet no faster.
  const twoX = helpers.buildLadder(2);
  const twoXFloor = helpers.floorIndexFor(twoX, 2);
  ensure(twoX[twoXFloor] >= 1.2, `2x floor: ${twoX[twoXFloor]} of ${twoX[0]}`);
  ensure(twoXFloor > 0, "a 2x screen must still be allowed to soften");
  ensure(
    helpers.STEP_COOLDOWN_MS >= 4000,
    `step cooldown: ${helpers.STEP_COOLDOWN_MS} ms must throttle the ladder`
  );

  // It must react to the first bad window but take many clean windows (and a
  // pause after stepping down) before it climbs back.
  ensure(helpers.SLOW_WINDOWS === 1, `slow windows: ${helpers.SLOW_WINDOWS}`);
  ensure(helpers.FAST_WINDOWS >= 6, `fast windows: ${helpers.FAST_WINDOWS}`);
  ensure(
    helpers.FAST_WINDOWS > helpers.SLOW_WINDOWS * 4,
    "recovery must be slower than reaction"
  );
  ensure(helpers.WARMUP_MS <= 3000, `warm-up: ${helpers.WARMUP_MS}`);
  ensure(
    helpers.RECOVER_HOLD_MS >= helpers.WINDOW_MS,
    "the recovery hold must cover at least one window"
  );
  ensure(
    helpers.VERY_SLOW_FRAME_MS > helpers.SLOW_FRAME_MS,
    "the very-slow threshold must sit above the slow one"
  );
  ensure(helpers.classify(22) === "slow", "22 ms frames are starting to stutter");
  ensure(helpers.classify(60) === "slow", "collapsed frames are slow");

  // An "ok" window costs one window of credit instead of clearing the run: a
  // single borderline second must not keep the ratio at its floor all race, as
  // the real-device run with 40 clean seconds and one climb showed.
  ensure(helpers.FAST_DECAY >= 1, `fast decay: ${helpers.FAST_DECAY}`);
  ensure(
    typeof helpers.nextFastCredit === "function",
    "perf.js must expose the fast-window credit rule"
  );
  ensure(
    helpers.nextFastCredit(4, "fast") === 5 &&
      helpers.nextFastCredit(4, "ok") === 3,
    "an ok window must cost credit, not the whole run"
  );
  ensure(
    helpers.nextFastCredit(9, "slow") === 0,
    "a slow window must clear the credit"
  );
  ensure(helpers.nextFastCredit(0, "ok") === 0, "credit must never go negative");
  let credit = 0;
  let windows = 0;
  while (credit < helpers.FAST_WINDOWS && windows < 200) {
    credit = helpers.nextFastCredit(credit, windows % 5 === 4 ? "ok" : "fast");
    windows += 1;
  }
  ensure(
    credit >= helpers.FAST_WINDOWS && windows < 40,
    `recovery must still happen with every fifth window only ok (took ${windows})`
  );
});

addTest("Adaptive render scale no longer shows an on-screen indicator", () => {
  const src = fs.readFileSync(path.join(repoRoot, "perf.js"), "utf8");
  ensure(!src.includes('var INDICATOR_ID'), "the indicator id must be gone");
  ensure(!src.includes('"Resolution " + percent'), "the indicator text must be gone");
  ensure(!src.includes("updateIndicator()"), "indicator updates must be gone");
  const sandbox = {};
  vm.runInNewContext(src, sandbox);
  ensure(
    !sandbox.__POLYTRACK_PERF__ ||
      sandbox.__POLYTRACK_PERF__.INDICATOR_ID === undefined,
    "the indicator id must not be exported"
  );
});

let policyModule = null;
function loadPolicy() {
  if (!policyModule) {
    policyModule = import(
      require("url").pathToFileURL(path.join(repoRoot, "worker", "leaderboard-policy.mjs")).href
    );
  }
  return policyModule;
}

// Encodes a recording the way the game does: five runs of delta-encoded toggle
// frames, zlib-compressed and base64url encoded.
function encodeRecording(sections) {
  const zlib = require("zlib");
  const order = ["up", "right", "down", "left", "reset"];
  const parts = order.map((key) => {
    const frames = (sections && sections[key]) || [];
    const buffer = Buffer.alloc(3 + frames.length * 3);
    buffer.writeUIntLE(frames.length, 0, 3);
    let previous = 0;
    frames.forEach((frame, index) => {
      buffer.writeUIntLE(index === 0 ? frame : frame - previous, 3 + index * 3, 3);
      previous = frame;
    });
    return buffer;
  });
  return zlib
    .deflateSync(Buffer.concat(parts), { level: 9 })
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

function uploadParams(overrides) {
  const params = new URLSearchParams({
    version: "0.5.2",
    userToken: "a".repeat(64),
    name: "Tester",
    carColors: "00112233445566778899aabb",
    trackId: "b".repeat(64),
    frames: "12345",
    recording: encodeRecording({ up: [100], right: [200, 400] }),
  });
  for (const [key, value] of Object.entries(overrides || {})) params.set(key, value);
  return params;
}

addTest("Leaderboard policy defaults to the full list and keeps an explicit filter", async () => {
  const policy = await loadPolicy();
  const bare = policy.sanitizeLeaderboardSearch("version=0.5.2&trackId=abc");
  ensure(
    bare.get("onlyVerified") === "false",
    "Reads must default to the full list: this backend reports no verified rows"
  );
  ensure(
    policy.sanitizeLeaderboardSearch("trackId=abc&onlyVerified=true").get("onlyVerified") === "true",
    "The in-game toggle must be able to request verified runs only"
  );
  ensure(
    policy.sanitizeLeaderboardSearch("trackId=abc&onlyVerified=false").get("onlyVerified") === "false",
    "The in-game toggle must be able to request unverified rows"
  );
  ensure(
    bare.get("amount") === String(policy.DEFAULT_PAGE_SIZE),
    "A missing amount must use the default page size"
  );
  ensure(
    policy.sanitizeLeaderboardSearch("amount=5000").get("amount") === String(policy.MAX_PAGE_SIZE),
    "The page size must be capped"
  );
  ensure(policy.sanitizeLeaderboardSearch("skip=-4").get("skip") === "0", "Skip must be clamped");
});

addTest("Leaderboard policy refuses uploads whose recording contradicts the time", async () => {
  const policy = await loadPolicy();
  const good = await policy.validateLeaderboardUpload(uploadParams());
  ensure(good.ok === true, `A valid upload was rejected: ${good.reason || ""}`);

  const impossible = await policy.validateLeaderboardUpload(
    uploadParams({ recording: encodeRecording({ up: [12346] }) })
  );
  ensure(impossible.ok === false, "An input after the claimed finish frame must be rejected");

  const onFinishFrame = await policy.validateLeaderboardUpload(
    uploadParams({ recording: encodeRecording({ up: [12345] }) })
  );
  ensure(
    onFinishFrame.ok === true,
    "A control pressed on the finish frame must not be rejected"
  );

  // Restarting mid-run records reset toggles on the same timeline; the earlier
  // attempt must stay behind the finish time and be accepted.
  const withRestarts = await policy.validateLeaderboardUpload(
    uploadParams({ recording: encodeRecording({ up: [100], reset: [500, 900], right: [600] }) })
  );
  ensure(
    withRestarts.ok === true,
    `A run with mid-race restarts was rejected: ${withRestarts.reason || ""}`
  );

  const undecodable = await policy.validateLeaderboardUpload(
    uploadParams({ recording: "not-a-recording" })
  );
  ensure(undecodable.ok === false, "An undecodable recording must be rejected");

  const badToken = await policy.validateLeaderboardUpload(uploadParams({ userToken: "abc" }));
  ensure(badToken.ok === false, "A malformed token must be rejected");

  const badFrames = await policy.validateLeaderboardUpload(uploadParams({ frames: "0" }));
  ensure(badFrames.ok === false, "A non-positive frame count must be rejected");
});

addTest("Leaderboard policy treats a missing state as unknown, never invalid", async () => {
  const policy = await loadPolicy();
  const classified = policy.classifyEntries([
    { id: 1, frames: 100, verifiedState: 1 },
    { id: 2, frames: 200, verifiedState: 2 },
    { id: 3, frames: 300 },
  ]);
  ensure(classified.verified.length === 1, "A verified row must be counted as verified");
  ensure(classified.invalid.length === 1, "An explicitly rejected row must be invalid");
  ensure(
    classified.unknown.length === 1 && classified.unknown[0] === 3,
    "A row with no state must be unknown, not quarantinable"
  );
  ensure(policy.describeVerifiedState(undefined) === "unknown", "Missing states have no label");
});

addTest("A real finished recording passes the upload validator", async () => {
  const policy = await loadPolicy();
  const fixture = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "scripts", "fixtures", "recording-0.5.2.json"), "utf8")
  );
  const maxInput = await policy.maximumInputFrame(fixture.recording);
  ensure(
    Number.isSafeInteger(maxInput) && maxInput < fixture.frames,
    `The decoder must place the last input before the finish (got ${maxInput} vs ${fixture.frames})`
  );
  ensure(
    maxInput > fixture.frames * 0.5,
    "A finished run's inputs must extend through most of the race"
  );

  const accepted = await policy.validateLeaderboardUpload(
    uploadParams({
      trackId: fixture.trackId,
      carColors: fixture.carColors,
      frames: String(fixture.frames),
      recording: fixture.recording,
    })
  );
  ensure(accepted.ok === true, `A legitimate finished run was rejected: ${accepted.reason || ""}`);

  const onLastInput = await policy.validateLeaderboardUpload(
    uploadParams({
      trackId: fixture.trackId,
      carColors: fixture.carColors,
      frames: String(maxInput),
      recording: fixture.recording,
    })
  );
  ensure(onLastInput.ok === true, "A finish frame equal to the last input is legal");

  const contradicted = await policy.validateLeaderboardUpload(
    uploadParams({
      trackId: fixture.trackId,
      carColors: fixture.carColors,
      frames: String(maxInput - 1),
      recording: fixture.recording,
    })
  );
  ensure(contradicted.ok === false, "A time before the last input must be rejected");
});

addTest("Leaderboard policy drops quarantined rows and keeps totals consistent", async () => {
  const policy = await loadPolicy();
  const payload = {
    total: 10,
    entries: [
      { id: 1, name: "cheater", frames: 1000, verifiedState: 2 },
      { id: 2, name: "clean", frames: 2000, verifiedState: 1 },
    ],
    userEntry: { position: 1, frames: 1000, id: 1 },
  };
  const filtered = policy.filterLeaderboardPayload(payload, new Set([1]));
  ensure(filtered.removed === 1, "The quarantined row must be removed");
  ensure(
    filtered.payload.entries.length === 1 && filtered.payload.entries[0].id === 2,
    "Only clean rows must remain"
  );
  ensure(filtered.payload.total === 9, "The total must shrink with the row");
  ensure(filtered.payload.userEntry === null, "A quarantined user entry must be cleared");

  const classified = policy.classifyEntries(payload.entries);
  ensure(
    classified.invalid.length === 1 && classified.invalid[0] === 1,
    "Invalid rows must be classified"
  );
  ensure(
    classified.verified.length === 1 && classified.verified[0] === 2,
    "Verified rows must be classified"
  );
});

addTest("Leaderboard policy ships with the Worker, dev proxy and audit tool", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "sites.manifest.json"), "utf8"));
  const names = manifest.modules.map((entry) => entry.name);
  ["leaderboard-policy.mjs", "leaderboard-quarantine.mjs"].forEach((name) => {
    ensure(names.includes(name), `The deploy manifest is missing ${name}`);
  });
  const worker = fs.readFileSync(path.join(repoRoot, "worker", "index.js"), "utf8");
  ensure(
    worker.includes("sanitizeLeaderboardSearch") && worker.includes("validateLeaderboardUpload"),
    "The Worker must apply the leaderboard policy"
  );
  const serve = fs.readFileSync(path.join(repoRoot, "scripts", "serve.js"), "utf8");
  ensure(serve.includes("leaderboard-policy.mjs"), "The dev proxy must apply the same policy");
  ensure(
    fs.existsSync(path.join(repoRoot, "scripts", "audit-leaderboard.js")),
    "The leaderboard audit tool is missing"
  );
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  ensure(
    pkg.scripts["audit:leaderboard"],
    "package.json must expose the audit tool as audit:leaderboard"
  );
});

addTest("Track streaming is shipped and wired before the game", () => {
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(
    /src="\.\/track-stream\.js\?v=\d+"/.test(html),
    "index.html must load track-stream.js with a cache key, so an iPad does not keep an old streamer"
  );
  ensure(
    html.indexOf("./track-stream.js") < html.indexOf("./main.bundle.js"),
    "track-stream.js must load before the bundle that calls into it"
  );
  const buildScript = fs.readFileSync(
    path.join(repoRoot, "scripts", "build-site.js"),
    "utf8"
  );
  ensure(
    buildScript.includes('"track-stream.js"'),
    "build-site.js must publish track-stream.js"
  );
});

addTest("Track streaming hooks are installed in the game bundle", () => {
  ensure(
    bundle.split('window.PolyTrackTrack.register(').length === 2,
    "the bundle must call PolyTrackTrack.register exactly once"
  );
  ensure(
    bundle.split('window.PolyTrackTrack.release(').length === 2,
    "the bundle must call PolyTrackTrack.release exactly once"
  );
  ensure(
    bundle.includes("const streamed=!!(window.PolyTrackTrack&&window.PolyTrackTrack.register"),
    "the register hook must be optional so the unmodified game still runs"
  );
  ensure(
    bundle.includes("window.PolyTrackTrack&&window.PolyTrackTrack.release"),
    "the release hook must be optional so the unmodified game still runs"
  );
  ensure(
    bundle.includes("window.PolyTrackTrack&&window.PolyTrackTrack.removeMesh&&window.PolyTrackTrack.removeMesh("),
    "refreshMeshes must drop only the mesh group it rebuilds"
  );
  ensure(
    bundle.includes("clear(){window.PolyTrackTrack&&window.PolyTrackTrack.release("),
    "a full track clear must release the streamer state"
  );
  ensure(
    !bundle.includes("refreshMeshes(){window.PolyTrackTrack&&window.PolyTrackTrack.release("),
    "refreshMeshes must not release unchanged track groups"
  );
});

addTest("Track streaming covers solo and multiplayer races", () => {
  const mp = fs.readFileSync(
    path.join(repoRoot, "multiplayer", "multiplayer.bundle.js"),
    "utf8"
  );
  // A multiplayer race starts the track through the game's own track screen
  // and handler, so the game builds and renders it exactly like a solo race.
  ensure(
    mp.includes("startRaceOnTrack") && mp.includes(".track-selection"),
    "multiplayer must start the host's track through the game's track screen"
  );
  ensure(
    mp.includes('the game\'s real "start this track"'),
    "multiplayer must run the game's own track start handler"
  );
  // Building its own track meshes or hiding the race HUD would bypass the
  // streaming window, so neither may appear in the multiplayer layer.
  ensure(
    !mp.includes("InstancedMesh"),
    "multiplayer must not build its own track meshes"
  );
  ensure(
    !/["']\.(timer|speedometer|checkpoint-speed)\b/.test(mp),
    "multiplayer must not hide the race HUD that gates streaming"
  );
  // Remote cars ride the game's own ghost-car factory and scene, so they add
  // no second renderer the track window would not cover.
  const remote = fs.readFileSync(
    path.join(repoRoot, "multiplayer", "remote-cars.js"),
    "utf8"
  );
  ensure(
    remote.includes("PolyTrackNetGhostHook") &&
      !/\b(scene|InstancedMesh)\b/.test(remote),
    "remote cars must use the game's ghost factory, not their own scene"
  );
  // 0.6.3 runs the game's own multiplayer inside main.bundle.js, so streaming
  // must load before the game builds any track mesh.
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(
    html.indexOf("./track-stream.js") < html.indexOf("./main.bundle.js"),
    "track-stream.js must load before the game"
  );
});

addTest("Perf A/B harness is shipped, opt-in and loaded before the game", () => {
  const html = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  ensure(html.includes('src="./perf-ab.js"'), "index.html must load perf-ab.js");
  ensure(
    html.indexOf("./perf-ab.js") < html.indexOf("./main.bundle.js"),
    "perf-ab.js must load before the game creates its WebGL context"
  );
  const buildScript = fs.readFileSync(
    path.join(repoRoot, "scripts", "build-site.js"),
    "utf8"
  );
  ensure(
    buildScript.includes('"perf-ab.js"'),
    "build-site.js must publish perf-ab.js"
  );
  const src = fs.readFileSync(path.join(repoRoot, "perf-ab.js"), "utf8");
  ensure(src.includes("perfab"), "the harness must be behind ?perfab=1");
  ensure(
    src.includes("if (!enabled) return;"),
    "the harness must be inert without its URL flag"
  );
  ensure(
    src.includes("packsDelta") && src.includes("longFrames"),
    "buckets must record re-pack counters and the worst frames"
  );
  ensure(
    src.includes("writes") &&
      src.includes("uploaded") &&
      src.includes("entered") &&
      src.includes("left"),
    "the snapshot must record how much track was ever uploaded"
  );
  ensure(
    src.includes("smallTrack") && src.includes("streaming never engaged"),
    "a run where streaming never engaged must be reported invalid"
  );
  ensure(
    src.includes("camX") && src.includes("camZ"),
    "buckets must record the car position so dips can be compared by place"
  );
  ensure(
    src.indexOf("hidden = false;", src.indexOf("function startRun()")) >
      src.indexOf("function startRun()"),
    "startRun must clear a hidden tab flag left over from an earlier run"
  );
  ensure(
    src.includes("summary.startup = windowStats(0, 10)") &&
      src.includes("summary.steady = windowStats(10"),
    "the start-up seconds must be reported apart from the steady window"
  );
});

addTest("Perf A/B metrics are computed correctly and require no DOM", () => {
  const src = fs.readFileSync(path.join(repoRoot, "perf-ab.js"), "utf8");
  const sandbox = {
    location: { search: "?perfab=1&trackstream=off&duration=600&refresh=120" }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox);
  const api = sandbox.PolyTrackPerfAB;
  ensure(api, "the harness must expose PolyTrackPerfAB when enabled");
  ensure(api.label === "off", `label: ${api.label}`);
  ensure(api.config.duration === 600, `duration: ${api.config.duration}`);
  ensure(api.config.refresh === 120, `refresh: ${api.config.refresh}`);
  ensure(api._percentile([10, 20, 30, 40], 50) === 25, "p50 interpolation");
  ensure(api._percentile([5], 95) === 5, "single sample percentile");

  const summary = api._summarize([16, 16, 17, 120], 4000, 60, null);
  ensure(summary.frames === 4, `frames: ${summary.frames}`);
  ensure(summary.fps === 1, `fps: ${summary.fps}`);
  ensure(summary.long.over50 === 1 && summary.long.over100 === 1, "long frames");
  ensure(summary.long.perMinute === 15, `long/min: ${summary.long.perMinute}`);
  ensure(summary.dropped.expected === 240, "expected vsync ticks");
  ensure(summary.dropped.count === 236, `dropped: ${summary.dropped.count}`);
  ensure(summary.frameMs.max === 120, `max: ${summary.frameMs.max}`);
  ensure(summary.frameMs.p95 > 17 && summary.frameMs.p95 < 120, "p95 in range");

  const off = { location: { search: "?trackstream=off" } };
  off.window = off;
  vm.runInNewContext(src, off);
  ensure(off.PolyTrackPerfAB === undefined, "no API without ?perfab=1");

  // perf.js shadows devicePixelRatio, so the recorded ratio must come from the
  // governor's own native value or every run reports the governed one.
  const governed = {
    location: { search: "?perfab=1" },
    devicePixelRatio: 1.23,
    PolyTrackPerf: { nativeRatio: 2 }
  };
  governed.window = governed;
  vm.runInNewContext(src, governed);
  const meta = JSON.parse(governed.PolyTrackPerfAB.exportJSON()).meta;
  ensure(meta.devicePixelRatio === 2, `native devicePixelRatio: ${meta.devicePixelRatio}`);

  // A compact track is left whole however many parts it has, so a run on it
  // measured no windowing and must be marked invalid too.
  const compact = {
    location: { search: "?perfab=1" },
    PolyTrackTrack: {
      config: { minInstances: 3000, minSpan: 250 },
      stats: () => [
        {
          instances: 5000,
          drawn: 5000,
          bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 120, y: 0, z: 120 } }
        }
      ]
    }
  };
  compact.window = compact;
  vm.runInNewContext(src, compact);
  const compactApi = compact.PolyTrackPerfAB;
  ensure(
    compactApi && typeof compactApi._smallTrack === "function",
    "the harness must expose its validity guard"
  );
  ensure(
    /units across/.test(compactApi._smallTrack() || ""),
    `a compact track must invalidate run B: ${compactApi._smallTrack()}`
  );
  compact.PolyTrackTrack.stats = () => [
    {
      instances: 5000,
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 3000, y: 0, z: 3000 } }
    }
  ];
  ensure(compactApi._smallTrack() === null, "a large track must stay valid");
});

function streamFixture() {
  const src = fs.readFileSync(path.join(repoRoot, "track-stream.js"), "utf8");
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.requestAnimationFrame = function () {};
  vm.runInNewContext(src, sandbox);

  class FakeAttribute {
    constructor(count) {
      this.array = new Float32Array(count * 16);
      this.needsUpdate = false;
      this.updateRanges = [];
    }
    addUpdateRange(start, count) {
      this.updateRanges.push({ start, count });
    }
    clearUpdateRanges() {
      this.updateRanges.length = 0;
    }
  }
  class FakeMesh {
    constructor(count) {
      this.isInstancedMesh = true;
      this.geometry = {};
      this.material = {};
      this.count = count;
      this.visible = true;
      this.instanceMatrix = new FakeAttribute(count);
    }
    dispose() {
      this.disposed = true;
    }
  }
  function makeScene() {
    return {
      items: [],
      add(o) {
        this.items.push(o);
      },
      remove(o) {
        const i = this.items.indexOf(o);
        if (i !== -1) this.items.splice(i, 1);
      }
    };
  }
  function partAt(x, y, z) {
    const e = new Float32Array(16);
    e[0] = e[5] = e[10] = e[15] = 1;
    e[12] = x || 0;
    e[13] = y || 0;
    e[14] = z || 0;
    return { matrix: { elements: e } };
  }
  // A line of parts running away from the camera along -z.
  function lineParts(count, spacing, x) {
    const parts = [];
    for (let i = 0; i < count; i += 1) {
      parts.push(partAt(x || 0, 0, -i * spacing));
    }
    return parts;
  }
  // A chase camera with a real 60°/1.5 lens. `yaw` 0 looks down -z; `pitch`
  // is the raw y-component of the direction (negative looks down).
  function cameraLook(x, y, z, yaw, pitch) {
    const dx = Math.sin(yaw);
    const dz = -Math.cos(yaw);
    return {
      fov: 60,
      aspect: 1.5,
      position: {
        x,
        y,
        z,
        clone() {
          return { x, y, z };
        }
      },
      getWorldDirection(v) {
        v.x = dx;
        v.y = pitch || 0;
        v.z = dz;
        return v;
      }
    };
  }
  // A pitched camera whose direction is a unit vector, like the real one: at
  // pitch -0.9993 it looks almost straight down and its horizontal part is
  // only 0.036 - the start-line view on a stunt track.
  function cameraTilt(x, y, z, yaw, pitch) {
    const horizontal = Math.sqrt(Math.max(0, 1 - pitch * pitch));
    const dx = Math.sin(yaw) * horizontal;
    const dz = -Math.cos(yaw) * horizontal;
    return {
      fov: 60,
      aspect: 1.5,
      position: {
        x,
        y,
        z,
        clone() {
          return { x, y, z };
        }
      },
      getWorldDirection(v) {
        v.x = dx;
        v.y = pitch;
        v.z = dz;
        return v;
      }
    };
  }
  function cameraAt(x, y, z) {
    return cameraLook(x, y, z, 0, 0);
  }
  return {
    sandbox,
    api: sandbox.PolyTrackTrack,
    FakeMesh,
    makeScene,
    partAt,
    lineParts,
    cameraAt,
    cameraLook,
    cameraTilt
  };
}

// The z of every instance currently in a mesh's drawn prefix.
function streamDrawnZ(mesh, count) {
  const out = [];
  const arr = mesh.instanceMatrix.array;
  for (let i = 0; i < count; i += 1) out.push(arr[i * 16 + 14]);
  return out;
}

// The y of every instance currently in a mesh's drawn prefix.
function streamDrawnY(mesh, count) {
  const out = [];
  const arr = mesh.instanceMatrix.array;
  for (let i = 0; i < count; i += 1) out.push(arr[i * 16 + 13]);
  return out;
}

// Did the last upload touch this instance slot?
function streamRangesCover(mesh, slot) {
  for (const range of mesh.instanceMatrix.updateRanges || []) {
    const start = range.start / 16;
    const end = start + range.count / 16;
    if (slot >= start && slot < end) return true;
  }
  return false;
}

// How many instance slots the last upload sent.
function streamUploadedSlots(mesh) {
  let total = 0;
  for (const range of mesh.instanceMatrix.updateRanges || []) {
    total += range.count / 16;
  }
  return total;
}

addTest("Track streaming radius can be set from the URL", () => {
  const load = (search) => {
    const src = fs.readFileSync(path.join(repoRoot, "track-stream.js"), "utf8");
    const sandbox = { location: { search } };
    sandbox.window = sandbox;
    sandbox.requestAnimationFrame = function () {};
    vm.runInNewContext(src, sandbox);
    ensure(sandbox.PolyTrackTrack, `no API for search "${search}"`);
    return sandbox.PolyTrackTrack;
  };
  ensure(load("").config.radius === 140, "the default radius must stay 140");
  ensure(load("?trackradius=90").config.radius === 90, "a URL radius must be applied");
  ensure(
    load("?trackradius=55.5&trackstream=debug").config.radius === 55.5,
    "a decimal radius must be applied next to another flag"
  );
  ensure(
    load("?trackradius=abc").config.radius === 140,
    "a non-numeric radius must keep the default"
  );
  ensure(load("?trackradius=0").config.radius === 140, "a zero radius must keep the default");
  ensure(load("?trackradius=-5").config.radius === 140, "a negative radius must keep the default");
});

addTest("Track streaming loads only the track ahead of the car", () => {
  const f = streamFixture();
  const api = f.api;
  ensure(api && typeof api.register === "function", "track-stream.js must expose the API");
  ensure(api.version === 4, `API version: ${api.version}`);
  ensure(api.config.radius > 0, "a near bubble is required");
  ensure(
    api.config.farRadius >= api.config.radius,
    "the forward cone must reach at least as far as the bubble"
  );
  ensure(api.config.farMargin >= 1, "the cone must not be narrower than the view");
  ensure(api.config.repackStep > 0, "a re-pack step is required");
  ensure(api.config.turnDot > 0 && api.config.turnDot < 1, "a turn threshold is required");
  ensure(
    api.config.jumpStep > api.config.repackStep,
    "a jump must be longer than a re-pack step"
  );
  ensure(
    api.config.jumpBytesPerFrame > 0 &&
      api.config.jumpBytesPerFrame <= api.config.uploadBytesPerFrame,
    "the settle budget must not exceed the normal per-frame budget"
  );
  ensure(api.config.jumpSettleFrames > 0, "a jump must settle over some frames");
  ensure(
    api.config.maxUploadRanges > 0 && api.config.rangeGap >= 0,
    "upload ranges must be bounded"
  );
  ensure(api.config.minInstances > 0, "a small-track threshold is required");
  ensure(api.config.minSpan > 0, "a small-track span threshold is required");
  ensure(api.config.requireRaceHud === true, "streaming must wait for the race HUD");

  const scene = f.makeScene();
  const env = { scene };
  const parts = f.lineParts(4000, 5);
  const mesh = new f.FakeMesh(parts.length);
  const shadow = new f.FakeMesh(parts.length);
  ensure(api.register(env, mesh, shadow, parts) === true, "a large track must be accepted");
  ensure(
    shadow.instanceMatrix === mesh.instanceMatrix,
    "the shadow mesh must share the base instance buffer"
  );
  api.finalize(env);

  let state = api.stats(env);
  ensure(state.eligible === true, "the large track must be eligible");
  ensure(state.mode === "originals", `initial mode: ${state.mode}`);
  ensure(state.drawn === 4000, `initial drawn: ${state.drawn}`);
  ensure(state.draws === 1, "draw calls must stay one per part group");
  ensure(scene.items.length === 2, "both game meshes must stay in the scene");

  // Menu / track selection: no HUD, so the whole track stays drawn.
  f.sandbox.document = { querySelector: () => null };
  api.update(env, f.cameraAt(0, 0, 0));
  ensure(api.stats(env).drawn === 4000, "previews must keep the whole track");

  // Race HUD: only the part of the track in front of the car is loaded.
  f.sandbox.document = { querySelector: () => ({}) };
  api.update(env, f.cameraAt(0, 0, 0));
  state = api.stats(env);
  ensure(state.mode === "windowed", `streaming mode: ${state.mode}`);
  ensure(state.drawn > 0 && state.drawn < 4000, `window drawn: ${state.drawn}`);
  ensure(
    mesh.count === state.drawn && shadow.count === state.drawn,
    "both mesh counts must follow the window"
  );
  ensure(mesh.instanceMatrix.needsUpdate === true, "the window must be uploaded");
  ensure(
    mesh.instanceMatrix.updateRanges.length === 1,
    "the first pack must be one upload range"
  );
  ensure(mesh.instanceMatrix.updateRanges[0].start === 0, "the first pack starts at 0");
  ensure(
    mesh.instanceMatrix.updateRanges[0].count === state.drawn * 16,
    "only the drawn prefix may be uploaded"
  );
  const firstZ = streamDrawnZ(mesh, state.drawn);
  ensure(firstZ.every((z) => z <= 0.001), `nothing beyond the near sphere behind the camera may be loaded: ${Math.max(...firstZ)}`);
  ensure(
    firstZ.every((z) => z >= -api.config.farRadius - 0.001),
    "nothing beyond farRadius may be loaded"
  );
  ensure(new Set(firstZ).size === firstZ.length, "a part may not be loaded twice");

  // A few units without a re-pack must not rewrite the window.
  const before = api.stats(env);
  api.update(env, f.cameraAt(0, 0, -8));
  ensure(api.stats(env).packs === before.packs, "small moves must not re-pack");
  ensure(api.stats(env).writes === before.writes, "small moves must not upload");

  // A full re-pack: the window slides forward, it is not rewritten.
  api.update(env, f.cameraAt(0, 0, -api.config.repackStep));
  const slid = api.stats(env);
  ensure(slid.packs > before.packs, "a full step must re-pack");
  ensure(slid.drawn > 0 && slid.drawn < 4000, `slid window: ${slid.drawn}`);
  ensure(
    slid.writes - before.writes < slid.drawn,
    `a re-pack must not reload the window: ${slid.writes - before.writes} writes for ${slid.drawn} parts`
  );
  ensure(
    streamUploadedSlots(mesh) < slid.drawn,
    "a re-pack must only upload the changed instances"
  );
  const slidZ = streamDrawnZ(mesh, slid.drawn);
  ensure(
    slidZ.every(
      (z) => z >= -api.config.repackStep - api.config.farRadius - 0.001
    ),
    "the window must stop at farRadius"
  );
  ensure(new Set(slidZ).size === slidZ.length, "no part may be loaded twice");

  // A compact track: every part is within 440 units of every other, so a
  // radius window would keep most of it loaded. The forward cone must not.
  api.config.minInstances = 100;
  const ringParts = [];
  const ringCount = 1440;
  for (let i = 0; i < ringCount; i += 1) {
    const angle = (i / ringCount) * Math.PI * 2;
    ringParts.push(f.partAt(Math.cos(angle) * 220, 0, Math.sin(angle) * 220));
  }
  const ringScene = f.makeScene();
  const ringEnv = { scene: ringScene };
  const ringMesh = new f.FakeMesh(ringCount);
  api.register(ringEnv, ringMesh, null, ringParts);
  api.finalize(ringEnv);
  api.update(ringEnv, f.cameraAt(220, 0, 0));
  const ring = api.stats(ringEnv);
  ensure(ring.eligible === true, "the compact track must be eligible");
  ensure(ring.mode === "windowed", `the compact track must stream: ${ring.mode}`);
  ensure(
    ring.drawn > 0 && ring.drawn < ringCount * 0.5,
    `a compact track must not load as a whole: ${ring.drawn} of ${ringCount}`
  );

  // Leaving the track restores every instance; coming back starts a fresh
  // window (the loaded set was replaced, so it must reload cleanly).
  const beforeRestore = api.stats(env);
  api.update(env, f.cameraAt(5000, 0, 0));
  const all = api.stats(env);
  ensure(all.mode === "originals", `full mode: ${all.mode}`);
  ensure(all.drawn === 4000, `restored drawn: ${all.drawn}`);
  ensure(mesh.count === 4000, "full counts must be restored");
  ensure(
    all.writes - beforeRestore.writes === 4000,
    "a full restore must count as writing every instance"
  );
  ensure(
    all.uploaded - beforeRestore.uploaded === 4000,
    "a full restore must upload every instance"
  );
  api.update(env, f.cameraAt(0, 0, -200));
  const again = api.stats(env);
  ensure(again.mode === "windowed", "the window must resume after a restore");
  ensure(mesh.count === again.drawn && again.drawn > 0, "the resumed window is correct");

  api.release(env);
  ensure(scene.items.length === 0, "release must detach every mesh from the scene");
  ensure(api.stats(env) === null, "release must forget the track");
  api.release(ringEnv);
  ensure(ringScene.items.length === 0, "release must detach compact tracks too");

  // A small track is never eligible and never touched.
  api.config.minInstances = 3000;
  const smallScene = f.makeScene();
  const smallEnv = { scene: smallScene };
  const smallMesh = new f.FakeMesh(40);
  api.register(smallEnv, smallMesh, null, f.lineParts(40, 5));
  api.finalize(smallEnv);
  const small = api.stats(smallEnv);
  ensure(small.eligible === false, "small tracks must not stream");
  ensure(small.drawn === 40 && smallMesh.count === 40, "small tracks keep every instance");
  ensure(smallScene.items.length === 1, "small tracks keep the game mesh");
  api.release(smallEnv);
});

addTest("A track mesh rebuild keeps the unchanged track groups", () => {
  const f = streamFixture();
  const api = f.api;
  api.config.minInstances = 10;
  api.config.minSpan = 10;
  const scene = f.makeScene();
  const env = { scene };
  const roadParts = f.lineParts(40, 5);
  const wallParts = f.lineParts(12, 5, 6);
  const roadMesh = new f.FakeMesh(roadParts.length);
  const roadShadow = new f.FakeMesh(roadParts.length);
  const wallMesh = new f.FakeMesh(wallParts.length);
  ensure(api.register(env, roadMesh, roadShadow, roadParts) === true, "the first group must register");
  ensure(api.register(env, wallMesh, null, wallParts) === true, "the second group must register");
  api.finalize(env);
  ensure(scene.items.length === 3, "all three meshes must start in the scene");

  // The editor rebuilds only the part type it changed. The game calls
  // removeMesh for that mesh before it disposes it.
  ensure(api.removeMesh(env, roadMesh) === true, "the rebuilt group must be removable");
  ensure(api.removeMesh(env, roadShadow) === false, "the shadow must leave with its base mesh");
  ensure(
    !scene.items.includes(roadMesh) && !scene.items.includes(roadShadow),
    "the rebuilt group must leave the scene"
  );
  ensure(scene.items.includes(wallMesh), "an unchanged group must stay in the scene");
  let state = api.stats(env);
  ensure(state.groups === 1, `groups after removal: ${state.groups}`);
  ensure(state.instances === wallParts.length, `instances after removal: ${state.instances}`);
  ensure(
    state.drawn === wallParts.length && wallMesh.count === wallParts.length,
    "the unchanged group must stay fully drawn"
  );

  const editedParts = roadParts.concat([f.partAt(0, 0, -200)]);
  const editedMesh = new f.FakeMesh(editedParts.length);
  ensure(api.register(env, editedMesh, null, editedParts) === true, "the rebuilt group must register");
  state = api.stats(env);
  ensure(state.groups === 2, `groups after rebuild: ${state.groups}`);
  ensure(
    state.instances === wallParts.length + editedParts.length,
    `instances after rebuild: ${state.instances}`
  );
  ensure(state.drawn === state.instances, "both groups must be fully drawn");
  ensure(
    scene.items.includes(wallMesh) && scene.items.includes(editedMesh),
    "both groups must be in the scene after the rebuild"
  );

  // Removing every group forgets the scene, so a fresh track starts clean.
  api.removeMesh(env, editedMesh);
  api.removeMesh(env, wallMesh);
  ensure(api.stats(env) === null, "an empty track must be forgotten");
  const freshMesh = new f.FakeMesh(40);
  ensure(api.register(env, freshMesh, null, f.lineParts(40, 5)) === true, "a fresh track must register");
  api.finalize(env);
  ensure(api.stats(env).instances === 40 && scene.items.length === 1, "the fresh track must be drawn");
  api.release(env);
});

addTest("A steep camera keeps the road ahead loaded", () => {
  const f = streamFixture();
  const api = f.api;
  api.config.minInstances = 100;
  const scene = f.makeScene();
  const env = { scene };
  const parts = f.lineParts(200, 5);
  const mesh = new f.FakeMesh(parts.length);
  api.register(env, mesh, null, parts);
  api.finalize(env);
  f.sandbox.document = { querySelector: () => ({}) };

  // The start-line view on a stunt track: the real camera looks almost
  // straight down, so its horizontal direction is only 0.036 long. The cone
  // must still point down the track, not collapse to a sliver.
  api.update(env, f.cameraTilt(0, 0, 0, 0, -0.9993));
  const state = api.stats(env);
  ensure(state.mode === "windowed", `steep camera mode: ${state.mode}`);
  ensure(state.drawn > 40, `the steep view must load the track ahead: ${state.drawn}`);
  const z = streamDrawnZ(mesh, mesh.count);
  ensure(z.every((v) => v <= 0.001), "nothing behind the camera may load");
  ensure(
    Math.min(...z) < -api.config.farRadius * 0.9,
    `the cone must still reach down the track: ${Math.min(...z)}`
  );
  api.release(env);
});

addTest("A vertical move re-packs the window", () => {
  const f = streamFixture();
  const api = f.api;
  api.config.minInstances = 10;
  api.config.minSpan = 0; // A vertical wall has no horizontal extent.
  const parts = [f.partAt(0, 0, 0)]; // Sets the track bounds around the camera.
  for (let i = 0; i < 40; i += 1) parts.push(f.partAt(0, i * 10, -200));
  const scene = f.makeScene();
  const env = { scene };
  const mesh = new f.FakeMesh(parts.length);
  api.register(env, mesh, null, parts);
  api.finalize(env);
  f.sandbox.document = { querySelector: () => ({}) };

  api.update(env, f.cameraAt(0, 0, 0));
  const first = api.stats(env);
  ensure(first.mode === "windowed", `first mode: ${first.mode}`);
  const firstY = streamDrawnY(mesh, mesh.count);
  ensure(firstY.length > 0, "the low window must load the wall");

  // A loop or a jump can move the car far up with no change in x/z; that must
  // move the window too, or the wall ahead stays blank.
  api.update(env, f.cameraAt(0, 300, 0));
  const after = api.stats(env);
  ensure(after.packs > first.packs, "a vertical move must re-pack");
  const afterY = streamDrawnY(mesh, mesh.count);
  ensure(afterY.some((y) => y > 250), "the window must follow the car up the wall");
  ensure(!afterY.some((y) => y < 20), "the old window must be dropped");
  api.release(env);
});

addTest("The start-line view swinging behind the car re-packs", () => {
  const f = streamFixture();
  const api = f.api;
  api.config.minInstances = 100;
  const scene = f.makeScene();
  const env = { scene };
  const parts = f.lineParts(200, 5);
  const mesh = new f.FakeMesh(parts.length);
  api.register(env, mesh, null, parts);
  api.finalize(env);
  f.sandbox.document = { querySelector: () => ({}) };

  // The camera does not move at the race start; only its pitch changes from
  // straight down to the chase view, and the visible set changes with it.
  api.update(env, f.cameraTilt(0, 50, 0, 0, -0.9993));
  const first = api.stats(env);
  ensure(first.mode === "windowed", `first mode: ${first.mode}`);
  api.update(env, f.cameraAt(0, 50, 0));
  const after = api.stats(env);
  ensure(after.packs > first.packs, "the pitch swing must force a re-pack");
  api.release(env);
});

addTest("A re-pack reuses loaded instances instead of reloading them", () => {
  const f = streamFixture();
  const api = f.api;
  f.sandbox.document = { querySelector: () => ({}) };
  api.config.minInstances = 100;
  const scene = f.makeScene();
  const env = { scene };
  const parts = f.lineParts(2000, 5);
  const mesh = new f.FakeMesh(parts.length);
  api.register(env, mesh, null, parts);
  api.finalize(env);

  api.update(env, f.cameraAt(0, 0, 0));
  const first = api.stats(env);
  ensure(first.mode === "windowed", "the track must stream");
  ensure(
    first.writes === first.drawn,
    `the first pack writes each drawn part once: ${first.writes}/${first.drawn}`
  );

  const survivorSlot = 5;
  const survivorZ = mesh.instanceMatrix.array[survivorSlot * 16 + 14];
  const writesBefore = first.writes;
  const uploadedBefore = first.uploaded;

  api.update(env, f.cameraAt(0, 0, -api.config.repackStep));
  const second = api.stats(env);
  const ranges = mesh.instanceMatrix.updateRanges;
  ensure(
    ranges.length > 0 && ranges.length <= api.config.maxUploadRanges,
    `upload ranges must stay capped: ${ranges.length}`
  );
  let previousEnd = 0;
  for (const range of ranges) {
    ensure(range.start >= previousEnd, "upload ranges must not overlap");
    ensure(
      range.start % 16 === 0 && range.count % 16 === 0,
      "upload ranges must be whole instances"
    );
    ensure(
      range.start + range.count <= second.drawn * 16,
      "upload ranges must stay inside the drawn prefix"
    );
    previousEnd = range.start + range.count;
  }
  ensure(
    streamUploadedSlots(mesh) >= second.writes - writesBefore,
    "every copied instance must be inside an upload range"
  );
  ensure(
    second.uploaded - uploadedBefore >= second.writes - writesBefore,
    "the stats must count every copied instance as uploaded"
  );
  ensure(
    second.uploaded - uploadedBefore <= second.drawn,
    "a re-pack may not upload more than the window"
  );
  const drawnZ = streamDrawnZ(mesh, second.drawn);
  ensure(drawnZ.indexOf(survivorZ) !== -1, "the fixture expects this instance to stay loaded");
  ensure(
    !streamRangesCover(mesh, survivorSlot),
    "an instance that stayed loaded must not be uploaded again"
  );
  ensure(
    streamUploadedSlots(mesh) < second.drawn,
    `only changed instances may be uploaded: ${streamUploadedSlots(mesh)} of ${second.drawn}`
  );
  ensure(
    second.writes - writesBefore < second.drawn,
    `a re-pack must not rewrite the window: ${second.writes - writesBefore}`
  );
  // The near bubble keeps the last 140 units behind the camera loaded, so a
  // step of 64 units loads the new far edge but drops nothing behind the
  // start of this fixture. The vertical-move test covers dropping parts.
  ensure(second.entered > 0, "the window must load the new far edge");
  ensure(drawnZ.every((z) => z <= 0.001), "the window must stay around the car");
  ensure(new Set(drawnZ).size === drawnZ.length, "no part may be loaded twice");

  // Another step: the same invariants, and the surviving slot is still kept.
  api.update(env, f.cameraAt(0, 0, -api.config.repackStep * 2));
  const third = api.stats(env);
  ensure(
    third.writes - second.writes < third.drawn,
    "every re-pack must stay incremental"
  );
  ensure(
    streamDrawnZ(mesh, third.drawn).every((z) => z <= 0.001),
    "the window must stay around the car"
  );

  // With a single allowed range a scattered re-pack has to fall back to one
  // span; that span must still cover every copied instance and stay in bounds.
  api.config.maxUploadRanges = 1;
  api.update(env, f.cameraAt(0, 0, -api.config.repackStep * 3));
  const fourth = api.stats(env);
  ensure(
    mesh.instanceMatrix.updateRanges.length === 1,
    `a scattered re-pack must fall back to one span: ${mesh.instanceMatrix.updateRanges.length}`
  );
  ensure(
    fourth.uploaded - third.uploaded >= fourth.writes - third.writes,
    "the fallback span must cover every copied instance"
  );
  ensure(
    fourth.uploaded - third.uploaded <= fourth.drawn,
    "the fallback span must stay inside the window"
  );
  api.release(env);
});

addTest("A failed registration leaves no phantom track behind", () => {
  const f = streamFixture();
  const api = f.api;
  f.sandbox.document = { querySelector: () => ({}) };
  // A part that cannot take the layer's slot marker: register() must refuse
  // the track and leave no empty state behind for stats or the perf harness.
  const parts = f.lineParts(40, 5).map((p) => Object.freeze(p));
  const mesh = new f.FakeMesh(parts.length);
  const scene = f.makeScene();
  const env = { scene };
  ensure(
    api.register(env, mesh, null, parts) === false,
    "a track that cannot be indexed must be refused"
  );
  ensure(scene.items.length === 0, "a refused track must not enter the scene");
  ensure(api.stats(env) === null, "a refused track must leave no state");
  ensure(api.stats().length === 0, "a refused track must not stay in the state list");
});

addTest("An idle camera does not re-pack, even looking steeply down", () => {
  const f = streamFixture();
  const api = f.api;
  f.sandbox.document = { querySelector: () => ({}) };
  api.config.minInstances = 100;
  api.config.minSpan = 100;
  const scene = f.makeScene();
  const env = { scene };
  const parts = f.lineParts(4000, 5);
  const mesh = new f.FakeMesh(parts.length);
  api.register(env, mesh, null, parts);
  api.finalize(env);

  // About 60° down: a 3D dot between the stored heading and the horizontal
  // heading would read 0.5 here and re-pack on every single frame.
  const pitched = f.cameraLook(0, 0, 0, 0, -Math.tan(Math.PI / 3));
  api.update(env, pitched);
  const parked = api.stats(env);
  ensure(parked.mode === "windowed" && parked.drawn > 0, "the dive must stream");
  for (let i = 0; i < 5; i += 1) {
    api.update(env, f.cameraLook(0, 0, 0, 0, -Math.tan(Math.PI / 3)));
  }
  const idle = api.stats(env);
  ensure(
    idle.packs === parked.packs,
    `an idle camera must not re-pack: ${idle.packs - parked.packs} extra packs`
  );
  ensure(
    idle.writes === parked.writes,
    "an idle camera must not rewrite instances"
  );

  // A real turn, however pitched, must still re-pack the window.
  api.update(env, f.cameraLook(0, 0, 0, 1.2, -Math.tan(Math.PI / 3)));
  ensure(
    api.stats(env).packs > idle.packs,
    "a sharp turn must re-pack even while pitching"
  );
  api.release(env);
});

addTest("A group out of range is dropped and reloaded cleanly", () => {
  const f = streamFixture();
  const api = f.api;
  f.sandbox.document = { querySelector: () => ({}) };
  api.config.minInstances = 100;
  api.config.minSpan = 100;
  const scene = f.makeScene();
  const env = { scene };
  const near = new f.FakeMesh(100);
  const far = new f.FakeMesh(100);
  api.register(env, near, null, f.lineParts(100, 5, 0));
  api.register(env, far, null, f.lineParts(100, 5, 40).map((p) => {
    p.matrix.elements[14] -= 500;
    return p;
  }));
  api.finalize(env);

  api.update(env, f.cameraAt(0, 0, 0));
  ensure(near.count > 0, "the near group must load first");
  ensure(far.count === 0, "the far group is out of range");

  // Drive past the near group: its whole box leaves farRadius, so it is
  // dropped without scanning or rewriting its instances.
  for (let z = -64; z >= -700; z -= 64) {
    api.update(env, f.cameraAt(0, 0, z));
  }
  let state = api.stats(env);
  ensure(near.count === 0, `the passed group must be dropped: ${near.count}`);
  ensure(far.count > 0, `the group ahead must load: ${far.count}`);
  ensure(state.drawn === near.count + far.count, "drawn must match the group counts");
  const farZ = streamDrawnZ(far, far.count);
  ensure(new Set(farZ).size === farZ.length, "no part may be loaded twice");

  // Coming back must reload the dropped group cleanly (290 units back, so
  // this is a normal slide and not a jump rebuild).
  api.update(env, f.cameraAt(0, 0, -350));
  state = api.stats(env);
  ensure(near.count > 0, `the dropped group must reload: ${near.count}`);
  ensure(state.drawn === near.count + far.count, "drawn must match after reload");
  const nearZ = streamDrawnZ(near, near.count);
  ensure(new Set(nearZ).size === nearZ.length, "a reloaded part may not be duplicated");
  api.release(env);
});

addTest("A jump rebuilds the window and is spread over frames", () => {
  const f = streamFixture();
  const api = f.api;
  f.sandbox.document = { querySelector: () => ({}) };
  const scene = f.makeScene();
  const env = { scene };
  api.config.minInstances = 100;
  api.config.minSpan = 100;
  api.config.repackStep = 16;
  api.config.jumpStep = 100;
  api.config.jumpSettleFrames = 4;
  api.config.jumpBytesPerFrame = 64;
  const meshes = [];
  for (let g = 0; g < 8; g += 1) {
    const mesh = new f.FakeMesh(500);
    meshes.push(mesh);
    api.register(env, mesh, null, f.lineParts(500, 2, g * 10));
  }
  api.finalize(env);
  const drawnNow = () => meshes.reduce((sum, mesh) => sum + mesh.count, 0);

  api.update(env, f.cameraAt(0, 0, 0), false);
  let state = api.stats(env);
  ensure(
    state.mode === "windowed" && state.pending === 0,
    "the first pack must finish in one call"
  );
  ensure(state.drawn === drawnNow(), "drawn must match the group counts");
  ensure(state.drawn > 0 && state.drawn < 4000, `the window must be a window: ${state.drawn}`);

  api.update(env, f.cameraAt(0, 0, -150), true);
  state = api.stats(env);
  ensure(state.jumps === 1, `a reset must count as one jump: ${state.jumps}`);
  ensure(state.pending > 0, `a jump re-pack must be spread over frames: ${state.pending}`);
  ensure(state.drawn === drawnNow(), "drawn must match the groups already switched");

  let frames = 0;
  while (api.stats(env).pending > 0 && frames < 12) {
    api.update(env, f.cameraAt(0, 0, -150), true);
    frames += 1;
  }
  state = api.stats(env);
  ensure(state.pending === 0, "the jump re-pack must finish");
  ensure(frames < 12, `the jump must settle quickly: ${frames} frames`);
  ensure(state.drawn === drawnNow(), "drawn must match the counts after the jump");
  ensure(
    state.drawn > 0 && state.drawn < 4000,
    `the window must stay a window after a jump: ${state.drawn}`
  );
  const zs = [];
  for (const mesh of meshes) {
    for (const z of streamDrawnZ(mesh, mesh.count)) zs.push(z);
  }
  ensure(zs.every((z) => z <= 0.001), "the rebuilt window must stay around the car");
  api.release(env);
  ensure(scene.items.length === 0, "the jump track must release cleanly");
});

addTest("A part-list scan is spread over frames even without uploads", () => {
  const f = streamFixture();
  const api = f.api;
  f.sandbox.document = { querySelector: () => ({}) };
  api.config.minInstances = 100;
  api.config.minSpan = 100;
  api.config.repackStep = 16;
  api.config.uploadBytesPerFrame = 100 * 1024;
  const scene = f.makeScene();
  const env = { scene };
  const a = new f.FakeMesh(20000);
  const b = new f.FakeMesh(20000);
  api.register(env, a, null, f.lineParts(20000, 2, 0));
  api.register(env, b, null, f.lineParts(20000, 2, 40));
  api.finalize(env);
  api.update(env, f.cameraAt(0, 0, 0), false);
  ensure(api.stats(env).pending === 0, "the first pack finishes in one call");
  const drawn = () => a.count + b.count;

  // Only a handful of instances change here, but each group has 20,000 parts
  // to scan: the scan must be charged to the budget, or one frame walks them
  // all (the periodic hitch on a long track).
  api.update(env, f.cameraAt(0, 0, -api.config.repackStep), true);
  let state = api.stats(env);
  ensure(state.packs === 2, `the move must re-pack: ${state.packs}`);
  ensure(state.pending === 1, `the scan must be spread over frames: ${state.pending}`);
  ensure(state.drawn === drawn(), "drawn must match the groups already switched");
  let frames = 0;
  while (api.stats(env).pending > 0 && frames < 6) {
    api.update(env, f.cameraAt(0, 0, -api.config.repackStep), true);
    frames += 1;
  }
  state = api.stats(env);
  ensure(state.pending === 0, "the spread pack must finish");
  ensure(frames < 3, `the scan must settle quickly: ${frames} frames`);
  ensure(state.drawn === drawn(), "drawn must match the counts after the pack");
  api.release(env);
});

addTest("A spread re-pack keeps every group's draw range consistent", () => {
  const f = streamFixture();
  const api = f.api;
  f.sandbox.document = { querySelector: () => ({}) };
  api.config.minInstances = 100;
  api.config.minSpan = 100;
  api.config.uploadBytesPerFrame = 1;
  const scene = f.makeScene();
  const env = { scene };
  const a = new f.FakeMesh(2000);
  const b = new f.FakeMesh(2000);
  api.register(env, a, null, f.lineParts(2000, 5, 0));
  api.register(env, b, null, f.lineParts(2000, 5, 40));
  api.finalize(env);
  api.update(env, f.cameraAt(0, 0, 0), false);
  ensure(api.stats(env).pending === 0, "the first pack finishes in one call");
  const drawn = () => a.count + b.count;
  api.update(env, f.cameraAt(0, 0, -5000), true);
  let state = api.stats(env);
  ensure(state.pending > 0, "a budgeted pack must leave work pending");
  ensure(state.drawn === drawn(), "drawn must match the groups already switched");
  let frames = 0;
  while (api.stats(env).pending > 0 && frames < 10) {
    api.update(env, f.cameraAt(0, 0, -5000), true);
    frames += 1;
    ensure(
      api.stats(env).drawn === drawn(),
      "drawn must stay consistent while the pack is spread"
    );
  }
  state = api.stats(env);
  ensure(state.pending === 0, "the spread pack must finish");
  ensure(frames >= 1, `the pack must have been spread: ${frames} frames`);
  ensure(drawn() > 0 && drawn() < 4000, "the window must stay a window");
  api.release(env);
});

(async () => {
  let passed = 0;
  for (const test of tests) {
    try {
      await test.fn();
      console.log(`✔ ${test.name}`);
      passed += 1;
    } catch (err) {
      console.error(`✘ ${test.name}`);
      console.error(err.message || err);
      process.exitCode = 1;
      break;
    }
  }
  for (const test of skipped) {
    console.log(`∅ ${test.name} (skipped: ${test.reason})`);
  }
  if (passed === tests.length) {
    const note = skipped.length ? `, ${skipped.length} skipped` : "";
    console.log(`\nAll ${passed} tests passed${note}.`);
  } else {
    console.log(`\n${passed} of ${tests.length} tests passed.`);
  }
})();
