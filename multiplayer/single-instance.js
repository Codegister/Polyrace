/*
 * PolyTrack 0.6.3 - allow more than one tab.
 *
 * The game opens BroadcastChannel("polytrack-single-instance") and refuses to
 * start when another tab answers. Multiplayer needs two windows on the same
 * browser for local testing, so each tab gets a private channel name.
 */
(function () {
  "use strict";

  if (typeof BroadcastChannel !== "function") return;

  var NativeBroadcastChannel = BroadcastChannel;
  var MultiInstanceChannel = function (name, options) {
    var channelName = String(name);
    if (channelName === "polytrack-single-instance") {
      channelName = channelName + "-" + Math.random().toString(36).slice(2);
    }
    return options === undefined
      ? new NativeBroadcastChannel(channelName)
      : new NativeBroadcastChannel(channelName, options);
  };
  MultiInstanceChannel.prototype = NativeBroadcastChannel.prototype;
  try {
    Object.setPrototypeOf(MultiInstanceChannel, NativeBroadcastChannel);
  } catch (err) {
    /* older engines: prototype assignment above is enough */
  }
  window.BroadcastChannel = MultiInstanceChannel;
})();
