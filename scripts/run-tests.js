#!/usr/bin/env node
/* eslint-disable no-console */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const repoRoot = path.resolve(__dirname, "..");
const bundlePath = path.join(repoRoot, "main.bundle.js");
const bundle = fs.readFileSync(bundlePath, "utf8");

const tests = [];

function addTest(name, fn) {
  tests.push({ name, fn });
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

addTest("Dynamic track loader present", () => {
  ensure(
    bundle.includes('trackDirectoryLoader("tracks/official/"') &&
      bundle.includes('trackDirectoryLoader("tracks/community/"'),
    "Dynamic track loader helper not found in bundle"
  );
});

addTest("Leaderboard fetch asks for verified runs and pages through them", () => {
  ensure(
    bundle.includes(
      '.getLeaderboard(EC(this, $T, "f").getCurrentUserProfile().tokenHash, EC(this, YT, "f"), r, n, EC(this, pC, "f"))'
    ),
    "The leaderboard fetch must pass the verified filter"
  );
  ensure(
    bundle.includes('"&onlyVerified=" + r.toString()'),
    "Every leaderboard request must carry onlyVerified"
  );
  ensure(
    bundle.includes('const n = 20\n                      , r = EC(this, LB_PAGE, "f") * n;'),
    "The leaderboard must page 20 rows at a time"
  );
});

addTest("HTML Unblocked Games host allowed", () => {
  ensure(
    bundle.includes("htmlunblockedgames\\.github\\.io"),
    "Authorized host list is missing htmlunblockedgames.github.io"
  );
});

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

addTest("Backend base resolves to the proxy or the public backend by host", () => {
  const src = fs.readFileSync(path.join(repoRoot, "api-base.js"), "utf8");
  const sandbox = { location: { hostname: "htmlunblockedgames.github.io" } };
  vm.runInNewContext(src, sandbox);

  const resolve = sandbox.__POLYTRACK_RESOLVE_API_BASE__;
  ensure(
    typeof resolve === "function",
    "api-base.js must expose __POLYTRACK_RESOLVE_API_BASE__ for tests"
  );
  ensure(
    resolve("htmlunblockedgames.github.io") ===
      "https://polytrack-backend.htmlunblockedgames.workers.dev/",
    "GitHub Pages has no /api/ proxy, so it must use the public backend"
  );
  ensure(resolve("localhost") === "/api/", "Local development must keep the /api/ proxy");
  ensure(
    resolve("site-e4b041c1ac354d00b91adf711e469db5.freebuff.page") === "/api/",
    "Freebuff Sites runs the Worker, so it must use the same-origin proxy"
  );
  ensure(resolve("") === "/api/", "An unknown/empty host must keep the current default");
  ensure(
    sandbox.__POLYTRACK_API_BASE__ ===
      "https://polytrack-backend.htmlunblockedgames.workers.dev/",
    "Loading the script must set __POLYTRACK_API_BASE__ from location.hostname"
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
    bundle.includes('window.__POLYTRACK_API_BASE__ || "/api/"'),
    "main.bundle.js must resolve the API base at runtime"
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

addTest("The car stripe texture is shared across cars", () => {
  const source = fs.readFileSync(path.join(repoRoot, "main.bundle.js"), "utf8");
  ensure(
    source.includes("if (null != Nv.sharedTexture)"),
    "createTexture must reuse the stripe texture instead of rebuilding a 2048x2048 one per car"
  );
  ensure(
    source.includes("Nv.sharedTexture = i,") &&
      source.includes("i.dispose = function() {},"),
    "the shared stripe texture must outlive the car that built it"
  );
  ensure(
    source.includes("jw.sharedTexture = null;"),
    "the shared stripe texture cache must be declared on the car class"
  );
});

addTest("A start reset reuses ghost cars instead of rebuilding them", () => {
  const source = fs.readFileSync(path.join(repoRoot, "main.bundle.js"), "utf8");
  ensure(
    source.includes("t.replay.replay.getFrame(0)") &&
      source.includes("t.car.setCarState(o)"),
    "pR must rewind an existing ghost car to the first replay frame"
  );
  ensure(
    source.includes("sR.set(this, 120)"),
    "ghosts must not ask the worker to simulate 10,000 frames past the recording"
  );
  ensure(
    source.includes("(n.frames >= e || null != n.finishFrames)"),
    "a ghost's worker car must be released when its recording finishes"
  );
  const worker = fs.readFileSync(
    path.join(repoRoot, "simulation_worker.bundle.js"),
    "utf8"
  );
  ensure(
    worker.includes("!e.model.hasFinished()"),
    "the ghost worker must stop simulating at the recording's finish"
  );
  ensure(
    worker.includes("setInterval(c, 8)"),
    "the ghost worker must yield between simulation slices"
  );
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
    '"number" == typeof t.verifiedState ? t.verifiedState : null',
  ].forEach((needle) => {
    ensure(bundle.includes(needle), `Missing leaderboard verification UI: ${needle}`);
  });
});

addTest("Leaderboard survives a backend that omits verification state", () => {
  ensure(
    !bundle.includes('Entry is missing "verifiedState" field'),
    "A missing verifiedState must not reject the whole leaderboard"
  );
  ensure(
    bundle.includes('kC(this, pC, !1, "f")'),
    "The list must start unfiltered so rows from an unverified backend render"
  );
  ensure(
    bundle.includes('if (null != o) {') && bundle.includes('verified-state pending'),
    "A row without a verification state must render without a badge"
  );
  ensure(
    bundle.includes('EC(this, cC, "f").style.display = "none"'),
    "The verified toggle must start hidden until the backend reports states"
  );
  ensure(
    bundle.includes('s.some((e => null != e.verifiedState)) ? "" : "none"'),
    "The verified toggle must be hidden when no row carries a verification state"
  );
});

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

addTest("Adaptive render scale shows an indicator while it reduces resolution", () => {
  const src = fs.readFileSync(path.join(repoRoot, "perf.js"), "utf8");
  ensure(src.includes('var INDICATOR_ID = "perf-indicator"'), "indicator id is missing");
  ensure(
    src.includes('"Resolution " + percent + "%"'),
    "indicator text is missing"
  );
  ensure(src.includes("pointer-events:none"), "the indicator must never take input");
  ensure(
    src.includes("index === 0 || !enabled || passthrough"),
    "the indicator must be hidden at the native ratio"
  );
  ensure(src.includes("updateIndicator();"), "the indicator must follow ratio changes");
  const sandbox = {};
  vm.runInNewContext(src, sandbox);
  ensure(
    sandbox.__POLYTRACK_PERF__.INDICATOR_ID === "perf-indicator",
    "the indicator id must be exported for tests"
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
  ensure(html.includes('src="./track-stream.js"'), "index.html must load track-stream.js");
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
    bundle.includes("const streamed = !!(window.PolyTrackTrack &&"),
    "the register hook must be optional so the unmodified game still runs"
  );
  ensure(
    bundle.includes("window.PolyTrackTrack && window.PolyTrackTrack.release"),
    "the release hook must be optional so the unmodified game still runs"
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
});

addTest("Track streaming windows instances, restores full views and releases", () => {
  const src = fs.readFileSync(path.join(repoRoot, "track-stream.js"), "utf8");
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.requestAnimationFrame = function () {};
  sandbox.setInterval = function () {};
  vm.runInNewContext(src, sandbox);
  const api = sandbox.PolyTrackTrack;
  ensure(api && typeof api.register === "function", "track-stream.js must expose the API");
  ensure(api.version === 2, `API version: ${api.version}`);
  ensure(api.config.radius > 0, "a streaming radius is required");
  ensure(
    api.config.farRadius >= api.config.radius,
    "the far cone must reach at least as far as the near radius"
  );
  ensure(api.config.farMargin >= 1, "the far cone must not be narrower than the view");
  ensure(api.config.repackStep > 0, "a repack step is required");
  ensure(api.config.behindDistance < api.config.radius, "behind distance must be small");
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
  ensure(api.config.minInstances > 0, "a small-track threshold is required");
  ensure(api.config.minSpan > 0, "a small-track span threshold is required");
  ensure(api.config.requireRaceHud === true, "streaming must wait for the race HUD");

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
  class FakeShadow extends FakeMesh {}

  function makeParts(count, spacing, x, y) {
    const parts = [];
    for (let i = 0; i < count; i++) {
      const e = new Float32Array(16);
      e[0] = e[5] = e[10] = e[15] = 1;
      e[12] = x || 0;
      e[13] = y || 0;
      e[14] = i * spacing;
      parts.push({ matrix: { elements: e } });
    }
    return parts;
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
  function cameraAt(x, y, z) {
    return {
      position: {
        x,
        y,
        z,
        clone() {
          return { x, y, z };
        }
      },
      getWorldDirection(v) {
        v.x = 0;
        v.y = 0;
        v.z = -1;
        return v;
      }
    };
  }

  const scene = makeScene();
  const env = { scene };
  const parts = makeParts(4000, 5);
  const base = new FakeMesh(parts.length);
  const shadow = new FakeShadow(parts.length);
  ensure(api.register(env, base, shadow, parts) === true, "a large track must be accepted");
  ensure(
    shadow.instanceMatrix === base.instanceMatrix,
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
  sandbox.document = { querySelector: () => null };
  api.update(env, cameraAt(0, 0, 0));
  ensure(api.stats(env).drawn === 4000, "previews must keep the whole track");

  // Race HUD: only the window is left in the draw range.
  sandbox.document = { querySelector: () => ({}) };
  api.update(env, cameraAt(0, 0, 0));
  state = api.stats(env);
  ensure(state.mode === "windowed", `streaming mode: ${state.mode}`);
  ensure(state.drawn > 0 && state.drawn < 4000, `window drawn: ${state.drawn}`);
  ensure(
    base.count === state.drawn && shadow.count === state.drawn,
    "both mesh counts must follow the window"
  );
  ensure(base.instanceMatrix.needsUpdate === true, "the window must be uploaded");
  ensure(
    base.instanceMatrix.updateRanges.length === 1 &&
      base.instanceMatrix.updateRanges[0].count === state.drawn * 16,
    "only the window prefix may be uploaded"
  );
  const nearDrawn = state.drawn;

  // A few units without a repack must not rewrite the window.
  api.update(env, cameraAt(0, 0, 8));
  ensure(api.stats(env).drawn === nearDrawn, "small moves must not repack");

  // The window follows the camera to the far end of the track.
  api.update(env, cameraAt(0, 0, 19995));
  const far = api.stats(env);
  ensure(far.drawn > 0 && far.drawn < 4000, `far drawn: ${far.drawn}`);
  ensure(far.drawn !== nearDrawn, "the window must move with the camera");

  // Height is not part of the bounds: a jump above the track must keep the
  // window instead of restoring (and uploading) the whole track mid-race.
  api.update(env, cameraAt(0, 1000, 0));
  ensure(api.stats(env).mode === "windowed", "a jump must not restore the track");

  // Leaving the track horizontally restores every instance.
  api.update(env, cameraAt(5000, 0, 0));
  const all = api.stats(env);
  ensure(all.mode === "originals", `full mode: ${all.mode}`);
  ensure(all.drawn === 4000, `restored drawn: ${all.drawn}`);
  ensure(base.count === 4000 && shadow.count === 4000, "full counts must be restored");

  // A small track is never eligible and never touched.
  const smallScene = makeScene();
  const smallEnv = { scene: smallScene };
  const smallParts = makeParts(40, 5);
  const smallMesh = new FakeMesh(40);
  ensure(api.register(smallEnv, smallMesh, null, smallParts) === true, "small tracks register");
  api.finalize(smallEnv);
  const small = api.stats(smallEnv);
  ensure(small.eligible === false, "small tracks must not stream");
  ensure(small.drawn === 40, `small drawn: ${small.drawn}`);
  ensure(smallMesh.count === 40, "small tracks keep every instance");
  ensure(smallScene.items.length === 1, "small tracks keep the game mesh");

  // Beyond the near radius, only the forward view cone is kept.
  api.config.radius = 1;
  api.config.farRadius = 800;
  api.config.behindDistance = 0;
  api.config.minInstances = 100;
  api.config.minSpan = 100;
  const coneParts = makeParts(400, 5, 0, 0).map((part, i) => {
    part.matrix.elements[14] = -1000 + i * 5;
    return part;
  });
  const coneScene = makeScene();
  const coneEnv = { scene: coneScene };
  const coneMesh = new FakeMesh(coneParts.length);
  api.register(coneEnv, coneMesh, null, coneParts);
  api.finalize(coneEnv);
  api.update(coneEnv, cameraAt(0, 0, 0));
  const cone = api.stats(coneEnv);
  ensure(cone.eligible === true, "the cone track must be eligible");
  ensure(cone.drawn > 0 && cone.drawn < 400, `cone drawn: ${cone.drawn}`);
  let coneMin = Infinity;
  let coneMax = -Infinity;
  for (let i = 0; i < coneMesh.count; i++) {
    const z = coneMesh.instanceMatrix.array[i * 16 + 14];
    if (z < coneMin) coneMin = z;
    if (z > coneMax) coneMax = z;
  }
  ensure(coneMax <= 0.001, `nothing behind the camera may be drawn: ${coneMax}`);
  ensure(coneMin >= -800.001, `the cone must stop at farRadius: ${coneMin}`);
  api.release(coneEnv);

  // A re-pack is applied in slices, so no single frame replaces the whole
  // window; counts and the drawn total stay consistent while it is in flight.
  const spreadScene = makeScene();
  const spreadEnv = { scene: spreadScene };
  const spreadPartsA = makeParts(2000, 5);
  const spreadPartsB = makeParts(2000, 5, 40, 0);
  const spreadMeshA = new FakeMesh(2000);
  const spreadMeshB = new FakeMesh(2000);
  api.register(spreadEnv, spreadMeshA, null, spreadPartsA);
  api.register(spreadEnv, spreadMeshB, null, spreadPartsB);
  api.finalize(spreadEnv);
  api.update(spreadEnv, cameraAt(0, 0, 0), false);
  ensure(api.stats(spreadEnv).mode === "windowed", "the spread test starts windowed");
  const uploadBudget = api.config.uploadBytesPerFrame;
  api.config.uploadBytesPerFrame = 1;
  api.update(spreadEnv, cameraAt(0, 0, 4000), true);
  let spread = api.stats(spreadEnv);
  ensure(spread.pending === 1, `a budgeted pack must leave work pending: ${spread.pending}`);
  ensure(
    spread.drawn === spreadMeshA.count + spreadMeshB.count,
    "drawn must match the groups already switched"
  );
  let spreadFrames = 0;
  while (api.stats(spreadEnv).pending > 0 && spreadFrames < 10) {
    api.update(spreadEnv, cameraAt(0, 0, 4000), true);
    spreadFrames += 1;
  }
  spread = api.stats(spreadEnv);
  ensure(spread.pending === 0, "the spread pack must finish");
  ensure(
    spread.drawn === spreadMeshA.count + spreadMeshB.count,
    "drawn must match counts after the spread pack"
  );
  ensure(spread.packs >= 2, `packs must be counted: ${spread.packs}`);
  api.config.uploadBytesPerFrame = uploadBudget;
  api.release(spreadEnv);

  // A respawn is a jump far beyond a re-pack step. Its re-pack must not burst
  // into a single frame on top of the game's own reset work, and its counts
  // must still add up while the window is being replaced.
  const jumpScene = makeScene();
  const jumpEnv = { scene: jumpScene };
  const jumpMeshes = [];
  api.config.minInstances = 100;
  api.config.minSpan = 100;
  api.config.repackStep = 16;
  api.config.jumpStep = 100;
  api.config.uploadBytesPerFrame = 256 * 1024;
  api.config.jumpBytesPerFrame = 64 * 1024;
  api.config.jumpSettleFrames = 4;
  for (let g = 0; g < 8; g++) {
    const mesh = new FakeMesh(500);
    jumpMeshes.push(mesh);
    api.register(jumpEnv, mesh, null, makeParts(500, 0.5, g * 10, 0));
  }
  api.finalize(jumpEnv);
  api.config.jumpSettleFrames = 0;
  api.update(jumpEnv, cameraAt(0, 0, 0), true);
  ensure(
    api.stats(jumpEnv).mode === "windowed" && api.stats(jumpEnv).pending === 0,
    "the baseline pack must finish in one frame"
  );
  api.config.jumpSettleFrames = 4;
  api.update(jumpEnv, cameraAt(0, 0, 150), true);
  let jump = api.stats(jumpEnv);
  ensure(jump.pending > 0, `a jump must be spread over frames: ${jump.pending}`);
  ensure(
    jump.jumps === 1,
    `a respawn or reset must count as exactly one jump: ${jump.jumps}`
  );
  const jumpDrawn = () => jumpMeshes.reduce((sum, mesh) => sum + mesh.count, 0);
  ensure(jump.drawn === jumpDrawn(), "drawn must match the groups already switched");
  let jumpFrames = 0;
  while (api.stats(jumpEnv).pending > 0 && jumpFrames < 20) {
    api.update(jumpEnv, cameraAt(0, 0, 150), true);
    jumpFrames += 1;
  }
  jump = api.stats(jumpEnv);
  ensure(jump.pending === 0, "the jump pack must finish");
  ensure(jumpFrames < 10, `the jump must settle quickly: ${jumpFrames} frames`);
  ensure(jump.drawn === jumpDrawn(), "drawn must match counts after the jump pack");
  ensure(jump.drawn < 8 * 500, "the window must still be a window after a jump");
  api.release(jumpEnv);
  ensure(jumpScene.items.length === 0, "the jump track must release cleanly");
  api.config.uploadBytesPerFrame = uploadBudget;

  api.release(env);
  ensure(scene.items.length === 0, "release must detach every mesh from the scene");
  ensure(api.stats(env) === null, "release must forget the track");
  api.release(smallEnv);
  ensure(smallScene.items.length === 0, "release must detach small tracks too");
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
  if (passed === tests.length) {
    console.log(`\nAll ${passed} tests passed.`);
  } else {
    console.log(`\n${passed} of ${tests.length} tests passed.`);
  }
})();
