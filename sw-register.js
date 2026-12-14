/* Register the freshness worker. The first visit installs it and reloads
   once so the page is controlled; later visits load the current page. */
(function () {
  if (!("serviceWorker" in navigator)) return;

  window.addEventListener("load", function () {
    navigator.serviceWorker
      .register("./sw.js")
      .then(function () {
        if (navigator.serviceWorker.controller) return;
        navigator.serviceWorker.addEventListener("controllerchange", function () {
          window.location.reload();
        });
      })
      .catch(function () {
        /* No worker: the site still works with the normal browser cache. */
      });
  });
})();
