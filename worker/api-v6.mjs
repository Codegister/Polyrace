/* PolyTrack 0.6.3 official API client.
 *
 * The 0.6.3 game talks to the official server at vps.kodub.com, not to the
 * 0.5.2 backend the mirror used before. That matters for the leaderboard: the
 * official server replays a submitted recording and sets verifiedState to 1
 * only when the replay actually crosses the finish. The 0.5.2 backend has no
 * verification data, so it cannot tell a finished run from a forged time.
 *
 * This module forwards v6 requests to the official API and:
 *   - forces `onlyVerified=true` on every leaderboard read,
 *   - drops any row that still comes back without verifiedState 1,
 *   - passes uploads through so the official verifier can judge them.
 *
 * It is plain ESM with no dependencies so the Cloudflare Worker, the Node dev
 * proxy and tests can all use it.
 */

export const V6_PREFIX = "/v6/";
export const V6_VERSION = "0.6.3";
export const OFFICIAL_API_ORIGIN = "https://vps.kodub.com";
/* The official server answers only requests that claim this origin. */
export const OFFICIAL_ORIGIN = "https://app-polytrack.kodub.com";
export const VERIFIED_STATE = 1;

const READ_PATHS = new Set([
  "/v6/leaderboard",
  "/v6/leaderboardUserEntry",
  "/v6/recordings",
  "/v6/user",
  "/v6/trackOfTheWeek",
  "/v6/iceServers",
]);

const WRITE_PATHS = new Set([
  "/v6/leaderboard",
  "/v6/user",
  "/v6/verifyRecordings",
]);

export function isV6Path(path) {
  return typeof path === "string" && path.startsWith(V6_PREFIX);
}

/* Track of the Week serves its track file and images from the official server.
 * Those paths are not in READ_PATHS (they carry a hash, not a fixed name),
 * so they are matched by prefix instead. */
export function isTrackOfTheWeekAsset(path) {
  return (
    typeof path === "string" &&
    (path.startsWith("/v6/trackOfTheWeek/track/") ||
      path.startsWith("/v6/trackOfTheWeek/image/"))
  );
}

function isLeaderboardRead(path) {
  return path === "/v6/leaderboard" || path === "/v6/leaderboardUserEntry";
}

/* Build the upstream query. A leaderboard GET always asks for verified runs,
 * whatever the client sent, so pending and invalid rows can never appear.
 * An upload keeps its own query: the verified filter is a read rule only. */
export function officialQuery(path, search, method) {
  const params = new URLSearchParams(search || "");
  if (method !== "POST") {
    /* The official server answers a request without the version with an old
     * default track, so every read must name the version, not only the
     * leaderboard. */
    params.set("version", V6_VERSION);
  }
  if (method !== "POST" && isLeaderboardRead(path)) {
    params.set("onlyVerified", "true");
  }
  const query = params.toString();
  return query ? "?" + query : "";
}

/* Keep only entries the official server marked as verified. A row that does
 * not carry the field at all is not proof of a finish, so it is dropped too. */
export function keepVerifiedEntries(payload) {
  if (payload === null || typeof payload !== "object") return payload;
  if (!Array.isArray(payload.entries)) return payload;
  const kept = payload.entries.filter(
    (entry) => entry && entry.verifiedState === VERIFIED_STATE
  );
  const result = { ...payload, entries: kept };
  const userEntry = payload.userEntry;
  if (
    userEntry &&
    typeof userEntry === "object" &&
    "verifiedState" in userEntry &&
    userEntry.verifiedState !== VERIFIED_STATE
  ) {
    result.userEntry = null;
  }
  return result;
}

function keepVerifiedUserEntry(entry) {
  if (!entry || typeof entry !== "object") return entry;
  if ("verifiedState" in entry && entry.verifiedState !== VERIFIED_STATE) return null;
  return entry;
}

/* Run a v6 request against the official API. Returns { status, json } or
 * { status, text, contentType }. `fetchImpl` is the platform fetch; `apiOrigin`
 * exists for tests. */
export async function handleV6Request({
  path,
  search,
  method,
  bodyText,
  apiOrigin = OFFICIAL_API_ORIGIN,
  fetchImpl = fetch,
  relayBase = null,
}) {
  const read = method === "GET" || method === "HEAD";
  if (!isV6Path(path)) return { status: 404, text: "Not Found" };
  if (read && !READ_PATHS.has(path)) return { status: 404, text: "Not Found" };
  if (method === "POST" && !WRITE_PATHS.has(path)) {
    return { status: 404, text: "Not Found" };
  }
  if (!read && method !== "POST") {
    return { status: 405, text: "Method Not Allowed" };
  }

  const headers = {
    origin: OFFICIAL_ORIGIN,
    referer: OFFICIAL_ORIGIN + "/",
    accept: "application/json, text/plain, */*",
  };
  const init = { method, headers, redirect: "follow" };
  if (method === "POST") {
    headers["content-type"] = "application/x-www-form-urlencoded";
    init.body = bodyText || "";
  }
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    init.signal = AbortSignal.timeout(15000);
  }

  const target = apiOrigin + path + officialQuery(path, search, method);
  async function attempt() {
    try {
      return await fetchImpl(target, init);
    } catch {
      return null;
    }
  }

  let upstream = await attempt();
  /* One retry keeps a short official hiccup from reaching the game as
   * "Failed to load leaderboard". Uploads are never repeated here. */
  if (read && (!upstream || upstream.status >= 500)) upstream = await attempt();
  if (!upstream) return { status: 502, text: "Upstream unavailable" };

  const text = await upstream.text();
  if (upstream.ok && text) {
    try {
      const parsed = JSON.parse(text);
      if (path === "/v6/leaderboard") {
        return { status: upstream.status, json: keepVerifiedEntries(parsed) };
      }
      if (path === "/v6/leaderboardUserEntry") {
        return { status: upstream.status, json: keepVerifiedUserEntry(parsed) };
      }
      if (path === "/v6/trackOfTheWeek" && relayBase) {
        const base = String(relayBase).replace(/\/$/, "");
        const current = parsed && parsed.current;
        if (current && typeof current === "object") {
          for (const field of ["thumbnailUrl", "coverUrl", "trackUrl"]) {
            const value = current[field];
            if (typeof value === "string") {
              current[field] = value.replace(
                "https://vps.kodub.com",
                base + "/api"
              );
            }
          }
        }
        return { status: upstream.status, json: parsed };
      }
      return { status: upstream.status, json: parsed };
    } catch {
      // Fall through with the raw body; the client reports a server error.
    }
  }

  return {
    status: upstream.status,
    text,
    contentType: upstream.headers.get("content-type") || "text/plain; charset=utf-8",
  };
}
