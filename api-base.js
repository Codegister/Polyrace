/* PolyTrack backend base URL resolver.
 *
 * The 0.6.3 game calls `/api/v6/...`. The official server only answers requests
 * from the official game origin, so a browser on any other host cannot call it
 * directly. A small relay (the Worker in `worker/index.js`) forwards the calls
 * with the origin the official server expects, and keeps every leaderboard read
 * to verified runs with the rule in `api-v6.mjs`.
 *
 * Resolution order:
 *   1. `window.__POLYTRACK_API_BASE__`, if a page set it explicitly beforehand.
 *   2. `/api/` on hosts that run our Worker, plus local development.
 *   3. the public relay on static hosts (GitHub Pages, Netlify, ...).
 */
(function (global) {
  // Public relay published from `relay.manifest.json`. It has no host
  // allow-list, so the same URL serves GitHub Pages and any other static copy
  // of the game. This is the production host, not a preview.
  var RELAY_API = "https://polyrace-1t4dlm.freebuff.site/api/";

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
    return RELAY_API;
  }

  // Exposed so the test suite can check the mapping without a browser.
  global.__POLYTRACK_RESOLVE_API_BASE__ = resolveApiBase;

  if (!global.__POLYTRACK_API_BASE__) {
    global.__POLYTRACK_API_BASE__ = resolveApiBase(
      global.location && global.location.hostname
    );
  }
})(typeof window !== "undefined" ? window : globalThis);
