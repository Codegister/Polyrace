#!/usr/bin/env node
/* 0.6.3 deploy smoke test.
 *
 * This runs after `npm run build` in the GitHub Pages workflow. It checks the
 * deployed files and the parts of the deploy we own: the API base, the official
 * v6 proxy and its verified-only leaderboard rule, and the page wiring for the
 * lag helpers and custom multiplayer. It deliberately does not run the old
 * 0.5.2 suite, which targets a different bundle.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { pathToFileURL } = require("url");

const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");

let failures = 0;

function must(condition, message) {
  if (!condition) throw new Error(message);
}

async function check(name, fn) {
  try {
    await fn();
    console.log(`✔ ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`✘ ${name}`);
    console.error(`  ${err.message || err}`);
  }
}

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function distFile(relativePath) {
  return path.join(dist, relativePath);
}

(async () => {
  await check("dist has the deploy files", () => {
    for (const file of [
      "index.html",
      "privacy.html",
      "terms.html",
      "main.bundle.js",
      "api-base.js",
    ]) {
      must(fs.existsSync(distFile(file)), `missing dist/${file}`);
    }
    must(
      !fs.existsSync(distFile("api-v6-client.js")),
      "the old v5 translation shim must not ship"
    );
  });

  await check("api-base.js loads before main.bundle.js", () => {
    const html = fs.readFileSync(distFile("index.html"), "utf8");
    const baseAt = html.indexOf('src="./api-base.js');
    const mainAt = html.indexOf('src="./main.bundle.js');
    must(baseAt >= 0, "dist/index.html does not load api-base.js");
    must(mainAt >= 0, "dist/index.html does not load main.bundle.js");
    must(baseAt < mainAt, "api-base.js must load before main.bundle.js");
  });

  await check("api-base.js maps static hosts to the official relay", () => {
    const source = read("api-base.js");
    const sandbox = {
      location: { hostname: "codegister.github.io" },
      console: { error() {} },
    };
    vm.runInNewContext(source, sandbox);
    const resolve = sandbox.__POLYTRACK_RESOLVE_API_BASE__;
    must(typeof resolve === "function", "resolve function is not exposed");
    const relay = resolve("codegister.github.io");
    must(
      /^https:\/\/[^/]+\/api\/$/.test(relay),
      `GitHub Pages must use the public relay, got ${relay}`
    );
    must(
      !/preview/i.test(relay),
      `the relay must be a published host, not a preview: ${relay}`
    );
    must(
      sandbox.__POLYTRACK_API_BASE__ === relay,
      "the loaded page must set the relay on GitHub Pages"
    );
    must(resolve("localhost") === "/api/", "localhost must use /api/");
    must(
      resolve("site-e4b041c1ac354d00b91adf711e469db5.freebuff.page") ===
        "/api/",
      "Freebuff hosts must use /api/"
    );
  });

  const v6 = await import(
    pathToFileURL(path.join(root, "worker", "api-v6.mjs")).href
  );

  await check("v6 reads target the official server, never the 0.5.2 backend", () => {
    const source = read("worker/api-v6.mjs");
    must(
      source.includes("https://vps.kodub.com"),
      "the official API origin is missing"
    );
    must(
      !source.includes("polytrack-backend") &&
        !source.includes("htmlunblockedgames"),
      "the v6 path must not fall back to the old backend"
    );
    must(v6.isV6Path("/v6/leaderboard"), "isV6Path does not accept /v6/");
    const query = new URLSearchParams(
      v6.officialQuery(
        "/v6/leaderboard",
        "?trackId=abc&onlyVerified=false&amount=20"
      )
    );
    must(query.get("onlyVerified") === "true", "onlyVerified must be forced on");
    must(query.get("version") === "0.6.3", "the official version is missing");
    must(query.get("trackId") === "abc", "trackId was not kept");
    const totw = new URLSearchParams(v6.officialQuery("/v6/trackOfTheWeek", ""));
    must(
      totw.get("version") === "0.6.3",
      "a Track of the Week read must name the official version"
    );
  });

  await check("only verified rows reach the game", () => {
    const payload = {
      total: 5,
      entries: [
        { id: 1, verifiedState: 0 },
        { id: 2, verifiedState: 1 },
        { id: 3, verifiedState: 2 },
        { id: 4, verifiedState: 3 },
        { id: 5, verifiedState: 4 },
        { id: 6 },
      ],
      userEntry: { id: 3, verifiedState: 2 },
    };
    const kept = v6.keepVerifiedEntries(payload);
    must(kept.entries.length === 1 && kept.entries[0].id === 2, "only state 1 may stay");
    must(kept.userEntry === null, "an unverified user entry must be dropped");
    must(
      v6.handleV6Request &&
        v6.officialQuery("/v6/leaderboardUserEntry", "?trackId=abc").includes(
          "onlyVerified=true"
        ),
      "the user-entry read must ask for verified runs too"
    );
  });

  await check("v6 requests forward the official origin and filter the reply", async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          total: 2,
          entries: [
            { id: 7, verifiedState: 1, frames: 22123 },
            { id: 8, verifiedState: 0, frames: 9 },
          ],
          userEntry: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };
    const result = await v6.handleV6Request({
      path: "/v6/leaderboard",
      search: "?trackId=abc&onlyVerified=false",
      method: "GET",
      bodyText: "",
      fetchImpl: fakeFetch,
    });
    must(result.status === 200 && result.json, "no JSON result");
    must(result.json.entries.length === 1, "an unverified row was served");
    const target = new URL(calls[0].url);
    must(
      target.origin === "https://vps.kodub.com",
      `wrong upstream: ${target.origin}`
    );
    must(target.searchParams.get("onlyVerified") === "true", "filter lost");
    must(
      calls[0].init.headers.origin === "https://app-polytrack.kodub.com",
      "the official origin header is missing"
    );
  });

  await check("a short upstream failure is retried for reads", async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      if (calls === 1) return new Response("busy", { status: 503 });
      return new Response(
        JSON.stringify({ total: 1, entries: [{ id: 9, verifiedState: 1 }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    };
    const result = await v6.handleV6Request({
      path: "/v6/leaderboard",
      search: "?trackId=abc",
      method: "GET",
      bodyText: "",
      fetchImpl: fakeFetch,
    });
    must(calls === 2, `expected one retry, got ${calls} calls`);
    must(result.status === 200 && result.json, "the retry did not recover");
  });

  await check("an upload is not retried", async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      return new Response("busy", { status: 503 });
    };
    const result = await v6.handleV6Request({
      path: "/v6/leaderboard",
      search: "",
      method: "POST",
      bodyText: "version=0.6.3",
      fetchImpl: fakeFetch,
    });
    must(calls === 1, `an upload ran ${calls} times`);
    must(result.status === 503, `upload status changed to ${result.status}`);
  });

  await check("v6 uploads pass through for official verification", async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url, init });
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const body = new URLSearchParams({
      version: "0.6.3",
      trackId: "abc",
      userToken: "t",
      nickname: "Racer",
      frames: "10",
      recording: "BBBB",
    }).toString();
    const result = await v6.handleV6Request({
      path: "/v6/leaderboard",
      search: "",
      method: "POST",
      bodyText: body,
      fetchImpl: fakeFetch,
    });
    must(result.status === 200, `upload failed: ${result.status}`);
    must(calls[0].init.method === "POST", "upload was not a POST");
    must(calls[0].init.body === body, "upload body changed");
    must(
      calls[0].init.headers["content-type"] ===
        "application/x-www-form-urlencoded",
      "upload content type changed"
    );
    const target = new URL(calls[0].url);
    must(
      !target.searchParams.has("onlyVerified"),
      "the read filter must not be added to an upload"
    );
    must(
      calls[0].init.headers.origin === "https://app-polytrack.kodub.com",
      "the upload is not attributed to the official server"
    );
  });

  await check("page loads the lag helpers and official multiplayer bridge", () => {
    const html = fs.readFileSync(distFile("index.html"), "utf8");
    const beforeMain = [
      "perf.js",
      "track-stream.js",
      "perf-ab.js",
      "replay-diag.js",
      "multiplayer/net/signaling.js",
      "multiplayer/transport-local.js",
      "multiplayer/official-signaling.js",
    ];
    const mainAt = html.indexOf('src="./main.bundle.js');
    must(mainAt >= 0, "main.bundle.js is missing from the page");
    for (const file of beforeMain) {
      must(fs.existsSync(distFile(file)), `missing dist/${file}`);
      const at = html.indexOf(`src="./${file}`);
      must(at >= 0, `page does not load ${file}`);
      must(at < mainAt, `${file} must load before main.bundle.js`);
    }
    for (const file of [
      "multiplayer/single-instance.js",
      "multiplayer/shim.js",
      "multiplayer/multiplayer.bundle.js",
      "multiplayer/ui.css",
    ]) {
      must(
        !html.includes(file),
        `the custom multiplayer file ${file} must not load`
      );
    }
  });

  await check("the page keeps the plain URL current with a service worker", () => {
    for (const file of ["sw.js", "sw-register.js"]) {
      must(fs.existsSync(distFile(file)), `missing dist/${file}`);
    }
    const html = fs.readFileSync(distFile("index.html"), "utf8");
    must(
      html.includes('src="./sw-register.js"'),
      "index.html does not register the service worker"
    );
    const sw = fs.readFileSync(distFile("sw.js"), "utf8");
    must(
      sw.includes('cache: "no-store"'),
      "the worker must bypass the page cache on navigation"
    );
    must(sw.includes("clients.claim"), "the worker must control the page after install");
  });

  await check("the pending/invalid toggle is hidden", () => {
    const html = fs.readFileSync(distFile("index.html"), "utf8");
    must(
      /#ui \.leaderboard-ui > \.button-wrapper > \.button\.only-verified\s*\{[^}]*display:\s*none/.test(
        html
      ),
      "index.html must hide the only-verified toggle"
    );
  });

  await check("the track panel can mix your own ghost with opponents", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    const count = (needle) => main.split(needle).length - 1;
    must(main.includes('n.textContent="Include my ghost"'), "the own-ghost switch is missing");
    must(
      main.includes('null!=b&&null!=b.recording&&(()=>{const e=document.createElement("label")'),
      "the switch must be hidden when the track has no local best"
    );
    must(
      main.includes('localStorage.getItem("polyrace-include-own-ghost")'),
      "the own-ghost switch is not remembered"
    );
    must(
      main.includes('includeOwnGhost="0"!==localStorage.getItem'),
      "the own-ghost switch must be on by default"
    );
    must(
      count("this.includeOwnGhost?makeOwnGhost():null") === 2,
      "Watch and Play must both use the own-ghost switch"
    );
    must(
      count(".concat(null!=o?[o]:[])") === 2,
      "Watch and Play must both add the local ghost"
    );
    must(
      count("e.filter((e=>!e.isSelf)).slice(0,9)") === 2,
      "a selected self row must not be shown twice"
    );
    must(
      main.includes("setSelectionLimit(this.includeOwnGhost?9:10)"),
      "the initial ghost limit must include your ghost"
    );
    must(
      main.includes("setSelectionLimit(t.checked?9:10)"),
      "the ghost limit must follow the switch"
    );
    must(main.includes("d.dataset.recordingId=l"), "selected rows need their id");
    must(main.includes("setSelectionLimit(e)"), "the leaderboard cannot trim to 10");
    must(
      main.includes("name:e.settings.nickname+(e.settings.isSelf?\" (You)\":\"\"),replay:e.replay"),
      "the graph must still receive every ghost and mark yours"
    );
    must(main.includes('c.className="check"'), "the own-ghost switch needs a themed check mark");
    must(
      count('[(0,R.gn)(this,rg,"f")].settings.nickname+((0,R.gn)(this,sg,"f")[(0,R.gn)(this,rg,"f")].settings.isSelf?" (You)":"")') === 2,
      "the Watch timer must mark your ghost in both name updates"
    );
    const html = fs.readFileSync(distFile("index.html"), "utf8");
    must(
      /#ui \.track-info-ui > \.side-panel > \.include-own-ghost\s*\{[^}]*background-color:\s*var\(--button-color\)/.test(
        html
      ),
      "the own-ghost switch must use the game button theme"
    );
    must(
      /#ui \.track-info-ui > \.side-panel > \.include-own-ghost > \.check\s*\{/.test(html),
      "the own-ghost switch must have a themed check mark"
    );
    must(
      /#ui \.track-info-ui > \.side-panel > \.include-own-ghost > input\s*\{[^}]*opacity:\s*0/.test(
        html
      ),
      "the native checkbox must be hidden behind the themed check mark"
    );
    must(
      /#ui \.track-info-ui > \.side-panel > \.include-own-ghost\s*\{/.test(html),
      "index.html must style the own-ghost switch"
    );
    must(
      /#ui \.track-info-ui > \.side-panel > \.include-own-ghost\s*\{[^}]*pointer-events:\s*auto/.test(
        html
      ),
      "the own-ghost switch must accept clicks"
    );
  });

  await check("deployed bundles parse after the 0.6.3 patches", () => {
    for (const file of ["main.bundle.js", "simulation_worker.bundle.js"]) {
      const source = fs.readFileSync(distFile(file), "utf8");
      try {
        new vm.Script(source, { filename: file });
      } catch (err) {
        throw new Error(`${file} does not parse: ${err.message}`);
      }
    }
  });

  await check("0.6.3 bundles carry the lag patches", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    must(main.includes("keyframeStep"), "replay keyframe buffer is missing");
    must(main.includes("PolyTrackTrack.register"), "track stream hook is missing");
    must(main.includes("PolyTrackTrack.release"), "track stream release hook is missing");
    must(
      main.includes("clear(){window.PolyTrackTrack&&window.PolyTrackTrack.release("),
      "the track stream release must run on a full track clear"
    );
    must(
      main.includes("window.PolyTrackTrack&&window.PolyTrackTrack.removeMesh&&window.PolyTrackTrack.removeMesh("),
      "the incremental track mesh removal hook is missing"
    );
    must(
      !main.includes("refreshMeshes(){window.PolyTrackTrack&&window.PolyTrackTrack.release("),
      "refreshMeshes must not release unchanged track groups"
    );
        must(
      main.includes("ghostStateBytes"),
      "replay diagnostic helper is missing"
    );
    must(
      main.includes("if(null!=this.__polyTrackSaveString)return this.__polyTrackSaveString"),
      "the compressed track cache is missing"
    );
    must(
      main.split("this.__polyTrackSaveString=null").length - 1 === 3,
      "the compressed track cache must be dropped when the track changes"
    );
    must(
      !main.includes("__PolyTrackRecording"),
      "the always-on recording hook must not ship"
    );
    must(
      main.includes('location.search.includes("replaytest")') &&
        main.includes("__PolyTrackReplayBuffer"),
      "the replay test hook must stay behind ?replaytest=1"
    );
    must(
      main.includes("loadedFrames>=lastFrame"),
      "ghost play must not end on a short worker delay"
    );
    const worker = fs.readFileSync(
      distFile("simulation_worker.bundle.js"),
      "utf8"
    );
    must(
      worker.includes("(15&t.frames)===0"),
      "worker keyframe sampling is missing"
    );
    must(
      main.includes("PolyTrackOfficialSignaling.hostWebSocket") &&
        main.includes("PolyTrackOfficialSignaling.joinWebSocket"),
      "official multiplayer signaling bridge is missing"
    );
  });

  await check("iOS keeps the full desktop renderer quality", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    must(
      main.includes(
        'const cv=document.createElement("canvas");cv.width=2048,cv.height=2048;'
      ),
      "the paint texture must stay 2048x2048 on every device"
    );
    must(
      main.includes("antialias:t?.getSettingBoolean(O.A.Antialiasing)??!0"),
      "the renderer must ask for anti-aliasing on every device"
    );
    must(
      main.includes("B=function(e){switch(e){case 5:return 8192;"),
      "shadow maps must keep the full setting on every device"
    );
    for (const marker of [
      "PolyTrackIOSMemory",
      "PolyTrackIOSRender",
      "patternPx",
      "carTextureSize",
      "maxShadowQuality",
    ]) {
      must(!main.includes(marker), `${marker} must not ship`);
    }
    must(
      !read("index.html").includes("ios-memory.js") &&
        !read("index.html").includes("ios-render.js"),
      "the page must not load an iOS quality mode"
    );
    must(
      !fs.existsSync(path.join(__dirname, "..", "ios-render.js")),
      "the iOS renderer flag file must be gone"
    );
    const perf = read("perf.js");
    must(
      !perf.includes("PolyTrackIOSMemory") &&
        !perf.includes("lowMemory") &&
        !perf.includes("IOS_MAX_STEPS"),
      "the render scale governor must keep the device's own ratio on iOS"
    );
  });

  await check("iPad frees preview cars and the paint canvas, and keeps one spare texture", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    must(
      main.includes(
        "tex.onUpdate=function(t){try{const m=window.PolyTrackCarMemory;"
      ) &&
        main.includes("m.releaseCanvas&&t.image&&(t.image.width=0,t.image.height=0"),
      "the paint canvas must be released after upload"
    );
    const mem = read("car-memory.js");
    must(
      !mem.includes("maxFree") && main.includes("maxFree:1"),
      "iPad must keep the one spare paint texture for a quick reset"
    );
    must(
      mem.includes('ui.querySelector(".customization-ui")') &&
        mem.includes('ui.querySelector(".menu-ui")') &&
        mem.includes("global.__cars"),
      "the preview cars must be freed by UI state, not by language text"
    );
    must(
      mem.includes("proto.__polyTrackPrune") &&
        mem.includes("list.indexOf(this)") &&
        mem.includes("list.splice(at, 1)"),
      "a disposed car must leave the game's __cars list"
    );
    const page = read("index.html");
    must(
      page.includes('src="./car-memory.js') &&
        page.indexOf('src="./car-memory.js') <
          page.indexOf('src="./main.bundle.js'),
      "car-memory.js must load before the game"
    );
    must(
      read("scripts/build-site.js").includes('"car-memory.js"'),
      "car-memory.js must ship to Pages"
    );
    must(
      main.includes(
        'const cv=document.createElement("canvas");cv.width=2048,cv.height=2048;'
      ),
      "the paint texture must stay 2048x2048"
    );
  });

  await check("iPad caps the game loop at 30 fps by default without changing quality", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    must(
      main.includes("window.PolyTrackFrameCap") &&
        main.includes(
          'setAnimationLoop(e){const cap=window.PolyTrackFrameCap;if(cap&&cap.wrap)e=cap.wrap(e);'
        ),
      "the game loop must ask car-memory.js for the 60 fps gate"
    );
    const mem = read("car-memory.js");
    must(
      mem.includes("PolyTrackFrameCap") &&
        mem.includes("wrap: function (callback)"),
      "car-memory.js must define the frame cap"
    );
    must(
      mem.includes("CAP_SLACK_MS = 2") &&
        mem.includes("var targetFps = 30") &&
        mem.includes("targetFps: targetFps"),
      "the cap must default to 30 fps with display jitter slack"
    );
    const sandbox = {
      navigator: {
        userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)",
        platform: "iPad",
        maxTouchPoints: 5,
      },
      document: { querySelector() { return null; } },
      setInterval() { return 0; },
      clearInterval() {},
      performance: { now() { return 0; } },
      WeakSet,
    };
    sandbox.window = sandbox;
    vm.runInNewContext(mem, sandbox);
    const cap = sandbox.PolyTrackFrameCap;
    must(cap && typeof cap.wrap === "function", "the cap is not exposed");
    must(cap.targetFps === 30, "the iPad default must be 30 fps");
    must(cap.wrap(null) === null, "a null loop must pass through");
    const thirty = [];
    const run30 = cap.wrap((t) => thirty.push(t));
    for (const t of [0, 16.67, 33.34, 50.01, 66.68]) run30(t);
    must(
      thirty.length === 3 && thirty[1] === 33.34 && thirty[2] === 66.68,
      `30 fps must run 3 frames in 66.68 ms, got ${thirty.join(",")}`
    );
    must(cap.setFps(60) === 60, "60 fps must stay available");
    const sixty = [];
    const run60 = cap.wrap((t) => sixty.push(t));
    for (const t of [0, 16.67, 33.34, 50.01]) run60(t);
    must(sixty.length === 4, `60 Hz ran ${sixty.length}/4 frames`);
    const oneTwenty = [];
    const run120 = cap.wrap((t) => oneTwenty.push(t));
    for (const t of [0, 8.33, 16.67, 25, 33.34]) run120(t);
    must(
      oneTwenty.length === 3 &&
        oneTwenty[1] === 16.67 &&
        oneTwenty[2] === 33.34,
      `120 Hz must run 3 frames at 60 fps, got ${oneTwenty.join(",")}`
    );
    must(cap.setFps(30) === 30, "the 30 fps default must be selectable");
    must(cap.setFps(45) === 30, "unsupported frame rates must be ignored");
  });

  await check("the track selection remembers the community version group", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    must(
      main.includes('selected_community_track_group'),
      "the community group storage key is missing"
    );
    must(
      main.includes("saveCommunityTrackGroup") &&
        main.includes("loadCommunityTrackGroup"),
      "the community group save/load methods are missing"
    );
    must(
      main.includes("savedGroup") &&
        main.includes('loadCommunityTrackGroup()'),
      "the track selection does not restore the saved community group"
    );
  });

  await check("the car texture pool reuses a reset but stays bounded", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    must(
      main.includes(
        'const cv=document.createElement("canvas");cv.width=2048,cv.height=2048;'
      ),
      "each car must build the 2048x2048 pattern texture it asks for"
    );
    must(
      main.includes("window.PolyTrackCarTexturePool") &&
        main.includes("maxFree:1"),
      "the pattern texture pool must be capped at one unused texture so the garage cannot fill it"
    );
    must(
      main.includes("tex.dispose=function(){carTexRelease") &&
        main.includes("oldest.realDispose.call(oldest.texture)"),
      "the pool must free textures that no car holds"
    );
    must(
      !main.includes("PolyTrackStripeTextures") &&
        !main.includes("stripeTextureCache"),
      "the old unbounded cache must not come back; it killed the iOS tab"
    );
    must(
      main.includes('(0,l.gn)(this,Se,"f").dispose()'),
      "a car must dispose its pattern texture so the pool can free it"
    );
  });

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log("\nAll 0.6.3 deploy checks passed.");
  }
})();
