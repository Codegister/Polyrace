/* Client-side 0.6.3 API shim for static hosts.
 *
 * GitHub Pages cannot run the `/api/` Worker. This module intercepts the
 * game's XMLHttpRequests to `./api/v6/...`, translates them with the same
 * `api-v6.mjs` code the Worker uses, and calls the old backend directly.
 * The old backend allows cross-origin requests, so the browser can reach it.
 *
 * It is loaded by `api-base.js` only when the page is on a static host.
 */
import { handleV6Request } from "./api-v6.mjs";

const API_ORIGIN = "https://polytrack-backend.htmlunblockedgames.workers.dev";

function define(obj, name, value) {
  Object.defineProperty(obj, name, {
    value,
    configurable: true,
    writable: true,
  });
}

function install() {
  const proto = XMLHttpRequest.prototype;
  const originalOpen = proto.open;
  const originalSend = proto.send;
  const originalSetRequestHeader = proto.setRequestHeader;
  const originalOverrideMimeType = proto.overrideMimeType;
  const originalAbort = proto.abort;

  proto.open = function (method, url) {
    if (typeof url === "string" && url.includes("/api/v6/")) {
      this.__v6 = true;
      this.__v6Method = method;
      this.__v6Url = url;
      return;
    }
    this.__v6 = false;
    return originalOpen.apply(this, arguments);
  };

  proto.setRequestHeader = function () {
    if (this.__v6) return;
    return originalSetRequestHeader.apply(this, arguments);
  };

  proto.overrideMimeType = function () {
    if (this.__v6) return;
    return originalOverrideMimeType.apply(this, arguments);
  };

  proto.abort = function () {
    if (this.__v6) {
      this.__v6Aborted = true;
      return;
    }
    return originalAbort.apply(this, arguments);
  };

  proto.send = function (body) {
    if (!this.__v6) return originalSend.apply(this, arguments);

    const url = new URL(this.__v6Url, location.href);
    const marker = url.pathname.lastIndexOf("/api/");
    const apiPath = url.pathname.slice(marker + 4);
    const bodyText = typeof body === "string" ? body : "";

    handleV6Request({
      path: apiPath,
      search: url.search,
      method: this.__v6Method,
      bodyText,
      apiOrigin: API_ORIGIN,
      fetchImpl: fetch,
    })
      .then((result) => {
        if (this.__v6Aborted) return;
        const text =
          result.json !== undefined
            ? JSON.stringify(result.json)
            : result.text || "";
        define(this, "status", result.status);
        define(this, "readyState", 4);
        define(this, "responseText", text);
        define(this, "response", text);
        if (typeof this.onreadystatechange === "function") {
          this.onreadystatechange();
        }
        if (typeof this.onload === "function") this.onload();
      })
      .catch(() => {
        if (this.__v6Aborted) return;
        define(this, "status", 0);
        define(this, "readyState", 4);
        define(this, "responseText", "");
        if (typeof this.onerror === "function") this.onerror();
        if (typeof this.onreadystatechange === "function") {
          this.onreadystatechange();
        }
      });
  };
}

if (window.__POLYTRACK_STATIC_HOST__) install();
