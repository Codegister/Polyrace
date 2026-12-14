/* Keep the plain site URL current.
   The browser can keep an old page for a few minutes. This worker asks the
   network for the page on every navigation and does not use the HTTP cache. */
self.addEventListener("install", function (event) {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request, { cache: "no-store" }).catch(function () {
      return fetch(event.request);
    })
  );
});
