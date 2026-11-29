# Multiplayer

Live multiplayer for the PolyTrack 0.5.2 mirror: host a race, share a 5-character
invite code, and race the same track together.

Status: **implemented and verified end to end** — two clients race the same
track, exchange state over WebRTC and render each other's cars in the world.
See [Opponent cars](#opponent-cars) for how the renderer hooks the game.

Cross-device play works with no account and no key: the invite code doubles as
a room on a public signaling relay, which is used only to exchange WebRTC
offers, answers and ICE candidates. Gameplay never touches the relay.

## What works today

- Invite-code rooms (5 characters, `0`/`1` excluded so codes can be spoken).
- The room's creator owns host status; if they leave, the lowest remaining id
  takes over. A joiner never steals the host role - and with it the track.
- Presence with heartbeats; a peer that stops sending is dropped after 7 s.
- Capacity of 16 players, matching PolyTrack 0.6.0's published limit.
- Live car state at 12.5 Hz per player: position, orientation, speed, wheels,
  checkpoint index, brake lights. State goes over WebRTC data channels
  (unreliable, unordered); the host relays each client's update to the others.
- **In-world opponent cars**: every peer's state is rebuilt into the game's own
  ghost car each frame (see [Opponent cars](#opponent-cars)).
- **Host Start Race**: the host's `start` message puts every peer on the chosen
  track by driving the game's own track UI (Play → matching card → Play on the
  preview). Only the host can start, and only once a track is chosen.
- Two signaling transports, used for SDP/ICE only:
  - `relay` — a public pub/sub (`ntfy.sh`) addressed by the same 5-character
    code: messages are published with HTTP POST and received over a WebSocket
    (SSE is buffered by some proxies and stalls the handshake). No account, no
    key, no server of our own. The relay's rate limits do not matter because
    no gameplay traffic goes through it.
  - `local` — `BroadcastChannel` between tabs/windows of the same browser.
    Runs alongside the relay, so local play is instant and still works if the
    relay is blocked.
- Once the data channel opens, presence, host settings, the race start and car
  updates all travel peer to peer over WebRTC.
- Survival of 0.5.2's single-instance guard: the guard's `BroadcastChannel` is
  scoped per tab, so two windows can run at once. Each tab also gets its own
  client id from `sessionStorage`, since `localStorage` is shared.
- `window.PolyTrackNet.remoteCars()` — the state each remote car renders from;
  `PolyTrackNet.remoteRenderer` exposes the renderer itself.
- Native-looking menu tile, Join/Host dialogs and lobby (see [UI](#ui)).
- Host settings (mode, player cap, track) broadcast from the host and clamped to
  2-16 players.

## UI

The multiplayer screens are built to match the game's own menus: the menu
entry reuses the native `button button-image` tile (200x200, 96px icon, 27px
label) and the dialogs use the game's design tokens from `main.bundle.js`
(`--surface-color`, `--button-color`, ForcedSquare, clipped parallelograms) via
`multiplayer/ui.css`.

Screens:

- **Main menu** — a globe icon labelled *Multiplayer* inserted immediately before
  *Play*, and the car-customisation tile relabelled *Garage*. The *Profile* tile
  is hidden (`hideProfileTile: false` reverts it) so the menu shows the five
  tiles from the reference layout; profiles moved into the Garage.
- **Garage** — the game's own customisation screen, plus a profile header: the
  current nickname in a tab under the tool bar, and a *Switch Profile* button on
  the right. The nickname is read from the game's profile storage
  (`polytrack_v4_prod_user_<slot>`, with the slot key parsed tolerantly and a
  fallback to the first filled slot). *Switch Profile* first activates the game's
  own Profile tile (the screen the old Profile button showed) and raises that
  screen above the garage; if the game does not produce it — its handler builds
  the screen inside an async callback that never resolves from here — we open an
  equivalent *Profiles* dialog of our own instead. Choosing a slot writes
  `polytrack_v4_prod_user_slot` exactly as the game does (`JSON.stringify`) and
  reloads, so the game boots into that profile. Either way the garage steps
  aside and comes back afterwards.
- **Join Multiplayer Game** — invite-code field, `Back`, `Host`, and a `Join`
  button that stays disabled until the code is complete.
- **Host Multiplayer Game** — Casual/Competitive mode, a 2-16 player slider, and
  a Select Track tile that opens the **game's real track screen** (the Play menu)
  rather than a re-implementation. That gives real track previews, every
  category including custom tracks, and the search box for free. Card clicks are
  intercepted in the capture phase so the game never starts the race; the
  chosen title is mapped back to a file name through
  `multiplayer/tracks.json` (custom tracks keep their displayed name). Backing
  out returns to the host dialog.
- **Lobby** — invite code, mode/player/track summary, roster with live speeds.
- **In-race chip** — small top-right status with the room code and peer speeds.

Note: the track picker is the game's own screen, so previews, category tabs and
search are the real ones. The one piece it cannot do is start the race from
here — selection only records the host's advertised track.

## Playing right now

1. `npm run build && SERVE_DIR=dist npm run serve`
2. Open the served URL in two tabs, or on two devices on the same network.
3. In the first: **Multiplayer → Host**. A code appears, e.g. `K7QP2`.
4. In the second: type the code → **Join with code**.
5. Both clients now list each other with live speed. The host picks a track and
   presses **Start Race**; both open the same track.

Tabs of one browser connect over `BroadcastChannel` before the relay answers,
so the same-browser flow is the fastest check. Two devices use the relay only
for the handshake and then talk directly.

## Optional: a dedicated relay (Ably)

Online play already works without this. Set an Ably key only if you want your
own signaling infrastructure instead of the public relay.

1. Create an Ably app and an API key scoped to **publish/subscribe on
   `polytrack-mp:*` only**. Treat it as public — it ships to the browser.
2. The browser SDK is already vendored at `multiplayer/vendor/ably.min.js`
   (Ably JS 2.29.0, Apache-2.0) and is loaded lazily, only when a key is set. To
   update it:

   ```bash
   curl -sSL -o multiplayer/vendor/ably.min.js https://unpkg.com/ably@2/build/ably.min.js
   ```

3. Put the key in `multiplayer/config.js`:

   ```js
   window.POLYTRACK_MP_CONFIG = { ablyKey: "YOUR_KEY", maxPlayers: 16 };
   ```

4. `npm run build` and redeploy.

With no key the game uses the public relay and the lobby shows
`Signaling: online relay`. If the relay cannot be reached the lobby says so and
falls back to `same-browser tabs only`, so an offline deployment degrades
instead of failing.

## How it hooks into the closed 0.5.2 build

Nothing in `main.bundle.js` was modified for multiplayer. The game runs all
physics in a worker created as `new Worker("simulation_worker.bundle.js")`, and
`multiplayer/shim.js` wraps the `Worker` constructor **before** the game loads,
giving a read-only view of both message directions.

Reverse-engineered message contract (`simulation_worker.bundle.js`):

| type | name | direction | payload |
| --- | --- | --- | --- |
| 3 | CreateCar | page → worker | car setup |
| 4 | DeleteCar | page → worker | car id |
| 5 | StartCar | page → worker | car id |
| 6 | ControlCar | page → worker | car id + inputs |
| 7 | PauseCar | page → worker | car id |
| 8 | VerifyResult | worker → page | verification |
| 9 | DeterminismResult | worker → page | determinism |
| 10 | UpdateResult | worker → page | `carStates[]` |

Each `carStates` entry (the exact shape, from the worker's own state builder):

```js
{
  id, frames, speedKmh, hasStarted, finishFrames, nextCheckpointIndex,
  hasCheckpointToRespawnAt,
  position: { x, y, z },
  quaternion: { x, y, z, w },
  collisionImpulses, wheelContact[4], wheelSuspensionLength[4],
  wheelSuspensionVelocity[4], wheelRotation[4], wheelDeltaRotation[4],
  wheelSkidInfo[4], wheelPosition[4], wheelQuaternion[4],
  brakeLightEnabled, controls
}
```

The local car is identified by the id the page uses in `ControlCar` messages,
so no guessing is needed.

## Opponent cars

Remote cars reuse the game's own ghost-car class (`Qw` in the 0.5.2 bundle),
the same class the game uses for replays, so wheel animation and car colours
match the real thing. A five-line hook inside the ghost update function exposes
a factory on `window.PolyTrackNetGhostHook`; `multiplayer/remote-cars.js` calls
it to build a ghost car per remote player once the race starts.

The wire `CarState` carries everything except the three per-wheel transforms the
renderer needs, so those are reconstructed from the car's wheel offsets. States
are held for 110 ms and interpolated (position lerp, quaternion nlerp); a car
that stops sending is hidden after 2.5 s. Colours come from the 24-hex profile
blob each peer sends in its hello.

Not implemented, and out of scope for a 0.5.2 mirror: voice chat, matchmaking,
and the ranking/scoring rules of 0.6.0's sessions.

The public relay is a convenience, not a trust boundary: SDP carries no game
state, but anyone who guesses a room code could inject signaling messages. Use
the optional Ably key (scoped to `polytrack-mp:*`) when that matters.
