#!/usr/bin/env node
const fs = require("fs");
const path = require("path");

const repoRoot = path.resolve(__dirname, "..");
const bundlePath = path.join(repoRoot, "main.bundle.js");

function collectTrackFiles(relativeDir) {
  const dirPath = path.join(repoRoot, relativeDir);
  if (!fs.existsSync(dirPath)) {
    throw new Error(`Directory not found: ${relativeDir}`);
  }
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".track"))
    .map((entry) => entry.name)
    .sort();
}

function formatArray(list) {
  return `[${list.map((item) => `"${item}"`).join(", ")}]`;
}

function replaceArray(bundle, identifier, arrayString) {
  const regex = new RegExp(
    `${identifier}\\s*=\\s*\\[(?:[\\s\\S]*?)\\]`
  );
  // The 0.6.3 bundle carries its track list itself and has no fallback
  // arrays; only tracks.json is generated for it.
  if (!regex.test(bundle)) return null;
  return bundle.replace(regex, `${identifier} = ${arrayString}`);
}

function main() {
  const officialTracks = collectTrackFiles(path.join("tracks", "official"));
  const communityTracks = collectTrackFiles(path.join("tracks", "community"));

  if (officialTracks.length === 0 || communityTracks.length === 0) {
    throw new Error("Both official and community track folders must contain at least one .track file.");
  }

  const officialString = formatArray(officialTracks);
  const communityString = formatArray(communityTracks);

  let bundle = fs.readFileSync(bundlePath, "utf8");
  let updated = false;
  for (const [identifier, arrayString] of [
    ["officialTrackFallbacks", officialString],
    ["communityTrackFallbacks", communityString],
  ]) {
    const next = replaceArray(bundle, identifier, arrayString);
    if (next === null) {
      console.log(`  ${identifier} is not in this bundle; skipped`);
      continue;
    }
    bundle = next;
    updated = true;
    console.log(`  ${identifier} = ${arrayString}`);
  }
  if (updated) fs.writeFileSync(bundlePath, bundle);
  else console.log("Updated fallback arrays: none (0.6.3 bundle)");

  // The multiplayer host dialog needs the same list; static hosts have no
  // directory listings, so publish it as JSON alongside the game.
  const trackListPath = path.join(repoRoot, "multiplayer", "tracks.json");
  fs.writeFileSync(
    trackListPath,
    `${JSON.stringify({ official: officialTracks, community: communityTracks }, null, 2)}\n`
  );
  console.log(`  multiplayer/tracks.json (${officialTracks.length + communityTracks.length} tracks)`);
}

try {
  main();
} catch (err) {
  console.error(err.message || err);
  process.exit(1);
}
