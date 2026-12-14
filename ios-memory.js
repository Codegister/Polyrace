/* PolyTrack iOS low-memory mode.
 *
 * iPad and iPhone Safari give a tab much less memory than a desktop browser,
 * and WebKit kills the whole page when a tab goes over that limit. The kill
 * leaves no JavaScript error: Safari shows its own "a problem repeatedly
 * occurred" page and reloads the tab, which then dies again.
 *
 * The two largest allocations in PolyTrack are the car paint texture and the
 * 3D drawing buffer. A 2048x2048 paint texture costs 16 MiB, and the garage
 * previews every pattern; at device pixel ratio 2 with 4x anti-aliasing a
 * 1366x1024 iPad asks for about 130 MB of drawing buffers. This flag tells the
 * page to use 1024x1024 paint textures, a 1x buffer without anti-aliasing and
 * shadow maps no larger than 2048. Every other device keeps full quality.
 *
 * iPadOS 13 and later report a desktop Mac user agent, so the touch count is
 * the tell: a Mac has no touch points, an iPad reports five.
 */
(function (global) {
  "use strict";

  var nav = global.navigator || {};
  var userAgent = typeof nav.userAgent === "string" ? nav.userAgent : "";
  var isIOS =
    /iPad|iPhone|iPod/.test(userAgent) ||
    (nav.platform === "MacIntel" &&
      typeof nav.maxTouchPoints === "number" &&
      nav.maxTouchPoints > 1);

  global.PolyTrackIOSMemory = {
    /** True on iPad and iPhone, including iPadOS desktop mode. */
    enabled: isIOS,
    /** Car paint texture edge in texels: 1024 keeps 4 MiB, 2048 costs 16 MiB. */
    carTextureSize: isIOS ? 1024 : 2048,
  };
})(typeof window !== "undefined" ? window : globalThis);
