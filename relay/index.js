// Public API relay for the static builds of the mirror.
//
// The official PolyTrack server answers only requests that claim the official
// game origin, so a page on GitHub Pages cannot call it directly. This Worker
// forwards `/api/v6/*` with the origin the official server expects and applies
// the verified-only leaderboard rule in `api-v6.mjs`. Track of the Week files
// and images are proxied too, because the browser cannot fetch them directly
// from the official server.

import { isV6Path, handleV6Request, isTrackOfTheWeekAsset } from "./api-v6.mjs";

const OFFICIAL_API_ORIGIN = "https://vps.kodub.com";
const OFFICIAL_ORIGIN = "https://app-polytrack.kodub.com";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function text(status, body, contentType) {
  return new Response(body, {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": contentType || "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const apiPath = url.pathname.slice("/api".length);
      const relayBase = url.origin;

      if (isV6Path(apiPath) && isTrackOfTheWeekAsset(apiPath)) {
        const params = new URLSearchParams(url.search);
        if (!params.has("version")) params.set("version", "0.6.3");
        const target = OFFICIAL_API_ORIGIN + apiPath + "?" + params.toString();
        let upstream;
        try {
          upstream = await fetch(target, {
            method: request.method,
            headers: {
              origin: OFFICIAL_ORIGIN,
              referer: OFFICIAL_ORIGIN + "/",
              accept: "*/*",
            },
            redirect: "follow",
          });
        } catch (err) {
          return text(502, "Upstream unavailable");
        }
        const out = new Headers(upstream.headers);
        out.delete("content-encoding");
        out.delete("content-length");
        out.set("cache-control", "no-store");
        for (const [name, value] of Object.entries(CORS_HEADERS)) out.set(name, value);
        return new Response(upstream.body, { status: upstream.status, headers: out });
      }

      if (!isV6Path(apiPath)) return text(404, "Not Found");
      if (
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        request.method !== "POST"
      ) {
        return text(405, "Method Not Allowed");
      }

      const bodyText = request.method === "POST" ? await request.text() : "";
      const result = await handleV6Request({
        path: apiPath,
        search: url.search,
        method: request.method,
        bodyText,
        fetchImpl: fetch,
        relayBase,
      });

      if (result.json !== undefined) {
        return new Response(JSON.stringify(result.json), {
          status: result.status,
          headers: {
            ...CORS_HEADERS,
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }
      return text(result.status, result.text || "", result.contentType);
    }

    return text(200, "PolyTrack API relay\n");
  },
};
