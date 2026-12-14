/* PolyTrack iOS renderer limits.
 *
 * iPad and iPhone Safari give a tab much less memory than a desktop browser,
 * and WebKit kills the whole page when a tab goes over that limit. The largest
 * single allocation is the 3D drawing buffer with 4x anti-aliasing: on a
 * 2732x2048 Retina canvas that is about 130 MB, against about 45 MB without it.
 *
 * So on iOS the game asks for a buffer without MSAA and caps shadow maps at
 * 2048. The car paint textures stay at 2048x2048 and the buffer stays at the
 * full device pixel ratio, so textures keep all their detail. Only polygon
 * edges lose their smoothing. Every other device keeps full quality.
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

  global.PolyTrackIOSRender = {
    /** True on iPad and iPhone, including iPadOS desktop mode. */
    enabled: isIOS,
    /** Shadow quality 3 is a 2048 map; 5 is the game's 8192 maximum. */
    maxShadowQuality: isIOS ? 3 : 5,
  };
})(typeof window !== "undefined" ? window : globalThis);
