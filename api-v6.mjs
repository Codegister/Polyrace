/* PolyTrack 0.6.3 API compatibility layer.
 *
 * The mirror's backend speaks the 0.5.2 API. The 0.6.3 client speaks `/v6/`
 * with a different JSON shape (nickname/carStyle instead of name/carColors,
 * ISO dates, verifiedState, countryCode). This module translates a v6 request
 * into the v5 request the backend understands and translates the v5 response
 * back into the shape the 0.6.3 client validates.
 *
 * It is plain ESM with no dependencies so the Cloudflare Worker, the Node dev
 * proxy and tests can all use it.
 */

export const V6_PREFIX = "/v6/";
export const V5_VERSION = "0.5.2";

/* The 0.5.2 backend stores car colours as 24 hex characters. The v6 carStyle
 * is a base64 16-byte blob; the old backend has no field for it, so uploads
 * get a neutral colour and reads get an empty carStyle (the client falls back
 * to its default car). */
export const DEFAULT_CAR_COLORS = "555555555555555555555555";

/* The official client asks the server for ICE servers before it builds the
 * peer connection. A public STUN server is enough for most home networks. */
export const DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  {
    urls: "turn:openrelay.metered.ca:80",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turn:openrelay.metered.ca:443",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
  {
    urls: "turns:openrelay.metered.ca:443",
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

export function isV6Path(path) {
  return typeof path === "string" && path.startsWith(V6_PREFIX);
}

function searchParams(search) {
  return new URLSearchParams(search || "");
}

function withVersion(params, version) {
  params.set("version", version);
  return params;
}

/* Responses that the mirror answers itself, without the old backend. */
export function localV6Response(path, method) {
  if (path === "/v6/trackOfTheWeek" && method === "GET") {
    return { status: 200, json: trackOfTheWeekPayload() };
  }
  if (path === "/v6/iceServers" && method === "GET") {
    return { status: 200, json: DEFAULT_ICE_SERVERS };
  }
  if (path === "/v6/verifyRecordings" && method === "POST") {
    return { status: 403, text: "User is not a verifier" };
  }
  return null;
}

/* A real bundled track keeps the Track of the Week panel useful. The client
 * accepts any trackId string and loads the track from trackUrl, so the ID does
 * not have to match the track's computed hash. */
function trackOfTheWeekPayload() {
  return {
    serverTime: new Date().toISOString(),
    current: {
      // The real Summer 1 track ID, so the TOTW leaderboard matches the
      // official Summer 1 leaderboard.
      trackId: "5803f9e963625804e3de3246d043dc7dde847aa32e991f7f7326b0453f1fa038",
      name: "Summer 1",
      author: "PolyTrack",
      lastModified: null,
      environment: 0,
      thumbnailUrl: "images/official_tracks.jpg",
      coverUrl: null,
      trackUrl: "tracks/official/summer1.track",
      endTime: "2027-01-01T00:00:00.000Z",
    },
  };
}

/* Translate a v6 request into the v5 request the backend serves.
 * Returns { path, search, body, extract } or { status, text } on failure. */
export function translateV6Request(path, search, method, bodyText) {
  const params = searchParams(search);

  if (method === "GET" || method === "HEAD") {
    if (path === "/v6/leaderboard") {
      withVersion(params, V5_VERSION);
      // The old backend has no verification data. Asking for verified-only
      // rows would hide every run, including the player's own uploads.
      params.set("onlyVerified", "false");
      return { path: "/leaderboard", search: "?" + params.toString() };
    }
    if (path === "/v6/leaderboardUserEntry") {
      withVersion(params, V5_VERSION);
      params.set("onlyVerified", "false");
      return {
        path: "/leaderboard",
        search: "?" + params.toString(),
        extract: "userEntry",
      };
    }
    if (path === "/v6/user") {
      withVersion(params, V5_VERSION);
      return { path: "/user", search: "?" + params.toString() };
    }
    if (path === "/v6/recordings") {
      withVersion(params, V5_VERSION);
      const ids = params.get("ids");
      params.delete("ids");
      if (ids !== null) params.set("recordingIds", ids);
      return { path: "/recordings", search: "?" + params.toString() };
    }
    return { status: 404, text: "Not Found" };
  }

  if (method === "POST") {
    const body = new URLSearchParams(bodyText || "");
    if (path === "/v6/leaderboard") {
      withVersion(body, V5_VERSION);
      const nickname = body.get("nickname");
      body.delete("nickname");
      body.delete("countryCode");
      body.delete("carStyle");
      if (nickname !== null) body.set("name", nickname);
      body.set("carColors", DEFAULT_CAR_COLORS);
      return { path: "/leaderboard", body: body.toString() };
    }
    if (path === "/v6/user") {
      withVersion(body, V5_VERSION);
      const nickname = body.get("nickname");
      body.delete("nickname");
      body.delete("countryCode");
      body.delete("carStyle");
      if (nickname !== null) body.set("name", nickname);
      body.set("carColors", DEFAULT_CAR_COLORS);
      return { path: "/user", body: body.toString() };
    }
    return { status: 404, text: "Not Found" };
  }

  return { status: 405, text: "Method Not Allowed" };
}

/* Translate a v5 response into the v6 JSON the 0.6.3 client validates. */
export function translateV6Response(path, method, json) {
  if (method === "GET" || method === "HEAD") {
    if (path === "/v6/leaderboard") {
      if (json === null || typeof json !== "object") return json;
      const entries = Array.isArray(json.entries) ? json.entries : [];
      return {
        total: typeof json.total === "number" ? json.total : entries.length,
        entries: entries.map((entry) => ({
          id: entry.id,
          userId: entry.userId,
          nickname: entry.nickname ?? entry.name ?? "Anonymous",
          frames: entry.frames,
          time: new Date().toISOString(),
          carStyle: "",
          verifiedState:
            typeof entry.verifiedState === "number" ? entry.verifiedState : 0,
          countryCode: entry.countryCode ?? null,
        })),
        userEntry: json.userEntry ?? null,
      };
    }
    if (path === "/v6/user") {
      if (json === null || typeof json !== "object") return null;
      return {
        nickname: json.nickname ?? json.name ?? "Anonymous",
        countryCode: json.countryCode ?? null,
        carStyle: "",
        isVerifier: Boolean(json.isVerifier),
      };
    }
    if (path === "/v6/recordings") {
      if (!Array.isArray(json)) return json;
      return json.map((entry) => {
        if (entry === null || typeof entry !== "object") return null;
        return {
          recording: entry.recording,
          verifiedState:
            typeof entry.verifiedState === "number" ? entry.verifiedState : 0,
          frames: entry.frames,
          carStyle: "",
        };
      });
    }
  }
  return json;
}

/* Run a v6 request against the v5 backend and return { status, json } or
 * { status, text }. `fetchImpl` is the platform fetch. */
export async function handleV6Request({
  path,
  search,
  method,
  bodyText,
  apiOrigin,
  fetchImpl,
}) {
  const local = localV6Response(path, method);
  if (local) return local;

  const translated = translateV6Request(path, search, method, bodyText);
  if (translated.status) return translated;

  const target =
    apiOrigin + translated.path + (translated.search || "");
  const headers = {};
  if (translated.body !== undefined) {
    headers["content-type"] = "application/x-www-form-urlencoded";
  }

  let upstream;
  try {
    upstream = await fetchImpl(target, {
      method,
      headers,
      body: translated.body,
      redirect: "follow",
    });
  } catch {
    return { status: 502, text: "Upstream unavailable" };
  }

  const text = await upstream.text();
  if (translated.extract === "userEntry") {
    try {
      const parsed = text ? JSON.parse(text) : null;
      return {
        status: upstream.status,
        json: parsed && typeof parsed === "object" ? parsed.userEntry ?? null : null,
      };
    } catch {
      return { status: 502, text: "Upstream returned invalid JSON" };
    }
  }

  if (text.length === 0) {
    return { status: upstream.status, json: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: 502, text: "Upstream returned invalid JSON" };
  }

  return {
    status: upstream.status,
    json: translateV6Response(path, method, parsed),
  };
}
