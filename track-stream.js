/* PolyTrack track streaming.
 *
 * The game builds a track as one InstancedMesh per part type and colour
 * (main.bundle.js, Track.generateMeshes), containing every copy of that part
 * in the whole track. Those meshes are added with `frustumCulled = false`, so
 * on a long track every part - including all parts behind the camera and on
 * the far side of the map - is submitted every frame, and the shadow pass
 * submits all of it a second time. That is a constant per-frame cost, not a
 * one-off load cost, which is what makes a long race degrade as the device
 * heats up and throttles.
 *
 * This layer windows those instanced meshes instead of splitting them into
 * more meshes. It keeps, for each part type/colour mesh, the set of parts that
 * are currently loaded. While it stays in view a part is loaded once: when it
 * first comes into view. It stays in the draw range while it remains in view,
 * and it is forgotten once the car has passed it, so the track is read
 * forwards and nothing already loaded is loaded again.
 *
 * Which parts are in view:
 *   - anything inside a bubble around the camera (radius), which keeps the
 *     immediate surroundings - the road under the car, a nearby barrier, the
 *     next leg of a tight turn or loop - from popping out;
 *   - anything further away (up to farRadius) that falls inside a cone around
 *     the camera's horizontal heading, a little wider than the screen's field
 *     of view. The heading is normalized on the horizontal plane, so a steep
 *     camera (the start-line view, a loop, a wall) does not shrink the cone
 *     to a sliver. The cone only extends forwards: a part behind the camera
 *     plane is never loaded, so a compact track that loops back on itself
 *     does not keep its whole map loaded just because it is close in a
 *     straight line.
 *
 * Never loading a part twice is what keeps a re-pack cheap. When the camera
 * moves, the loaded set changes only at its edges: parts that the car has
 * passed are dropped and the parts that have just come into view are added.
 * Only those instances are copied into the mesh's buffer. A part that was
 * already loaded is not copied again; the one exception is the part moved
 * down to fill a freed slot. Changed slots are sent to the GPU in merged
 * upload ranges, so a few unchanged parts between two changed ones ride
 * along. The buffer is kept as a dense prefix (`mesh.count`), so the draw
 * range never points at stale data. When the view
 * changes wholesale - the first pack of a race, a respawn, a reset to the
 * start, a jump - the group is rebuilt from scratch instead, in one upload.
 *
 * The draw-call count stays exactly what the game had (one per part
 * type/colour), while the vertex and shadow work falls to the parts in front
 * of the player. The shadow copy the game makes for track shadows shares the
 * base mesh's instance buffer (and its own duplicate buffer is dropped), so
 * the window costs nothing extra there.
 *
 * Safety:
 *   - small tracks (under MIN_INSTANCES parts, or shorter than MIN_SPAN) are
 *     left exactly as the game built them;
 *   - windowing only runs while the race HUD is mounted; the menu preview, the
 *     track-selection preview and the editor always show the whole track;
 *   - the game rebuilds track meshes one part type/colour at a time (an editor
 *     edit, a colour change). When it removes a mesh it calls removeMesh, so
 *     only that group is dropped and every unchanged group stays in the scene;
 *     release runs only when the whole track is cleared or disposed;
 *   - if the camera leaves the track's bounds (editor zoomed out, car flying
 *     off the edge) the full instance table is restored;
 *   - if the game does not publish a track, or streaming is disabled, nothing
 *     is changed;
 *   - every failure falls back to the full track, and all errors stay here.
 *
 * Tuning / verifying from the browser console:
 *   PolyTrackTrack.config                 live knobs
 *   PolyTrackTrack.stats()      mode, drawn, writes, uploaded, entered, left
 *   PolyTrackTrack.setEnabled(false)      restore the whole track
 *   ?trackstream=off / ?trackstream=debug in the URL
 *   ?trackradius=N in the URL sets the near sphere radius without a console
 */
(function (global) {
  "use strict";

  var SLOT =
    typeof Symbol === "function"
      ? Symbol("polytrackStreamSlot")
      : "__polytrackStreamSlot";

  var CONFIG = {
    enabled: true,
    // Bubble around the camera. Parts inside it are always loaded; this keeps
    // the immediate surroundings (road under the car, nearby barriers) and
    // the next leg of a tight turn or loop from popping when the cone happens
    // to point away from them. Covers every direction, including behind, but
    // only for this short distance.
    radius: 140,
    // How far in front of the camera parts are loaded. Beyond this, even a
    // part straight down the track is not drawn.
    farRadius: 450,
    // How much wider than the screen's corner half-angle the forward cone is.
    farMargin: 1.2,
    // Re-pack once the camera has moved this many units (or turned sharply).
    repackStep: 64,
    // A single-frame move this long is a respawn, a race restart or a jump,
    // not driving: the loaded set is rebuilt, and on a real device that must
    // not land in one frame on top of the game's own reset work.
    jumpStep: 320,
    // After such a jump the re-pack is spread with this budget first, then
    // finishes at the normal uploadBytesPerFrame. 0 keeps the normal budget.
    jumpBytesPerFrame: 64 * 1024,
    // How many frames keep that smaller budget after a jump.
    jumpSettleFrames: 6,
    // Per-frame re-pack budget. A normal re-pack only rewrites the instances
    // that entered or left the loaded set, never the whole window. Writing an
    // instance costs 64 bytes here and examining a part costs 8, so a track
    // with many parts is spread over frames even when few instances change.
    // A rebuild after a jump or the first pack of a race uses the same cap.
    uploadBytesPerFrame: 256 * 1024,
    // Changed slots closer than this many instances apart are merged into one
    // upload range: padding a few unchanged slots is cheaper than another GPU
    // call.
    rangeGap: 8,
    // Above this many fragmented ranges, one span is uploaded instead.
    maxUploadRanges: 8,
    // Tracks with fewer instances than this are left untouched.
    minInstances: 3000,
    // Tracks whose horizontal extent is below this are left untouched too.
    // Kept low: a compact track is exactly where an ahead-only window helps.
    minSpan: 250,
    // How far outside the track's horizontal (x/z) bounds the camera may be
    // before the full track is restored. Height is deliberately ignored: a
    // jump lifts the camera above every part, and restoring the whole track
    // there would upload all of it just before the window is needed again.
    boundsMargin: 24,
    // Cosine of the angle the camera may turn (in yaw or pitch) before a
    // re-pack is forced even without moving: the view has changed, so the
    // loaded set has too.
    turnDot: 0.6,
    // Only window instances while the game's race HUD is on screen.
    requireRaceHud: true,
    debug: false
  };

  var states = new WeakMap();
  var allStates = [];

  function now() {
    return global.performance && global.performance.now
      ? global.performance.now()
      : Date.now();
  }

  function isNumber(value) {
    return typeof value === "number" && isFinite(value);
  }

  function log() {
    if (!CONFIG.debug || !global.console) return;
    var args = Array.prototype.slice.call(arguments);
    args.unshift("[PolyTrackTrack]");
    console.log.apply(console, args);
  }

  function readUrlFlags() {
    try {
      var search = (global.location && global.location.search) || "";
      if (/(?:^\?|&)trackstream=off(?:&|$)/.test(search)) CONFIG.enabled = false;
      if (/(?:^\?|&)trackstream=debug(?:&|$)/.test(search)) CONFIG.debug = true;
      // Radius from the URL, for tuning on a device with no console.
      // Anything that is not a positive number keeps the default.
      var radius = /(?:^\?|&)trackradius=([^&]*)/.exec(search);
      if (radius) {
        var value = Number(decodeURIComponent(radius[1]));
        if (isNumber(value) && value > 0) CONFIG.radius = value;
      }
    } catch (err) {
      /* no location (worker/tests) */
    }
  }

  function hasRaceHud() {
    if (!CONFIG.requireRaceHud) return true;
    if (!global.document || !global.document.querySelector) return true;
    try {
      return !!global.document.querySelector(
        "#ui .timer, #ui .timer-ui, #ui .speedometer, #ui .speedometer-ui, #ui .checkpoint-speed"
      );
    } catch (err) {
      return true;
    }
  }

  function stateFor(env) {
    var state = states.get(env);
    if (state) return state;
    state = {
      env: env,
      scene: env.scene,
      groups: [],
      built: false,
      disposed: false,
      eligible: false,
      mode: "originals",
      total: 0,
      drawn: 0,
      draws: 0,
      minX: Infinity,
      minY: Infinity,
      minZ: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
      maxZ: -Infinity,
      finalized: false,
      job: null,
      packs: 0,
      jumps: 0,
      writes: 0,
      uploaded: 0,
      entered: 0,
      left: 0,
      sliceMsLast: 0,
      sliceMsMax: 0,
      settleFrames: 0,
      lastCamera: null,
      lastPackX: null,
      lastPackY: null,
      lastPackZ: null,
      lastForwardX: 0,
      lastForwardZ: 0,
      lastForward3X: 0,
      lastForward3Y: 0,
      lastForward3Z: -1,
      headingValid: false,
      lastHudCheck: -Infinity,
      hud: true
    };
    states.set(env, state);
    allStates.push(state);
    return state;
  }

  function partElements(part) {
    return part && part.matrix && part.matrix.elements
      ? part.matrix.elements
      : null;
  }

  function groupBounds(parts) {
    var box = {
      minX: Infinity,
      minY: Infinity,
      minZ: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
      maxZ: -Infinity
    };
    for (var i = 0; i < parts.length; i++) {
      var e = partElements(parts[i]);
      if (!e) continue;
      var x = e[12];
      var y = e[13];
      var z = e[14];
      if (!isNumber(x) || !isNumber(y) || !isNumber(z)) continue;
      if (x < box.minX) box.minX = x;
      if (y < box.minY) box.minY = y;
      if (z < box.minZ) box.minZ = z;
      if (x > box.maxX) box.maxX = x;
      if (y > box.maxY) box.maxY = y;
      if (z > box.maxZ) box.maxZ = z;
    }
    return box;
  }

  // Horizontal distance only: a group on a hill or a banked turn is not out
  // of reach just because its height differs from the camera's. Height is
  // ignored the same way the track-bounds check ignores it.
  function distanceSqToBox(box, x, y, z) {
    var dx = 0;
    var dz = 0;
    if (x < box.minX) dx = box.minX - x;
    else if (x > box.maxX) dx = x - box.maxX;
    if (z < box.minZ) dz = box.minZ - z;
    else if (z > box.maxZ) dz = z - box.maxZ;
    return dx * dx + dz * dz;
  }

  // The window judges "ahead" on the horizontal plane, so it needs a unit
  // heading, not the raw view direction: a steeply pitched camera (the start
  // view looking down at the car, a loop, a wall) has almost no horizontal
  // part, so using it raw collapses the forward cone to a thin sliver and the
  // next segment is never loaded. When the camera is vertical, keep the
  // previous heading; before the first one, use the camera's own up axis
  // (screen up), which points along the track in the start-line view.
  function headingOf(camera, state) {
    if (camera && typeof camera.getWorldDirection === "function") {
      // The camera writes with Vector3#set and #normalize, so this scratch
      // vector must be a real one (the position is one).
      var forward =
        state.heading ||
        (state.heading =
          camera.position && camera.position.clone
            ? camera.position.clone()
            : { x: 0, y: 0, z: 0 });
      camera.getWorldDirection(forward);
      if (isNumber(forward.x) && isNumber(forward.z)) {
        var length = Math.sqrt(
          forward.x * forward.x + forward.z * forward.z
        );
        if (length > 0.05) {
          return { x: forward.x / length, z: forward.z / length };
        }
      }
    }
    if (state.headingValid) {
      return { x: state.lastForwardX, z: state.lastForwardZ };
    }
    if (camera && camera.matrixWorld && camera.matrixWorld.elements) {
      // Column 1 of the world matrix is the camera's local +Y (screen up).
      var m = camera.matrixWorld.elements;
      var ux = m[4];
      var uz = m[6];
      var ul = Math.sqrt(ux * ux + uz * uz);
      if (ul > 0.05) return { x: ux / ul, z: uz / ul };
    }
    return { x: 0, z: -1 };
  }

  function computeStats(state) {
    var total = 0;
    var minX = Infinity;
    var minY = Infinity;
    var minZ = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    var maxZ = -Infinity;
    for (var g = 0; g < state.groups.length; g++) {
      var group = state.groups[g];
      group.box = groupBounds(group.parts);
      total += group.parts.length;
      var b = group.box;
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.minZ < minZ) minZ = b.minZ;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
      if (b.maxZ > maxZ) maxZ = b.maxZ;
    }
    state.total = total;
    state.drawn = total;
    state.draws = state.groups.length;
    state.minX = minX;
    state.minY = minY;
    state.minZ = minZ;
    state.maxX = maxX;
    state.maxY = maxY;
    state.maxZ = maxZ;
  }

  function refreshEligibility(state) {
    var span = Math.max(state.maxX - state.minX, state.maxZ - state.minZ);
    state.eligible =
      CONFIG.enabled &&
      state.total >= CONFIG.minInstances &&
      isNumber(span) &&
      span >= CONFIG.minSpan;
  }

  // Recompute the totals after a group is added, removed or rebuilt. A
  // windowed track has only a prefix of each group loaded; if the mesh list
  // changes during a race, put every remaining group back to its full table so
  // the counts stay true, and let the next update pack the window again.
  function syncGroups(state) {
    var wasWindowed = state.mode === "windowed";
    computeStats(state);
    refreshEligibility(state);
    if (wasWindowed) {
      restoreAll(state, "track meshes changed");
    } else {
      state.mode = "originals";
    }
    if (state.eligible) startTicker();
  }

  function setCount(state, group, count) {
    group.mesh.count = count;
    if (group.shadow) group.shadow.count = count;
  }

  // Send only the given instance-table slices to the GPU. `start` and `count`
  // are in instances; three.js wants them in floats. The uploaded total counts
  // the padded slots as well, so a perf run can compare it with `writes` (the
  // slots actually copied) and see what the merged ranges cost.
  function uploadRanges(state, group, ranges) {
    var attribute = group.mesh.instanceMatrix;
    if (!attribute || !ranges.length) return;
    attribute.clearUpdateRanges();
    var total = 0;
    for (var i = 0; i < ranges.length; i++) {
      attribute.addUpdateRange(ranges[i].start * 16, ranges[i].count * 16);
      total += ranges[i].count;
    }
    attribute.needsUpdate = true;
    state.uploaded += total;
  }

  // Turn changed slot indices plus the appended tail into as few contiguous
  // upload ranges as possible. Adjacent (or nearly adjacent) slots are merged;
  // if the result is still too fragmented, a single span is sent instead, so
  // one re-pack can never turn into hundreds of tiny GPU calls.
  function buildRanges(slots, appendStart, count) {
    var ranges = [];
    slots.sort(function (a, b) {
      return a - b;
    });
    var gap = Math.max(0, CONFIG.rangeGap | 0);
    var i = 0;
    while (i < slots.length) {
      var start = slots[i];
      var end = start + 1;
      i += 1;
      while (i < slots.length && slots[i] <= end + gap) {
        if (slots[i] + 1 > end) end = slots[i] + 1;
        i += 1;
      }
      ranges.push({ start: start, count: end - start });
    }
    if (count > appendStart) {
      var last = ranges[ranges.length - 1];
      if (last && last.start + last.count + gap >= appendStart) {
        var merged = Math.max(last.start + last.count, count);
        last.count = merged - last.start;
      } else {
        ranges.push({ start: appendStart, count: count - appendStart });
      }
    }
    var max = Math.max(1, CONFIG.maxUploadRanges | 0);
    if (ranges.length > max) {
      var lo = ranges[0].start;
      var hi = ranges[0].start + ranges[0].count;
      for (var r = 1; r < ranges.length; r++) {
        if (ranges[r].start < lo) lo = ranges[r].start;
        if (ranges[r].start + ranges[r].count > hi) {
          hi = ranges[r].start + ranges[r].count;
        }
      }
      return [{ start: lo, count: hi - lo }];
    }
    return ranges;
  }

  // Make the whole part list the loaded set again, in its original order.
  // Used when a track is registered and when the full table is restored.
  function loadAll(group) {
    var parts = group.parts;
    var loaded = group.loaded;
    loaded.length = parts.length;
    for (var i = 0; i < parts.length; i++) {
      parts[i][SLOT] = i;
      loaded[i] = parts[i];
    }
    group.count = parts.length;
  }

  function restoreAll(state, reason) {
    state.job = null;
    if (state.mode === "originals" && state.drawn === state.total) return;
    var drawn = 0;
    for (var g = 0; g < state.groups.length; g++) {
      var group = state.groups[g];
      var parts = group.parts;
      var draw = group.mesh.instanceMatrix.array;
      loadAll(group);
      for (var i = 0; i < parts.length; i++) {
        var e = partElements(parts[i]);
        if (e) draw.set(e, i * 16);
      }
      // A restore copies (and uploads) the whole table, so it counts as
      // writes too; otherwise uploaded - writes would overstate padding.
      state.writes += parts.length;
      setCount(state, group, parts.length);
      uploadRanges(state, group, [{ start: 0, count: parts.length }]);
      drawn += parts.length;
    }
    state.mode = "originals";
    state.drawn = drawn;
    state.lastPackX = null;
    state.lastPackY = null;
    state.lastPackZ = null;
    log("whole track restored", reason || "", drawn, "instances");
  }

  // The window: a bubble around the camera, plus a forward cone. The bubble
  // covers turns, loops and the start area in every direction; the cone
  // reaches further down the track, so a compact track is not loaded back to
  // front just because its far side is physically close.
  function wantsPart(part, p) {
    var e = part.matrix && part.matrix.elements;
    if (!e) return false;
    var dx = e[12] - p.x;
    var dy = e[13] - p.y;
    var dz = e[14] - p.z;
    var distance2 = dx * dx + dy * dy + dz * dz;
    if (!(distance2 === distance2)) return false;
    if (distance2 > p.farRadius2) return false;
    // Judge "ahead" on the horizontal plane only, so a banked turn or a
    // slope does not make a part that is still ahead in x/z look behind the
    // camera and vanish before it is really behind the car. The near bubble
    // loads a part in every direction; past it the cone only looks forwards.
    if (distance2 <= p.radius2) return true;
    var horizontalDot = dx * p.forwardX + dz * p.forwardZ;
    if (horizontalDot <= 0) return false;
    return horizontalDot * horizontalDot >= p.cosFar2 * distance2;
  }

  // Freeze the camera state a re-pack works from, so a pack spread over
  // several frames stays consistent while the camera keeps moving.
  function packParams(state, camera) {
    var position = camera.position;
    if (!position) return null;
    var radius = Math.max(1, CONFIG.radius);
    var farRadius = Math.max(radius, CONFIG.farRadius);
    // Cover the whole frustum, corners included, then widen a little so a
    // turn inside a re-pack step does not uncover geometry at the screen
    // edge. The corner angle is the largest angle from the view axis.
    var vertical = Math.PI / 3;
    if (isNumber(camera.fov) && camera.fov > 0) {
      vertical = (camera.fov * Math.PI) / 360;
    }
    var tanVertical = Math.tan(vertical);
    var tanHorizontal = tanVertical;
    if (isNumber(camera.aspect) && camera.aspect > 0) {
      tanHorizontal = tanVertical * camera.aspect;
    }
    var corner = Math.atan(
      Math.sqrt(
        tanVertical * tanVertical + tanHorizontal * tanHorizontal
      )
    );
    var halfAngle = corner * CONFIG.farMargin;
    halfAngle = Math.max(0.35, Math.min(1.5, halfAngle));
    var heading = headingOf(camera, state);
    // Raw 3D direction, used to detect a big pitch change with no movement:
    // the start-line view swings behind the car without moving the camera.
    var dirX = heading.x;
    var dirY = 0;
    var dirZ = heading.z;
    if (typeof camera.getWorldDirection === "function") {
      var forward = state.forward || (state.forward = position.clone());
      camera.getWorldDirection(forward);
      if (
        isNumber(forward.x) &&
        isNumber(forward.y) &&
        isNumber(forward.z)
      ) {
        var forwardLength = Math.sqrt(
          forward.x * forward.x +
            forward.y * forward.y +
            forward.z * forward.z
        );
        if (forwardLength > 0.0001) {
          dirX = forward.x / forwardLength;
          dirY = forward.y / forwardLength;
          dirZ = forward.z / forwardLength;
        }
      }
    }
    return {
      x: position.x,
      y: position.y,
      z: position.z,
      forwardX: heading.x,
      forwardZ: heading.z,
      dirX: dirX,
      dirY: dirY,
      dirZ: dirZ,
      radius2: radius * radius,
      farRadius2: farRadius * farRadius,
      cosFar2: Math.cos(halfAngle) * Math.cos(halfAngle)
    };
  }

  // Re-pack one part group against a frozen camera snapshot. Returns the
  // number of instance slots written, used to spread the work over frames.
  //
  // `rebuild` throws the loaded set away and reloads from the part list (the
  // first pack, a respawn, a teleport). Otherwise the set slides: parts that
  // left the view are dropped, parts that entered it are appended, and only
  // those slots are copied and uploaded.
  function packGroup(state, group, p, rebuild) {
    var parts = group.parts;
    var draw = group.mesh.instanceMatrix.array;
    var loaded = group.loaded;
    var n = group.count;
    var wrote = 0;
    var i;
    var part;
    var e;

    if (
      !rebuild &&
      group.box &&
      group.box.minX !== Infinity &&
      distanceSqToBox(group.box, p.x, p.y, p.z) > p.farRadius2
    ) {
      // The whole group is out of reach: forget its loaded set.
      if (n > 0) {
        for (i = 0; i < n; i++) loaded[i][SLOT] = -1;
        loaded.length = 0;
        group.count = 0;
        setCount(state, group, 0);
      }
      return 0;
    }

    if (rebuild) {
      for (i = 0; i < parts.length; i++) parts[i][SLOT] = -1;
      loaded.length = 0;
      n = 0;
      for (i = 0; i < parts.length; i++) {
        part = parts[i];
        e = partElements(part);
        if (!e || !wantsPart(part, p)) continue;
        draw.set(e, n * 16);
        loaded[n] = part;
        part[SLOT] = n;
        n += 1;
      }
      group.count = n;
      setCount(state, group, n);
      if (n > 0) uploadRanges(state, group, [{ start: 0, count: n }]);
      state.writes += n;
      return n;
    }

    // Drop the parts the car has passed. A freed slot is filled from the end
    // of the loaded set, so the prefix stays dense; that filler is the only
    // instance ever copied twice.
    var slots = [];
    var removed = 0;
    for (i = n - 1; i >= 0; i--) {
      if (i >= n) continue;
      part = loaded[i];
      if (wantsPart(part, p)) continue;
      var last = loaded[n - 1];
      if (last !== part) {
        loaded[i] = last;
        last[SLOT] = i;
        draw.set(last.matrix.elements, i * 16);
        slots.push(i);
        wrote += 1;
      }
      part[SLOT] = -1;
      loaded.pop();
      n -= 1;
      removed += 1;
    }
    var beforeAppend = n;
    state.left += removed;

    // Append the parts that have just come into view. Each one is loaded once:
    // if it is still in view at the next re-pack it is left untouched.
    var appended = 0;
    for (i = 0; i < parts.length; i++) {
      part = parts[i];
      if (part[SLOT] >= 0) continue;
      e = partElements(part);
      if (!e || !wantsPart(part, p)) continue;
      draw.set(e, n * 16);
      loaded[n] = part;
      part[SLOT] = n;
      n += 1;
      appended += 1;
      wrote += 1;
    }
    state.entered += appended;
    group.count = n;
    setCount(state, group, n);
    if (removed > 0 || appended > 0) {
      uploadRanges(state, group, buildRanges(slots, beforeAppend, n));
    }
    state.writes += wrote;
    return wrote;
  }

  // Per-frame re-pack budget: the normal one, cut to the settle budget while a
  // jump's re-pack is still being spread out.
  function budgetFor(state) {
    var budget =
      CONFIG.uploadBytesPerFrame > 0 ? CONFIG.uploadBytesPerFrame : Infinity;
    if (state.settleFrames > 0 && CONFIG.jumpBytesPerFrame > 0) {
      budget = Math.min(budget, CONFIG.jumpBytesPerFrame);
    }
    return budget;
  }

  function beginPack(state, camera, spread, rebuild) {
    var p = packParams(state, camera);
    if (!p) return;
    state.packs += 1;
    var drawn = 0;
    for (var i = 0; i < state.groups.length; i++) {
      drawn += state.groups[i].mesh.count;
    }
    state.drawn = drawn;
    state.mode = "windowed";
    state.job = { p: p, index: 0, rebuild: rebuild === true };
    state.lastPackX = p.x;
    state.lastPackY = p.y;
    state.lastPackZ = p.z;
    // The horizontal heading is already a unit vector; keep it for the turn
    // check, and the raw 3D direction for the pitch check.
    state.lastForwardX = p.forwardX;
    state.lastForwardZ = p.forwardZ;
    state.lastForward3X = p.dirX;
    state.lastForward3Y = p.dirY;
    state.lastForward3Z = p.dirZ;
    state.headingValid = true;
    state.lastPackCamera = camera;
    pump(state, spread ? budgetFor(state) : Infinity);
  }

  // Apply the pending re-pack a few groups at a time, so a rebuild (a race
  // start, a reset to the start) never replaces every mesh in one frame.
  // Each group switches atomically from its old window to the new one, so
  // intermediate frames always draw uploaded geometry.
  function pump(state, budgetBytes) {
    var job = state.job;
    if (!job) return;
    var started = now();
    var spent = 0;
    var p = job.p;
    var groups = state.groups;
    while (job.index < groups.length) {
      var group = groups[job.index];
      var before = group.count;
      var wrote = packGroup(state, group, p, job.rebuild);
      state.drawn += group.count - before;
      job.index += 1;
      // Uploading costs bytes; examining a group's parts costs time too, and
      // on a long track the scan is the larger part of a frame. Charge both so
      // one frame never walks the whole part list.
      spent += wrote * 64 + group.parts.length * 8;
      if (spent >= budgetBytes) break;
    }
    var slice = now() - started;
    state.sliceMsLast = slice;
    if (slice > state.sliceMsMax) state.sliceMsMax = slice;
    if (state.settleFrames > 0) state.settleFrames -= 1;
    if (job.index >= groups.length) {
      state.job = null;
      log("window packed", state.drawn, "of", state.total, "instances");
    }
  }

  function cameraOf(state) {
    var camera = state.env && state.env.camera ? state.env.camera : null;
    if (camera && camera.position) return camera;
    return state.lastCamera;
  }

  function updateState(state, camera, spread) {
    if (!CONFIG.enabled || !state || !state.built || !state.eligible) return;
    camera = camera || cameraOf(state);
    if (!camera || !camera.position) return;
    state.lastCamera = camera;

    var position = camera.position;
    if (!isNumber(position.x) || !isNumber(position.y) || !isNumber(position.z)) {
      return;
    }

    var tick = now();
    // While the HUD is missing (menu, track selection) re-check every frame so
    // a race that starts is picked up immediately; while it is present only
    // refresh occasionally.
    if (!state.hud || tick - state.lastHudCheck > 1000) {
      state.hud = hasRaceHud();
      state.lastHudCheck = tick;
    }
    if (!state.hud) {
      restoreAll(state, "no race HUD");
      return;
    }

    // Horizontal bounds only: a jump can lift the camera above every part,
    // and that must not restore (and upload) the whole track mid-race.
    var margin = Math.max(0, CONFIG.boundsMargin);
    var inside =
      state.minX !== Infinity &&
      position.x >= state.minX - margin &&
      position.x <= state.maxX + margin &&
      position.z >= state.minZ - margin &&
      position.z <= state.maxZ + margin;
    if (!inside) {
      restoreAll(state, "camera outside track bounds");
      return;
    }

    var step = Math.max(1, CONFIG.repackStep);
    // Height counts too: a loop, a drop or a jump can move the car far
    // without changing x/z, and the window must follow it.
    var moved2 =
      state.lastPackX === null
        ? Infinity
        : (position.x - state.lastPackX) * (position.x - state.lastPackX) +
          (position.y - state.lastPackY) * (position.y - state.lastPackY) +
          (position.z - state.lastPackZ) * (position.z - state.lastPackZ);
    var moved = moved2 >= step * step;
    // Far beyond a re-pack step in a single frame: a respawn, a restart or a
    // jump emptied the window, and the re-pack must not burst into one frame.
    var jump = Math.max(step * 4, CONFIG.jumpStep);
    var jumped = moved2 >= jump * jump;
    // Count camera teleports (respawns, resets to the start, jumps) so a perf
    // run can tie a stall to one. The first pack has no previous position.
    if (jumped && state.lastPackX !== null) state.jumps += 1;
    if (!moved && state.mode === "windowed") {
      // A sharp turn changes which way "ahead" points even without moving.
      var heading = headingOf(camera, state);
      var dot =
        heading.x * state.lastForwardX + heading.z * state.lastForwardZ;
      if (dot < CONFIG.turnDot) moved = true;
      // A big pitch change moves the visible part of the track too: the
      // start-line view swings behind the car without the camera moving.
      if (!moved && typeof camera.getWorldDirection === "function") {
        var forward =
          state.turnForward || (state.turnForward = position.clone());
        camera.getWorldDirection(forward);
        var length = Math.sqrt(
          forward.x * forward.x +
            forward.y * forward.y +
            forward.z * forward.z
        );
        if (length > 0.0001) {
          var pitchDot =
            (forward.x / length) * state.lastForward3X +
            (forward.y / length) * state.lastForward3Y +
            (forward.z / length) * state.lastForward3Z;
          if (pitchDot < CONFIG.turnDot) moved = true;
        }
      }
    }
    // The frame ticker always spreads, including the first pack of a race:
    // that pack scans every part, which is the largest single slice there is.
    var spreading = spread === true;
    // A re-pack already under way keeps going: it was frozen a moment ago, and
    // restarting it would scan every group again from the first one. Only a
    // jump makes its frozen window useless.
    if (state.job && !jumped) {
      pump(state, spreading ? budgetFor(state) : Infinity);
      return;
    }
    if (moved || state.mode !== "windowed") {
      if (jumped && CONFIG.jumpSettleFrames > 0) {
        state.settleFrames = CONFIG.jumpSettleFrames;
      }
      beginPack(
        state,
        camera,
        spreading,
        jumped || state.mode !== "windowed"
      );
    } else {
      pump(state, spreading ? budgetFor(state) : Infinity);
    }
  }

  function register(env, mesh, shadow, parts) {
    if (!CONFIG.enabled) return false;
    if (!env || !env.scene || !mesh || !mesh.isInstancedMesh) return false;
    if (!mesh.instanceMatrix || !mesh.instanceMatrix.array) return false;
    if (!parts || !parts.length) return false;
    try {
      var state = stateFor(env);
      // The shadow mesh the game just built copies the same matrices; let it
      // share the base buffer instead of keeping (and uploading) a duplicate.
      if (shadow && shadow.instanceMatrix) {
        shadow.instanceMatrix = mesh.instanceMatrix;
        shadow.count = mesh.count;
      }
      var group = {
        mesh: mesh,
        shadow: shadow || null,
        parts: parts,
        box: null,
        count: 0,
        loaded: []
      };
      loadAll(group);
      env.scene.add(mesh);
      if (shadow) env.scene.add(shadow);
      state.groups.push(group);
      if (!state.built) {
        state.built = true;
        // The game registers all groups in one turn; compute stats on the next
        // frame so every group is counted.
        if (typeof global.requestAnimationFrame === "function") {
          global.requestAnimationFrame(function () {
            finalize(state);
          });
        } else {
          finalize(state);
        }
      } else if (state.finalized && !state.disposed) {
        // A later rebuild registers a replaced group. Keep the totals and the
        // eligibility in step and leave the other groups streaming.
        syncGroups(state);
      }
      return true;
    } catch (err) {
      // Undo a partial add; the caller will add the game's own mesh.
      try {
        env.scene.remove(mesh);
        if (shadow) env.scene.remove(shadow);
      } catch (cleanupError) {
        /* best effort */
      }
      // Drop the group, and the state itself if this was its first group: a
      // half-registered track must not show up in stats or in a perf run.
      if (state) {
        var at = state.groups.indexOf(group);
        if (at !== -1) state.groups.splice(at, 1);
        if (!state.groups.length) {
          state.disposed = true;
          states.delete(env);
          var stateAt = allStates.indexOf(state);
          if (stateAt !== -1) allStates.splice(stateAt, 1);
        }
      }
      log("could not register track", err);
      return false;
    }
  }

  function finalize(state) {
    if (!state || state.disposed || state.finalized) return;
    state.finalized = true;
    computeStats(state);
    refreshEligibility(state);
    if (!state.eligible) {
      log("track kept whole", state.total, "instances");
      return;
    }
    state.mode = "originals";
    startTicker();
    log("track eligible for streaming", state.total, "instances");
    var camera = cameraOf(state);
    // Spread this first pack: it scans the whole part list.
    if (camera) updateState(state, camera, true);
  }

  // The game disposes one rebuilt mesh (an editor edit, an environment
  // change) and calls this before removing it from its own list. Drop the
  // whole group: the base mesh and its shadow share one instance buffer. Every
  // other group stays in the scene and keeps its loaded instances.
  function removeMesh(env, mesh) {
    var state = states.get(env);
    if (!state || !mesh) return false;
    var groups = state.groups;
    var at = -1;
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].mesh === mesh || groups[i].shadow === mesh) {
        at = i;
        break;
      }
    }
    if (at === -1) return false;
    var group = groups[at];
    groups.splice(at, 1);
    state.job = null;
    try {
      env.scene.remove(group.mesh);
      if (group.shadow) env.scene.remove(group.shadow);
    } catch (err) {
      log("could not remove track group", err);
    }
    if (!groups.length) {
      // Nothing is left to stream; forget the scene so a rebuilt group or a
      // fresh track starts from a clean state.
      state.disposed = true;
      states.delete(env);
      var stateAt = allStates.indexOf(state);
      if (stateAt !== -1) allStates.splice(stateAt, 1);
      return true;
    }
    syncGroups(state);
    return true;
  }

  function release(env) {
    var state = states.get(env);
    if (!state) return;
    state.disposed = true;
    state.job = null;
    try {
      for (var i = 0; i < state.groups.length; i++) {
        var group = state.groups[i];
        env.scene.remove(group.mesh);
        if (group.shadow) env.scene.remove(group.shadow);
      }
    } catch (err) {
      log("release failed", err);
    }
    states.delete(env);
    var index = allStates.indexOf(state);
    if (index !== -1) allStates.splice(index, 1);
    log("released track", state.total, "instances");
  }

  function stats(env) {
    var list = env ? [states.get(env)] : allStates;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var state = list[i];
      if (!state) continue;
      out.push({
        mode: state.mode,
        eligible: state.eligible,
        instances: state.total,
        drawn: state.drawn,
        draws: state.draws,
        groups: state.groups.length,
        radius: CONFIG.radius,
        farRadius: CONFIG.farRadius,
        step: CONFIG.repackStep,
        packs: state.packs,
        jumps: state.jumps,
        writes: state.writes,
        uploaded: state.uploaded,
        entered: state.entered,
        left: state.left,
        pending: state.job ? state.groups.length - state.job.index : 0,
        sliceMsLast: Math.round(state.sliceMsLast * 100) / 100,
        sliceMsMax: Math.round(state.sliceMsMax * 100) / 100,
        bounds: {
          min: { x: state.minX, y: state.minY, z: state.minZ },
          max: { x: state.maxX, y: state.maxY, z: state.maxZ }
        },
        camera: state.lastPackCamera
          ? {
              x: state.lastPackCamera.position.x,
              y: state.lastPackCamera.position.y,
              z: state.lastPackCamera.position.z
            }
          : null
      });
    }
    return env ? out[0] || null : out;
  }

  var ticker = null;
  function startTicker() {
    if (ticker || typeof global.requestAnimationFrame !== "function") return;
    var frame = function () {
      if (!allStates.length) {
        ticker = null;
        return;
      }
      ticker = global.requestAnimationFrame(frame);
      for (var i = 0; i < allStates.length; i++) {
        updateState(allStates[i], null, true);
      }
    };
    ticker = global.requestAnimationFrame(frame);
  }

  readUrlFlags();

  global.PolyTrackTrack = {
    version: 4,
    config: CONFIG,
    register: register,
    removeMesh: removeMesh,
    release: release,
    // `spread` applies the re-pack a few groups per call (the frame ticker
    // passes true); without it the whole window is applied at once.
    update: function (env, camera, spread) {
      var state = states.get(env);
      if (state) updateState(state, camera, spread === true);
    },
    // Tests/debug: compute eligibility now instead of on the next frame.
    finalize: function (env) {
      var state = states.get(env);
      if (state) finalize(state);
    },
    stats: stats,
    setEnabled: function (enabled) {
      CONFIG.enabled = !!enabled;
      for (var i = 0; i < allStates.length; i++) {
        if (enabled) updateState(allStates[i], null);
        else restoreAll(allStates[i], "disabled");
      }
    }
  };
})(typeof window !== "undefined" ? window : this);
