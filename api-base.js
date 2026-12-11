/* PolyTrack backend base URL resolver.
 *
 * The Freebuff Sites deployment runs `worker/index.js`, which serves an `/api/`
 * proxy from the page's own origin, so the browser never contacts the
 * third-party backend host directly.
 *
 * A plain static host cannot do that. GitHub Pages (this repo's primary public
 * home), Netlify, Vercel and Cloudflare Pages only serve files, so `/api/...`
 * would 404. On those hosts the game calls `./api/...` and `api-v6-client.js`
 * installs a small XMLHttpRequest shim that translates the 0.6.3 calls to the
 * old backend and translates the replies back.
 *
 * Resolution order:
 *   1. `window.__POLYTRACK_API_BASE__`, if a page set it explicitly beforehand.
 *   2. `/api/` on hosts that run our Worker, plus local development.
 *   3. `./api/` on static hosts, with the client-side shim.
 */
(function (global) {
  // Hosts whose own origin serves the `/api/` proxy from worker/index.js.
  // `freebuff.site` is the preview host used by scripts/serve.js.
  var PROXY_HOST = /(^|\.)(freebuff\.page|freebuff\.site)$/i;
  // Local development: scripts/serve.js proxies `/api/` as well.
  var LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i;

  function resolveApiBase(hostname) {
    var host = hostname || "";
    // An empty hostname (file://) keeps the same-origin default rather than
    // inventing a cross-origin backend.
    if (!host || PROXY_HOST.test(host) || LOCAL_HOST.test(host)) return "/api/";
    return "./api/";
  }

  // Exposed so the test suite can check the mapping without a browser.
  global.__POLYTRACK_RESOLVE_API_BASE__ = resolveApiBase;

  if (!global.__POLYTRACK_API_BASE__) {
    var base = resolveApiBase(global.location && global.location.hostname);
    global.__POLYTRACK_API_BASE__ = base;
    global.__POLYTRACK_STATIC_HOST__ = base === "./api/";
  }

  // Static hosts need the in-page shim. Load it only there, so the Worker and
  // the local proxy keep using their server-side translation.
  if (global.__POLYTRACK_STATIC_HOST__) {
    try {
      import("./api-v6-client.js").catch(function (err) {
        if (global.console && typeof global.console.error === "function") {
          global.console.error("Failed to load the PolyTrack API shim", err);
        }
      });
    } catch (err) {
      if (global.console && typeof global.console.error === "function") {
        global.console.error("Failed to load the PolyTrack API shim", err);
      }
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
