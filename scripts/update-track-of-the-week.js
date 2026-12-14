#!/usr/bin/env node
/* Archive the official PolyTrack "Track of the Week" into this mirror's
 * community tracks.
 *
 * The official server rotates the Track of the Week on a fixed schedule. When a
 * track leaves that slot it is no longer reachable through /v6/trackOfTheWeek,
 * so its records would be dropped by the game's cleanUpRecords() pass (a track
 * that is neither official, community nor custom and is not the saved TOTW id
 * has all of its records deleted). Mirroring the expired track into
 * tracks/community/ and into the bundle's community track list keeps it
 * playable and its records intact.
 *
 * Run manually or from the weekly GitHub Actions workflow:
 *   node scripts/update-track-of-the-week.js
 */

const fs = require("fs");
const path = require("path");

const repoRoot = path.resolve(__dirname, "..");
const bundlePath = path.join(repoRoot, "main.bundle.js");
const communityDir = path.join(repoRoot, "tracks", "community");
const thumbDir = path.join(communityDir, "thumbnails");
const statePath = path.join(repoRoot, "tracks", "track-of-the-week.json");

const TOTW_URL = "https://vps.kodub.com/v6/trackOfTheWeek?version=0.6.3";
const OFFICIAL_ORIGIN = "https://app-polytrack.kodub.com";

const ENV_NAMES = ["Summer", "Winter", "Desert"];

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

function jsString(value) {
  return JSON.stringify(String(value == null ? "" : value));
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { current: null, archived: [] };
  }
}

function saveState(state) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      origin: OFFICIAL_ORIGIN,
      referer: OFFICIAL_ORIGIN + "/",
      accept: "application/json",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function download(url, dest) {
  const res = await fetch(url, {
    headers: { origin: OFFICIAL_ORIGIN, referer: OFFICIAL_ORIGIN + "/" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.length;
}

function currentEntryAlreadyInBundle(bundle, trackId) {
  return bundle.includes(`id:${jsString(trackId)}`) || bundle.includes(`id:"${trackId}"`);
}

function insertCommunityEntry(bundle, entry) {
  const needle = "].map((e=>({id:e.id,group:e.group,trackMetadata:e.trackMetadata";
  const idx = bundle.indexOf(needle);
  if (idx === -1) throw new Error("Could not find the community track array in main.bundle.js");
  // Insert the new object before the closing bracket.
  const insert = "," + entry;
  return bundle.slice(0, idx) + insert + bundle.slice(idx);
}

async function main() {
  ensureDir(communityDir);
  ensureDir(thumbDir);

  console.log("Fetching Track of the Week...");
  const data = await fetchJson(TOTW_URL);
  if (!data || !data.current) {
    console.log("No current Track of the Week; nothing to do.");
    return;
  }
  const c = data.current;
  const trackId = c.trackId;
  const name = c.name;
  const author = c.author;
  const lastModified = c.lastModified;
  const environment = Number.isSafeInteger(c.environment) ? c.environment : 0;
  const envName = ENV_NAMES[environment] || ENV_NAMES[0];

  console.log(`Current TOTW: ${name} (${trackId})`);

  const state = loadState();
  const alreadyArchived = Array.isArray(state.archived) && state.archived.includes(trackId);

  const baseName = `totw_${String(trackId).slice(0, 12)}`;
  const trackFile = `${baseName}.track`;
  const thumbFile = `${baseName}.webp`;
  const trackPath = path.join(communityDir, trackFile);
  const thumbPath = path.join(thumbDir, thumbFile);
  const trackUrl = `tracks/community/${trackFile}`;
  const thumbUrl = `tracks/community/thumbnails/${thumbFile}`;

  // Download the track file if missing.
  if (!fs.existsSync(trackPath)) {
    const tUrl = c.trackUrl + (c.trackUrl.includes("?") ? "" : "?version=0.6.3");
    const n = await download(tUrl, trackPath);
    console.log(`  downloaded track -> ${trackPath} (${n} bytes)`);
  } else {
    console.log(`  track already present: ${trackPath}`);
  }

  // Download the thumbnail if missing.
  if (!fs.existsSync(thumbPath)) {
    const iUrl = c.thumbnailUrl + (c.thumbnailUrl.includes("?") ? "" : "?version=0.6.3");
    const n = await download(iUrl, thumbPath);
    console.log(`  downloaded thumbnail -> ${thumbPath} (${n} bytes)`);
  } else {
    console.log(`  thumbnail already present: ${thumbPath}`);
  }

  let bundle = fs.readFileSync(bundlePath, "utf8");
  if (!currentEntryAlreadyInBundle(bundle, trackId) && !alreadyArchived) {
    const entry =
      `{id:${jsString(trackId)},group:"0.6.3",trackMetadata:{name:${jsString(name)},author:${jsString(author)},lastModified:${lastModified ? `new Date(${jsString(lastModified)})` : "null"}},environment:Cl.A.${envName},trackUrl:${jsString(trackUrl)},thumbnail:${jsString(thumbUrl)}}`;
    bundle = insertCommunityEntry(bundle, entry);
    fs.writeFileSync(bundlePath, bundle);
    console.log("  added entry to main.bundle.js community track list");
  } else {
    console.log("  track already registered in bundle; skipping insertion");
  }

  if (!Array.isArray(state.archived)) state.archived = [];
  if (!state.archived.includes(trackId)) state.archived.push(trackId);
  state.current = trackId;
  saveState(state);
  console.log(`  state saved to ${statePath}`);
  console.log("Done.");
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
