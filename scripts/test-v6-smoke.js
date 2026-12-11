#!/usr/bin/env node
/* Small 0.6.3 deploy smoke test.
 *
 * This runs after `npm run build` in the GitHub Pages workflow. It checks the
 * deployed files and the parts of the deploy we own: the static API base, the
 * v6-to-v5 translation, and the page wiring for the lag helpers and custom
 * multiplayer. It deliberately does not run the old 0.5.2 suite, which targets
 * a different bundle.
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
      "api-v6.mjs",
      "api-v6-client.js",
    ]) {
      must(fs.existsSync(distFile(file)), `missing dist/${file}`);
    }
  });

  await check("api-base.js loads before main.bundle.js", () => {
    const html = fs.readFileSync(distFile("index.html"), "utf8");
    const baseAt = html.indexOf('src="./api-base.js');
    const mainAt = html.indexOf('src="./main.bundle.js');
    must(baseAt >= 0, "dist/index.html does not load api-base.js");
    must(mainAt >= 0, "dist/index.html does not load main.bundle.js");
    must(baseAt < mainAt, "api-base.js must load before main.bundle.js");
  });

  await check("api-base.js maps static hosts to the shim", () => {
    const source = read("api-base.js");
    const sandbox = {
      location: { hostname: "htmlunblockedgames.github.io" },
      console: { error() {} },
    };
    vm.runInNewContext(source, sandbox);
    const resolve = sandbox.__POLYTRACK_RESOLVE_API_BASE__;
    must(typeof resolve === "function", "resolve function is not exposed");
    must(
      resolve("htmlunblockedgames.github.io") === "./api/",
      "GitHub Pages must use ./api/ and the shim"
    );
    must(
      sandbox.__POLYTRACK_API_BASE__ === "./api/",
      "the loaded page must set ./api/ on GitHub Pages"
    );
    must(
      sandbox.__POLYTRACK_STATIC_HOST__ === true,
      "the shim flag must be on for GitHub Pages"
    );
    must(resolve("localhost") === "/api/", "localhost must use /api/");
    must(
      resolve("site-e4b041c1ac354d00b91adf711e469db5.freebuff.page") ===
        "/api/",
      "Freebuff hosts must use /api/"
    );
  });

  const v6 = await import(pathToFileURL(path.join(root, "api-v6.mjs")).href);

  await check("api-v6.mjs translates v6 leaderboard reads", () => {
    must(v6.isV6Path("/v6/leaderboard"), "isV6Path does not accept /v6/");
    const out = v6.translateV6Request(
      "/v6/leaderboard",
      "?trackId=abc&onlyVerified=true",
      "GET",
      ""
    );
    must(out.path === "/leaderboard", `wrong path: ${out.path}`);
    const params = new URLSearchParams(out.search || "");
    must(params.get("version") === "0.5.2", "missing v5 version");
    must(
      params.get("onlyVerified") === "false",
      "onlyVerified must be forced off for the old backend"
    );
    must(params.get("trackId") === "abc", "trackId was not kept");
  });

  await check("api-v6.mjs translates v6 leaderboard uploads", () => {
    const body = new URLSearchParams({
      trackId: "abc",
      userToken: "token",
      nickname: "Racer",
      carStyle: "AAAA",
      frames: "10",
      recording: "BBBB",
    }).toString();
    const out = v6.translateV6Request(
      "/v6/leaderboard",
      "",
      "POST",
      body
    );
    must(out.path === "/leaderboard", `wrong path: ${out.path}`);
    const params = new URLSearchParams(out.body || "");
    must(params.get("version") === "0.5.2", "missing v5 version");
    must(params.get("name") === "Racer", "nickname was not renamed to name");
    must(
      params.get("carColors") === v6.DEFAULT_CAR_COLORS,
      "carStyle was not replaced with carColors"
    );
    must(!params.has("nickname"), "nickname must not reach the old backend");
    must(!params.has("carStyle"), "carStyle must not reach the old backend");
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
      must(
        fs.existsSync(distFile(file)),
        `missing dist/${file}`
      );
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

  await check("0.6.3 bundles carry the lag patches", () => {
    const main = fs.readFileSync(distFile("main.bundle.js"), "utf8");
    must(main.includes("keyframeStep"), "replay keyframe buffer is missing");
    must(main.includes("PolyTrackTrack.register"), "track stream hook is missing");
    must(main.includes("PolyTrackTrack.release"), "track stream release hook is missing");
    must(main.includes("ghostStateBytes"), "replay diagnostic helper is missing");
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
    for (const [name, source] of [
      ["main.bundle.js", main],
      ["simulation_worker.bundle.js", worker],
    ]) {
      let parses = true;
      try {
        new vm.Script(source);
      } catch (err) {
        parses = false;
      }
      must(parses, `${name} must parse as JavaScript`);
    }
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

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log("\nAll 0.6.3 deploy checks passed.");
  }
})();
