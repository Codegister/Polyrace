/*
 * PolyTrack multiplayer - runtime configuration.
 *
 * ablyKey: capability key from your Ably app. Leave it empty to play over
 *          same-browser tabs only (BroadcastChannel, no signup, no internet).
 *          Scope the key to publish/subscribe on `polytrack-mp:*`.
 *
 * maxPlayers: room cap. 16 matches PolyTrack 0.6.0's multiplayer limit.
 */
window.POLYTRACK_MP_CONFIG = {
  ablyKey: "", // optional: overrides the public relay when set
  maxPlayers: 16,
  enabled: true,

  // ICE servers used to connect the WebRTC data channels that carry car
  // updates. STUN alone covers most home networks; add a TURN server here if
  // your players sit behind symmetric NATs.
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],

  // Public pub/sub used only to exchange WebRTC offers, answers and ICE
  // candidates when no Ably key is set. Gameplay never goes through it. Set to
  // "" to disable online play and keep signaling on same-browser tabs only.
  signalingRelay: "https://ntfy.sh",

  // The reference menu labels car customisation "Garage". Set to false to keep
  // the original "Customize" wording.
  renameGarageTile: true,

  // Profiles are managed from the Garage ("Switch Profile") in the reference
  // layout, so the home-screen Profile tile is hidden but kept in the DOM.
  hideProfileTile: true,
};
