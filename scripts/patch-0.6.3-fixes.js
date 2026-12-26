#!/usr/bin/env node
/* Apply the 0.5.2 lag fixes to the 0.6.3 bundles in dist/.
 *
 * The official 0.6.3 assets stay untouched in the repo. This script runs after
 * scripts/build-site.js and patches only the deployable copy:
 *   - track streaming hooks around the track mesh builder;
 *   - the iPad 30 fps loop cap hook and the realism layer's render hook;
 *   - the arcade stage 2 layer: chase camera rig hook (arcade.js), low warm
 *     sun, warm horizon sky and longer, softer shadows;
 *   - the materials stage 3 layer (materials.js): sky cubemap reflections,
 *     clear-coat car paint, glass, chrome, rubber and trim, glossy asphalt
 *     with a generated texture and painted lane lines;
 *   - the scenery stage 4 layer (scenery.js): coloured kerbs, sponsor boards,
 *     tyre walls, marshal posts, grandstands and floodlights on the track,
 *     trees and a city skyline on the horizon, distance fog and a warm
 *     horizon haze band in the sky shader;
 *   - the speed effects stage 5 layer (speedfx.js): off-track dust, contact
 *     sparks, brighter brake and rear lights, and quality scaling of the
 *     chase camera rig and speed effects;
 *   - keyframe replay storage and one interpolated state per rendered frame;
 *   - ghost play that waits for a slow worker instead of ending the ghost;
 *   - keyframe sampling in the ghost worker;
 *   - a start reset that rewinds the ghost cars instead of rebuilding them;
 *   - a bounded paint-texture pool that lets a rebuilt car reuse its texture;
 *   - a paint canvas released after the GPU has the pixels (iPad only);
 *   - a cached compressed track string, so a reset stops deflating the track.
 *
 * Every replacement must match exactly once, so a new game build fails loudly
 * instead of shipping a half-patched bundle.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const repoRoot = path.resolve(__dirname, "..");
const mainPath = path.join(repoRoot, "dist", "main.bundle.js");
const workerPath = path.join(repoRoot, "dist", "simulation_worker.bundle.js");

function replaceOnce(source, from, to, label) {
  const count = source.split(from).length - 1;
  if (count === 1) {
    // Some fixes insert a method immediately before the text they match, so
    // the old text stays inside the new one. That single match is the patch
    // itself; applying it again would duplicate the method.
    if (from !== to && source.split(to).length - 1 === 1) {
      const at = source.indexOf(to);
      const fromAt = source.indexOf(from);
      if (fromAt >= at && fromAt + from.length <= at + to.length) {
        return source;
      }
    }
    return source.replace(from, to);
  }
  // A bundle that already carries the fix needs nothing done to it. This keeps
  // the script repeatable when the repo bundle was shipped patched.
  if (count === 0 && from !== to && source.split(to).length - 1 === 1) {
    return source;
  }
  throw new Error(`${label}: expected 1 match, found ${count}`);
}

const TRACK_FROM =
  'const l=new y.ZLX(n.geometry,n.material,o.length);l.matrixAutoUpdate=!1,l.matrixWorldAutoUpdate=!1,l.frustumCulled=!1,l.castShadow=i,l.receiveShadow=!0;for(let e=0;e<o.length;++e)l.setMatrixAt(e,o[e].matrix);if((0,A.gn)(this,a,"f").scene.add(l),(0,A.gn)(this,p,"f").push({trackPartId:e.configuration.id,color:t,mesh:l}),null!=r){const n=new M.t(l,r);n.update(new y.Zcv(new y.Pq0(0,1,0),0),s),(0,A.gn)(this,a,"f").scene.add(n),(0,A.gn)(this,p,"f").push({trackPartId:e.configuration.id,color:t,mesh:n})}';

const TRACK_TO =
  'const l=new y.ZLX(n.geometry,n.material,o.length);l.matrixAutoUpdate=!1,l.matrixWorldAutoUpdate=!1,l.frustumCulled=!1,l.castShadow=i,l.receiveShadow=!0;for(let e=0;e<o.length;++e)l.setMatrixAt(e,o[e].matrix);window.PolyTrackScenery&&window.PolyTrackScenery.group&&window.PolyTrackScenery.group((0,A.gn)(this,a,"f"),e,n,o);let shadowMesh=null;if(null!=r){shadowMesh=new M.t(l,r);shadowMesh.update(new y.Zcv(new y.Pq0(0,1,0),0),s)}const streamed=!!(window.PolyTrackTrack&&window.PolyTrackTrack.register((0,A.gn)(this,a,"f"),l,shadowMesh,o));streamed||(0,A.gn)(this,a,"f").scene.add(l),(0,A.gn)(this,p,"f").push({trackPartId:e.configuration.id,color:t,mesh:l}),null!=shadowMesh&&(streamed||(0,A.gn)(this,a,"f").scene.add(shadowMesh),(0,A.gn)(this,p,"f").push({trackPartId:e.configuration.id,color:t,mesh:shadowMesh}))';

// The game rebuilds only the part types and colours that changed (an editor
// edit, a colour change). Its own mesh list still owns every mesh, streamed or
// not, so refreshMeshes removes only those groups. The streamer must drop just
// the rebuilt mesh's group; releasing the whole scene there removed every
// unchanged group from the scene, so an edit left only the edited block type
// visible. A full clear, which also disposes every mesh in the list, releases
// the streamer state.
const CLEAR_FROM = 'clear(){(0,A.gn)(this,l,"f").length=0';
const CLEAR_TO =
  'clear(){window.PolyTrackTrack&&window.PolyTrackTrack.release((0,A.gn)(this,a,"f")),window.PolyTrackScenery&&window.PolyTrackScenery.clear&&window.PolyTrackScenery.clear((0,A.gn)(this,a,"f"));(0,A.gn)(this,l,"f").length=0';

const REMOVE_MESH_FROM =
  '(e||o?.has(r)||r==t&&o?.has(x.A.Default))&&(s.dispose(),(0,A.gn)(this,a,"f").scene.remove(s),(0,A.gn)(this,p,"f").splice(n,1),--n)';
const REMOVE_MESH_TO =
  '(e||o?.has(r)||r==t&&o?.has(x.A.Default))&&(window.PolyTrackTrack&&window.PolyTrackTrack.removeMesh&&window.PolyTrackTrack.removeMesh((0,A.gn)(this,a,"f"),s),s.dispose(),(0,A.gn)(this,a,"f").scene.remove(s),(0,A.gn)(this,p,"f").splice(n,1),--n)';

const PLAY_FROM =
  'if(!e.hasEnded){const t=(0,R.gn)(this,Xr,"f").getTime().numberOfFrames;for(let n=e.car.getTime().numberOfFrames+1;n<=t;n++){const t=e.replay?.replay.getFrame(n);if(null==t){e.hasEnded=!0,e.car.setVisible(!1);break}e.car.setCarState(t,!1)}e.car.update(n)}';

const PLAY_TO =
  'if(!e.hasEnded){const t=(0,R.gn)(this,Xr,"f").getTime().numberOfFrames,n=e.replay?.replay.sample(t);if(null==n){const lastFrame=null!=e.maxFrames?e.maxFrames:null;null==e.carId&&null!=lastFrame&&e.loadedFrames>=lastFrame&&t>lastFrame&&(e.hasEnded=!0,e.car.setVisible(!1))}else e.car.setCarState(n,!n.smooth);e.car.update(t)}';

const WATCH_FROM =
  'kg=function(e){for(const t of(0,R.gn)(this,sg,"f"))if(t.car.getTime().numberOfFrames!=e){const n=t.replay.getFrame(e);null!=n&&t.car.setCarState(n,n.frames!=t.car.getTime().numberOfFrames&&n.frames!=t.car.getTime().numberOfFrames+1)}};';

const WATCH_TO =
  'kg=function(e){for(const t of(0,R.gn)(this,sg,"f"))if(t.car.getTime().numberOfFrames!=e){const n=t.replay.sample(e);null!=n&&t.car.setCarState(n,!n.smooth)}};';

// A start reset disposes the player car and builds a new one. Each new car
// rasterised a fresh 2048x2048 paint canvas and uploaded it: 16 MiB of canvas
// memory plus about 21 MiB of graphics memory per reset. On iPad Safari the
// canvas memory runs out and the tab reloads. Keep the texture for the style
// that is racing, so the rebuilt car reuses it. Only one unused texture is
// kept, so the garage's 16 pattern previews cannot fill the pool the way the
// old unbounded cache did; a texture is freed as soon as it is evicted and no
// car holds it.
const TEXTURE_START_FROM =
  'Oe=function(e,t,n,ln){if(null==B.patterns)throw new Error("Car patterns are not loaded yet");const cv=document.createElement("canvas");';

const TEXTURE_START_TO =
  'Oe=function(e,t,n,ln){if(null==B.patterns)throw new Error("Car patterns are not loaded yet");' +
  'const carTexState=window.PolyTrackCarTexturePool||(window.PolyTrackCarTexturePool={clock:0,maxFree:1});' +
  'const carTexPoolFor=function(r){const m=carTexState.renderers||(carTexState.renderers=new WeakMap);let p=m.get(r);return null==p&&(p=new Map,m.set(r,p)),p};' +
  'const carTexKey=function(pattern,name,style){const type=style&&style.liveryType||0;return String(pattern)+"|"+type+"|"+(style&&style.liveryPlacement||0)+"|"+(1==type?String(style.liveryNumber||0):2==type?String(name||"").toUpperCase().slice(0,12):"")};' +
  'const carTexTrim=function(r){const p=carTexPoolFor(r);let oldest=null,free=0;for(const entry of p.values())0==entry.refs&&(free++,null==oldest||entry.freeAt<oldest.freeAt)&&(oldest=entry);if(free>carTexState.maxFree&&null!=oldest){for(const[key,entry]of p)if(entry===oldest){p.delete(key);break}oldest.realDispose.call(oldest.texture)}};' +
  'const carTexRelease=function(r,entry){entry.refs=Math.max(0,entry.refs-1),0==entry.refs&&(entry.freeAt=++carTexState.clock,carTexTrim(r))};' +
  'const carTexPool=carTexPoolFor(e),carTexCacheKey=carTexKey(t,ln,n),carTexCached=carTexPool.get(carTexCacheKey);if(null!=carTexCached)return carTexCached.refs+=1,carTexCached.texture;' +
  'const cv=document.createElement("canvas");';

const TEXTURE_END_FROM =
  'else console.error("Failed to get 2d-context for car texture");return tex},Ve=function(e){';

const TEXTURE_END_TO =
  'else console.error("Failed to get 2d-context for car texture");const carTexEntry={texture:tex,refs:1,freeAt:0,realDispose:tex.dispose};tex.dispose=function(){carTexRelease(e,carTexEntry)};return carTexPool.set(carTexCacheKey,carTexEntry),tex},Ve=function(e){';

// A new car sends the whole track to the physics worker as a deflate-compressed
// string. Building that string cost a pass over every part plus two deflate
// runs (level 9), and a start reset builds a car, so every reset repeated it.
// Keep the string on the track object and drop it whenever the track changes:
// adding a part, setting the environment or setting the sun direction already
// clears the cached track id at the same three points.
const TRACK_SAVE_FROM =
  'toSaveString(){const e=(0,d.gn)(this,i,"m",h).call(this),t=new u.Ay.Deflate({level:9,windowBits:9,memLevel:9});t.push(e,!0);const n=g.l(t.result),a=new u.Ay.Deflate({level:9,windowBits:15,memLevel:9});return a.push(n,!0),g.l(a.result)}toExportString(e){';

const TRACK_SAVE_TO =
  'toSaveString(){if(null!=this.__polyTrackSaveString)return this.__polyTrackSaveString;const e=(0,d.gn)(this,i,"m",h).call(this),t=new u.Ay.Deflate({level:9,windowBits:9,memLevel:9});t.push(e,!0);const n=g.l(t.result),a=new u.Ay.Deflate({level:9,windowBits:15,memLevel:9});a.push(n,!0);return this.__polyTrackSaveString=g.l(a.result)}toExportString(e){';

const TRACK_ENV_FROM =
  'set environment(e){(0,d.GG)(this,a,null,"f"),(0,d.GG)(this,r,e,"f")}';
const TRACK_ENV_TO =
  'set environment(e){(0,d.GG)(this,a,null,"f"),this.__polyTrackSaveString=null,(0,d.GG)(this,r,e,"f")}';

const TRACK_SUN_FROM =
  'set sunDirection(e){(0,d.GG)(this,a,null,"f"),(0,d.GG)(this,s,e.clone(),"f")}';
const TRACK_SUN_TO =
  'set sunDirection(e){(0,d.GG)(this,a,null,"f"),this.__polyTrackSaveString=null,(0,d.GG)(this,s,e.clone(),"f")}';

const TRACK_PART_FROM =
  'addPart(e,t,n,i,r,s,c,h,u){(0,d.GG)(this,a,null,"f");const f={';
const TRACK_PART_TO =
  'addPart(e,t,n,i,r,s,c,h,u){(0,d.GG)(this,a,null,"f");this.__polyTrackSaveString=null;const f={';

// A start reset rewinds the ghost cars instead of disposing and rebuilding
// them, which allocated two cameras, a particle buffer, four skid trails and
// six mesh and material clones per ghost on the reset frame.
const RESET_FROM =
  'for(const e of(0,R.gn)(this,Yr,"f")){null!=e.car&&(e.car.dispose(),e.car=null);const t=(0,R.gn)(this,ar,"f").getStartTransform();';

// Only a replay that belongs to the current recording may be rewound; a
// different ghost must go through the swap and rebuild below.
const RESET_TO =
  'for(const e of(0,R.gn)(this,Yr,"f")){if(null!=e.car&&null!=e.replay&&e.settings.recording==e.replay.recording){const r=e.replay.replay.sample(0);if(null!=r){e.car.setCarState(r,!0),e.car.setVisible(!0),e.car.isPaused=!1,e.hasEnded=!1,e.loadedFrames=0;continue}}null!=e.car&&(e.car.dispose(),e.car=null);const t=(0,R.gn)(this,ar,"f").getStartTransform();';

// The track panel can mix the player's saved best ghost into a list of
// leaderboard opponents. The saved best is local, so a mirror run still works
// while it is pending or unverified. The switch is on by default and is
// remembered in localStorage. The total is 10 ghosts including the player.
const OWN_GHOST_ROW_FROM = 'd.className="button main",o&&';
const OWN_GHOST_ROW_TO =
  'd.className="button main",d.dataset.recordingId=l,o&&';

const OWN_GHOST_CAP_FROM = '(0,R.gn)(this,el,"f").length<10&&';
const OWN_GHOST_CAP_TO =
  '(0,R.gn)(this,el,"f").length<(null!=this.selectionLimit?this.selectionLimit:10)&&';

const OWN_GHOST_METHOD_FROM = '}dispose(){(0,R.gn)(this,qo,"f")?.cancel()';
const OWN_GHOST_METHOD_TO =
  "}setSelectionLimit(e){this.selectionLimit=e;const t=(0,R.gn)(this,el,\"f\");if(t.length>e){const n=t.slice(e);(0,R.GG)(this,el,t.slice(0,e),\"f\");for(const t of n){const n=(0,R.gn)(this,Oo,\"f\").querySelector('[data-recording-id=\"'+t.recordingId+'\"]');null!=n&&n.classList.remove(\"selected\")}(0,R.gn)(this,Do,\"f\").call(this,(0,R.gn)(this,el,\"f\"))}}dispose(){(0,R.gn)(this,qo,\"f\")?.cancel()";

const OWN_GHOST_SETUP_FROM =
  'const b=a.getRecord(i.profileSlot,u);(0,R.GG)(this,bl,new ol(';
const OWN_GHOST_SETUP_TO =
  'const b=a.getRecord(i.profileSlot,u);let includeOwnGhost=!0;try{includeOwnGhost="0"!==localStorage.getItem("polyrace-include-own-ghost")}catch(e){}this.includeOwnGhost=includeOwnGhost&&null!=b&&null!=b.recording;const makeOwnGhost=()=>{if(null==b||null==b.recording)return null;const e=i.getCurrentUserProfile();return{recording:b.recording,carStyle:e.carStyle,nickname:e.nickname,time:b.time,isSelf:!0}};(0,R.GG)(this,bl,new ol(';

const OWN_GHOST_LIMIT_FROM =
  '})),"f"),(0,R.GG)(this,ml,document.createElement("div"),"f")';
const OWN_GHOST_LIMIT_TO =
  '})),"f"),(0,R.gn)(this,bl,"f").setSelectionLimit(this.includeOwnGhost?9:10),(0,R.GG)(this,ml,document.createElement("div"),"f")';

const OWN_GHOST_TOGGLE_FROM =
  '(0,R.GG)(this,Al,document.createElement("div"),"f"),(0,R.gn)(this,Al,"f").className="opponents-container",(0,R.gn)(this,ml,"f").appendChild((0,R.gn)(this,Al,"f")),(0,R.GG)(this,yl,';
const OWN_GHOST_TOGGLE_TO =
  '(0,R.GG)(this,Al,document.createElement("div"),"f"),(0,R.gn)(this,Al,"f").className="opponents-container",(0,R.gn)(this,ml,"f").appendChild((0,R.gn)(this,Al,"f")),null!=b&&null!=b.recording&&(()=>{const e=document.createElement("label");e.className="include-own-ghost";const t=document.createElement("input");t.type="checkbox",t.checked=this.includeOwnGhost;const c=document.createElement("span");c.className="check",c.setAttribute("aria-hidden","true");const n=document.createElement("span");n.className="text",n.textContent="Include my ghost",e.appendChild(t),e.appendChild(c),e.appendChild(n),(0,R.gn)(this,ml,"f").appendChild(e),t.addEventListener("change",(()=>{this.includeOwnGhost=t.checked;try{localStorage.setItem("polyrace-include-own-ghost",t.checked?"1":"0")}catch(e){}(0,R.gn)(this,bl,"f").setSelectionLimit(t.checked?9:10)}))})(),(0,R.GG)(this,yl,';

const OWN_GHOST_WATCH_FROM =
  'const e=(0,R.gn)(this,kl,"f");if(e.length>0)A((0,R.gn)(this,hl,"f").getRecordings(e.map((e=>e.recordingId))).then((t=>{if(t.some((e=>null==e)))throw new Error("Failed to load at least one recording.");return t.filter((e=>null!=e)).map(((t,n)=>({recording:t.recording,carStyle:t.carStyle,nickname:e[n].nickname,time:t.time,isSelf:e[n].isSelf})))})));else{const e=a.getRecord(i.profileSlot,u);if(null!=e){const t=i.getCurrentUserProfile();y([{recording:e.recording,carStyle:t.carStyle,nickname:t.nickname,time:e.time,isSelf:!0}])}}';
const OWN_GHOST_WATCH_TO =
  'const e=(0,R.gn)(this,kl,"f"),o=this.includeOwnGhost?makeOwnGhost():null,s=null!=o?e.filter((e=>!e.isSelf)).slice(0,9):e;if(s.length>0)A((0,R.gn)(this,hl,"f").getRecordings(s.map((e=>e.recordingId))).then((e=>{if(e.some((e=>null==e)))throw new Error("Failed to load at least one recording.");return e.filter((e=>null!=e)).map(((e,t)=>({recording:e.recording,carStyle:e.carStyle,nickname:s[t].nickname,time:e.time,isSelf:s[t].isSelf}))).concat(null!=o?[o]:[])})));else if(null!=b){const e=makeOwnGhost();null!=e&&y([e])}';

const OWN_GHOST_PLAY_FROM =
  'const e=(0,R.gn)(this,kl,"f");if(e.length>0)m((0,R.gn)(this,hl,"f").getRecordings(e.map((e=>e.recordingId))).then((t=>{if(t.some((e=>null==e)))throw new Error("Failed to load at least one recording.");return t.filter((e=>null!=e)).map(((t,n)=>({recording:t.recording,carStyle:t.carStyle,nickname:e[n].nickname,time:t.time,isSelf:e[n].isSelf})))})));else{const e=a.getRecord(i.profileSlot,u);if(null!=e){const t=i.getCurrentUserProfile();v([{recording:e.recording,carStyle:t.carStyle,nickname:t.nickname,time:e.time,isSelf:!0}])}else v([])}';
const OWN_GHOST_PLAY_TO =
  'const e=(0,R.gn)(this,kl,"f"),o=this.includeOwnGhost?makeOwnGhost():null,s=null!=o?e.filter((e=>!e.isSelf)).slice(0,9):e;if(s.length>0)m((0,R.gn)(this,hl,"f").getRecordings(s.map((e=>e.recordingId))).then((e=>{if(e.some((e=>null==e)))throw new Error("Failed to load at least one recording.");return e.filter((e=>null!=e)).map(((e,t)=>({recording:e.recording,carStyle:e.carStyle,nickname:s[t].nickname,time:e.time,isSelf:s[t].isSelf}))).concat(null!=o?[o]:[])})));else if(null!=b){const e=makeOwnGhost();null!=e?v([e]):v([])}else v([])';

// The local ghost sits in the same list as the leaderboard ghosts. Append
// "(You)" to its displayed name in the Watch graph and the timer so it is easy
// to pick out. The stored nickname stays unchanged.
const OWN_GHOST_GRAPH_NAME_FROM =
  '(0,R.gn)(this,sg,"f").map((e=>({name:e.settings.nickname,replay:e.replay})))';
const OWN_GHOST_GRAPH_NAME_TO =
  '(0,R.gn)(this,sg,"f").map((e=>({name:e.settings.nickname+(e.settings.isSelf?" (You)":""),replay:e.replay})))';

const OWN_GHOST_TIMER_NAME_FROM =
  '(0,R.gn)(this,vg,"f").nickname=(0,R.gn)(this,sg,"f")[(0,R.gn)(this,rg,"f")].settings.nickname}:null';
const OWN_GHOST_TIMER_NAME_TO =
  '(0,R.gn)(this,vg,"f").nickname=(0,R.gn)(this,sg,"f")[(0,R.gn)(this,rg,"f")].settings.nickname+((0,R.gn)(this,sg,"f")[(0,R.gn)(this,rg,"f")].settings.isSelf?" (You)":"")}:null';

const OWN_GHOST_TIMER_SETUP_FROM =
  '(0,R.gn)(this,vg,"f").nickname=(0,R.gn)(this,sg,"f")[(0,R.gn)(this,rg,"f")].settings.nickname,(0,R.gn)(this,vg,"f").setOverridePosition';
const OWN_GHOST_TIMER_SETUP_TO =
  '(0,R.gn)(this,vg,"f").nickname=(0,R.gn)(this,sg,"f")[(0,R.gn)(this,rg,"f")].settings.nickname+((0,R.gn)(this,sg,"f")[(0,R.gn)(this,rg,"f")].settings.isSelf?" (You)":""),(0,R.gn)(this,vg,"f").setOverridePosition';

// Ghosts used to simulate 10,000 frames past the end of their recording. Two
// seconds is enough for a slow worker to catch up.
const GHOST_MARGIN_FROM = 'vs.set(this,void 0),As.set(this,1e4),';
const GHOST_MARGIN_TO = 'vs.set(this,void 0),As.set(this,120),';

// Release the ghost worker car as soon as the recording finishes, even when
// the finish frame falls short of the padded target.
const GHOST_RELEASE_FROM = 't.frames>=n&&null!=e.carId&&(';
const GHOST_RELEASE_TO = '(t.frames>=n||null!=t.finishFrames)&&null!=e.carId&&(';

// A 2048x2048 canvas is 16 MiB of page memory. After the first upload the GPU
// has the pixels, and the game rebuilds the texture after a lost WebGL context
// (the car's context-restored listener calls createTexture again). car-memory.js
// sets the flag on iPad only; every other device keeps the canvas.
const CAR_CANVAS_FROM = 'tex.anisotropy=e.getMaxAnisotropy(),tex.needsUpdate=!0;';

const CAR_CANVAS_TO =
  'tex.anisotropy=e.getMaxAnisotropy(),tex.needsUpdate=!0,tex.onUpdate=function(t){try{const m=window.PolyTrackCarMemory;m&&m.releaseCanvas&&t.image&&(t.image.width=0,t.image.height=0,m.released=(m.released||0)+1)}catch(e){}};';

// The game asks for a frame every time the display refreshes. A full-quality
// 60 fps scene keeps the iPad GPU pinned and the fanless chassis hot. The
// car-memory.js gate runs the game's animation callback at 30 fps by default;
// ?fps=60 restores the old rate. Only the game loop is capped; the renderer,
// resolution, textures, shadow quality and antialiasing are untouched.
const FRAME_CAP_FROM =
  'setAnimationLoop(e){(0,i.gn)(this,S,"f").setAnimationLoop(e)}';
const FRAME_CAP_TO =
  'setAnimationLoop(e){const cap=window.PolyTrackFrameCap;if(cap&&cap.wrap)e=cap.wrap(e);(0,i.gn)(this,S,"f").setAnimationLoop(e)}';

// The render wrapper's one renderer.render(scene, camera) call is the whole
// game's render path (menus, races, editor; preview renderers included). The
// realism layer gets first refusal on every frame and falls back to the plain
// call whenever it is missing, off, at its lowest rung or broken. `a` is the
// Three.js namespace already in scope in this method.
const RENDER_FROM =
  '(0,i.gn)(this,y,"m",G).call(this),(0,i.gn)(this,S,"f").render((0,i.gn)(this,E,"f"),(0,i.gn)(this,M,"f"))}addMaterial(e){';
const RENDER_TO =
  '(0,i.gn)(this,y,"m",G).call(this),window.PolyTrackMaterials&&window.PolyTrackMaterials.scene&&window.PolyTrackMaterials.scene((0,i.gn)(this,E,"f"),a),window.PolyTrackScenery&&window.PolyTrackScenery.render&&window.PolyTrackScenery.render((0,i.gn)(this,S,"f"),(0,i.gn)(this,E,"f"),(0,i.gn)(this,M,"f"),a),window.PolyTrackSpeedFx&&window.PolyTrackSpeedFx.frame&&window.PolyTrackSpeedFx.frame((0,i.gn)(this,S,"f"),(0,i.gn)(this,E,"f"),(0,i.gn)(this,M,"f"),a),window.PolyTrackRealism&&window.PolyTrackRealism.render?window.PolyTrackRealism.render((0,i.gn)(this,S,"f"),(0,i.gn)(this,E,"f"),(0,i.gn)(this,M,"f"),a):(0,i.gn)(this,S,"f").render((0,i.gn)(this,E,"f"),(0,i.gn)(this,M,"f"))}addMaterial(e){';

// Stage 5 speed effects: two small read-only hooks on the car (its brake light
// material and the end of its own update) so speedfx.js can glow the brake
// lights, throw dust from off-track wheels and sparks from hard contacts.
// `this` is the car; `e` in the update hook is the frame time.
const SPEEDFX_BRAKE_FROM =
  'else if("BrakeLight"==e.name){if(!(e instanceof c._4j))throw new Error("Brake light material must be MeshStandardMaterial");(0,l.GG)(this,ke,e,"f")}';
const SPEEDFX_BRAKE_TO =
  'else if("BrakeLight"==e.name){if(!(e instanceof c._4j))throw new Error("Brake light material must be MeshStandardMaterial");(0,l.GG)(this,ke,e,"f"),window.PolyTrackSpeedFx&&window.PolyTrackSpeedFx.brakeMaterial&&window.PolyTrackSpeedFx.brakeMaterial(e,this)}';
const SPEEDFX_CAR_FROM =
  '(0,l.gn)(this,D,"m",tt).call(this,(0,l.gn)(this,te,"f").brakeLightEnabled)}updateCameras(e){';
const SPEEDFX_CAR_TO =
  '(0,l.gn)(this,D,"m",tt).call(this,(0,l.gn)(this,te,"f").brakeLightEnabled),window.PolyTrackSpeedFx&&window.PolyTrackSpeedFx.car&&window.PolyTrackSpeedFx.car(this,(0,l.gn)(this,te,"f"),e)}updateCameras(e){';

// Stage 3 materials: one small hook per place that creates a material.
//
// Cars: the game clones the car's glTF materials per mesh in one function and
// then checks them by name ("Main", "Metal", ...). The hook swaps every clone
// for the upgraded material (clear-coat paint, glass cabin, chrome rims, rough
// tyres, satin trim) before those name checks run, keeping the same names so
// paint patterns, style colours and brake lights keep working. `c` is the
// Three namespace in scope there; the fallback is the clone itself.
const CAR_MAT_FROM = 'for(const e of t)if("Main"==e.name){if(!(e instanceof c._4j))throw';
const CAR_MAT_TO =
  'for(let ci=0;ci<t.length;ci++)t[ci]=window.PolyTrackMaterials&&window.PolyTrackMaterials.carMaterial?window.PolyTrackMaterials.carMaterial(t[ci],c):t[ci];Array.isArray(e.material)||(e.material=t[0]);for(const e of t)if("Main"==e.name){if(!(e instanceof c._4j))throw';

// Track: the shared track part material was a matte Lambert material. The
// hook builds a glossy standard material instead (falls back to Lambert) and
// registers its lane-line variant with the renderer so shadows apply to both.
// `M` is the Three namespace and `e` the renderer wrapper in that method.
const TRACK_MAT_FROM = 'const r=new M.G_z({vertexColors:!0});e.addMaterial(r)';
const TRACK_MAT_TO =
  'const r=window.PolyTrackMaterials&&window.PolyTrackMaterials.track?window.PolyTrackMaterials.track(M):new M.G_z({vertexColors:!0});e.addMaterial(r),window.PolyTrackMaterials&&window.PolyTrackMaterials.registerTrack&&window.PolyTrackMaterials.registerTrack(r,e,M),window.PolyTrackScenery&&window.PolyTrackScenery.init&&window.PolyTrackScenery.init(M,e)';

// Each track part type picks its material here (`e` is the part configuration
// with its model list). Road straights, slopes, start and finish get the lane
// variant; turns, junctions, wide roads, blocks and walls keep the base one.
const TRACK_PART_MESH_FROM = 'const o=vu.ec(a),c=new M.eaF(o,r);t.colors.set(n.id,c),l??(l=a)';
const TRACK_PART_MESH_TO =
  'const o=vu.ec(a),c=new M.eaF(o,window.PolyTrackMaterials&&window.PolyTrackMaterials.partMaterial?window.PolyTrackMaterials.partMaterial(r,e):r);t.colors.set(n.id,c),l??(l=a)';

// Stage 2 arcade look: chase camera rig (arcade.js) and the lighting/sky tuning.
//
// Camera: the game's chase camera class (module 641) ends its update by
// moving the camera and saving the previous target. The hook right after that
// hands the finished camera to arcade.js, which lowers it, widens the field of
// view with speed, rolls it into corners and adds a subtle top-speed shake.
// With arcade.js missing or off, the game's own camera stays untouched.
const CAMERA_FROM =
  '(0,l.gn)(this,v,"f").updateMatrix(),(0,l.gn)(this,A,"f").set(t.x-s.x*o,t.y-s.y*o,t.z-s.z*o)}get camera(){return(0,l.gn)(this,v,"f")}}g=x,';
const CAMERA_TO =
  '(0,l.gn)(this,v,"f").updateMatrix(),(0,l.gn)(this,A,"f").set(t.x-s.x*o,t.y-s.y*o,t.z-s.z*o),window.PolyTrackArcade&&window.PolyTrackArcade.camera&&window.PolyTrackArcade.camera((0,l.gn)(this,v,"f"),e,t,n,i,s,(0,l.gn)(this,y,"f"))}get camera(){return(0,l.gn)(this,v,"f")}}g=x,';

// Low sun: the sun position went from 38 degrees (y .78) to about 19.5 degrees
// (y .34). One function feeds the sun light, the sky sun and the track's baked
// light, so they all agree. Same azimuth from the track's sun setting.
const SUN_FROM = 'return new r.Pq0(t,.78,n).normalize()';
const SUN_TO = 'return new r.Pq0(t,.34,n).normalize()';

// Stronger warm sun (0xFFC880, 8) in place of white 4.7, for both the plain
// directional light and the cascaded shadow lights. Cooler, slightly weaker
// ambient (cool blue sky, warm ground bounce, 3.8) gives more contrast in
// shadows while the lit ground keeps about its old brightness.
const SUN_LIGHT_FROM =
  'null==(0,i.gn)(this,P,"f")&&((0,i.GG)(this,P,new a.ZyN(16777215,4.7),"f")';
const SUN_LIGHT_TO =
  'null==(0,i.gn)(this,P,"f")&&((0,i.GG)(this,P,new a.ZyN(16763008,8),"f")';
const HEMI_FROM = '(0,i.gn)(this,E,"f").add(new a.dth(3891597,11714755,4.7))';
const HEMI_TO = '(0,i.gn)(this,E,"f").add(new a.dth(5929144,14196848,3.8))';
const CSM_LIGHT_FROM = 'lightIntensity:4.7,camera:(0,i.gn)(this,M,"f")';
const CSM_LIGHT_TO = 'lightIntensity:8,camera:(0,i.gn)(this,M,"f")';

// Softer, a little darker shadows: the renderer uses PCF shadow maps, where
// shadow.radius spreads the same fixed tap pattern (no extra samples on iPad).
const BASIC_SHADOW_FROM =
  '(0,i.gn)(this,P,"f").shadow.normalBias=.03,(0,i.gn)(this,P,"f").shadow.intensity=.6}';
const BASIC_SHADOW_TO =
  '(0,i.gn)(this,P,"f").shadow.normalBias=.03,(0,i.gn)(this,P,"f").shadow.intensity=.72,(0,i.gn)(this,P,"f").shadow.radius=3}';
const CSM_SHADOW_FROM = 'for(const e of s.lights)e.shadow.intensity=.6;return s';
const CSM_SHADOW_TO =
  'for(const e of s.lights)e.shadow.intensity=.72,e.shadow.radius=3.5,e.color.setHex(16763008);return s';

// Warm haze for distance fog (was pale blue 0x9BD1FF).
const FOG_FROM = 'fog=new a.jUj(10211839,0,b.maxViewDistance)';
const FOG_TO = 'fog=new a.jUj(15905155,0,b.maxViewDistance)';

// Sky shader: warm golden horizon (1.0, 0.62, 0.30), a pale peach mid band
// (0.95, 0.82, 0.74) so the warm horizon blends into the blue zenith
// (0.10, 0.40, 0.86) without a muddy purple zone, a warm glow around the sun
// and a warm sun disc. Cloud light turns warm and the cloud cover is thinner.
const SKY_BAND_FROM =
  'vec3 horizonColor = vec3(255.0 / 255.0, 255.0 / 255.0, 255.0 / 255.0);\\n\\t\\t\\t\\t\\tvec3 zenithColor = vec3(5.0 / 255.0, 140.0 / 255.0, 255.0 / 255.0);\\n\\t\\t\\t\\t\\tfloat h = pow(clamp(fPos.y / 1000000.0, 0.01, 1.0), 0.2);\\n\\t\\t\\t\\t\\tvec3 skyColor = zenithColor * h + horizonColor * (1.0 - h);';
const SKY_BAND_TO =
  'vec3 horizonColor = vec3(1.0, 0.62, 0.30);\\n\\t\\t\\t\\t\\tvec3 midColor = vec3(0.95, 0.82, 0.74);\\n\\t\\t\\t\\t\\tvec3 zenithColor = vec3(0.10, 0.40, 0.86);\\n\\t\\t\\t\\t\\tfloat h = pow(clamp(fPos.y / 1000000.0, 0.01, 1.0), 0.35);\\n\\t\\t\\t\\t\\tvec3 skyColor = mix(horizonColor, midColor, smoothstep(0.0, 0.45, h));\\n\\t\\t\\t\\t\\tskyColor = mix(skyColor, zenithColor, smoothstep(0.35, 0.9, h));';
const SKY_SUN_FROM =
  'vec3 normal = normalize(-fPos);\\n\\t\\t\\t\\t\\tfloat sun = pow(max(0.0, max(0.0, dot(normal, sunPosition)) - 0.999), 4.0) * 60000000000.0;\\n\\t\\t\\t\\t\\tvec3 sunColor = vec3(20.0 * sun, 20.0 * sun, 19.0 * sun);';
const SKY_SUN_TO =
  'vec3 normal = normalize(-fPos);\\n\\t\\t\\t\\t\\tfloat sunAmount = max(0.0, dot(normal, sunPosition));\\n\\t\\t\\t\\t\\tskyColor += vec3(1.0, 0.45, 0.15) * pow(sunAmount, 5.0) * 0.45 * (1.0 - 0.65 * h);\\n\\t\\t\\t\\t\\tfloat sun = pow(max(0.0, sunAmount - 0.999), 4.0) * 60000000000.0;\\n\\t\\t\\t\\t\\tvec3 sunColor = vec3(20.0 * sun, 14.0 * sun, 8.0 * sun);';
// Stage 4 scenery: a warm haze band sits on the horizon of the sky dome. The
// band fades out with height above the horizon, so the warm horizon colour
// glows into the lower sky and the distance fog takes the same warm tone.
const SKY_HAZE_FROM = 'skyColor = mix(skyColor, zenithColor, smoothstep(0.35, 0.9, h));';
const SKY_HAZE_TO =
  'skyColor = mix(skyColor, zenithColor, smoothstep(0.35, 0.9, h));float hazeBand = exp(-max(fPos.y, 0.0) / 90000.0); skyColor = mix(skyColor, vec3(1.0, 0.82, 0.60), hazeBand * 0.35);';
const CLOUD_LIGHT_FROM = 'cloudLight:{value:new M.Pq0(.75,.75,.75)}';
const CLOUD_LIGHT_TO = 'cloudLight:{value:new M.Pq0(1,.86,.74)}';
const CLOUD_DENSITY_FROM = 'cloudDensity:{value:.6}';
const CLOUD_DENSITY_TO = 'cloudDensity:{value:.5}';

const REPLAY_FROM =
  'var Kt;Kt=new WeakMap;const qt=class{constructor(){Kt.set(this,[])}push(e){if((0,R.gn)(this,Kt,"f").length>0){if(e.frames!=(0,R.gn)(this,Kt,"f")[(0,R.gn)(this,Kt,"f").length-1].frames+1)throw new Error("Car states are not continuous")}else if(e.frames>0)throw new Error("First frame must be zero");(0,R.gn)(this,Kt,"f").push(e)}getFrame(e){return e>=0&&e<(0,R.gn)(this,Kt,"f").length?(0,R.gn)(this,Kt,"f")[e]:null}getLastFrame(){return 0==(0,R.gn)(this,Kt,"f").length?new xt.A(0):new xt.A((0,R.gn)(this,Kt,"f")[(0,R.gn)(this,Kt,"f").length-1].frames)}};';

const GHOST_STATE_BYTES =
  'const ghostStateBytes=function(e){if(null==e||"object"!=typeof e)return 0;let t=0;for(const n in e){const i=e[n];t+=8,null!=i&&"object"==typeof i?Array.isArray(i)?(t+=24+8*i.length,t+=ghostStateBytes(i)):t+=ghostStateBytes(i):"string"==typeof i?t+=2*i.length:t+=8}return t};';

const REPLAY_CLASS =
  'const qt=class{constructor(){Kt.set(this,[]),this.loadedFrame=0,this.keyframeStep=16,this.scratchA=null,this.scratchB=null,this.scratchFlip=0,this.kept=0,this.retained=0,this.samples=0,this.applied=0,this.snaps=0,this.misses=0,this.diag="undefined"!=typeof window&&!!window.PolyTrackReplayDiag&&(window.PolyTrackReplayDiag.register(this),!0)}push(e){const t=(0,R.gn)(this,Kt,"f");if(t.length>0){if(e.frames<=this.loadedFrame)throw new Error("Car states are not continuous")}else if(e.frames>0)throw new Error("First frame must be zero");this.loadedFrame=Math.max(this.loadedFrame,e.frames),(0===t.length||e.frames-t[t.length-1].frames>=this.keyframeStep||null!=e.finishFrames&&e.frames>t[t.length-1].frames)&&(t.push(e),this.kept++,this.diag&&(this.retained+=ghostStateBytes(e)))}getFrame(e){const t=(0,R.gn)(this,Kt,"f");let n=0,i=t.length-1;if(i<0||e<t[0].frames||e>t[i].frames)return null;for(;n<=i;){const r=n+i>>1;if(t[r].frames===e)return t[r];t[r].frames<e?n=r+1:i=r-1}return null}getLastFrame(){return new xt.A(this.loadedFrame)}stats(){return{frames:this.loadedFrame,keyframes:this.kept,retained:this.retained,calls:this.samples,applied:this.applied,snaps:this.snaps,misses:this.misses}}sample(e){const t=(0,R.gn)(this,Kt,"f");if(this.samples++,0===t.length||e>this.loadedFrame)return this.misses++,null;if(e<=t[0].frames)return this.applied++,t[0];let n=t[t.length-1],i=n;if(e<n.frames){let r=0,a=t.length-1;for(;a-r>1;){const s=r+a>>1;t[s].frames<=e?r=s:a=s}n=t[r],i=t[a]}const r=this.interpolate(n,i,e);return this.applied++,r.smooth||this.snaps++,r}empty(e){return{id:e.id,frames:e.frames,speedKmh:e.speedKmh,steering:e.steering,hasStarted:e.hasStarted,finishFrames:e.finishFrames,nextCheckpointIndex:e.nextCheckpointIndex,hasCheckpointToRespawnAt:e.hasCheckpointToRespawnAt,position:{x:e.position.x,y:e.position.y,z:e.position.z},quaternion:{x:e.quaternion.x,y:e.quaternion.y,z:e.quaternion.z,w:e.quaternion.w},collisionImpulses:e.collisionImpulses,wheelContact:e.wheelContact,wheelSuspensionLength:[0,0,0,0],wheelSuspensionVelocity:e.wheelSuspensionVelocity,wheelDeltaRotation:e.wheelDeltaRotation,wheelSkidInfo:e.wheelSkidInfo,brakeLightEnabled:e.brakeLightEnabled,controls:e.controls,smooth:!0}}slerp(e,t,n,i){let r=t.x*n.x+t.y*n.y+t.z*n.z+t.w*n.w,a=n.x,s=n.y,o=n.z,l=n.w;if(r<0&&(r=-r,a=-a,s=-s,o=-o,l=-l),r>.9995)return e.x=t.x+(a-t.x)*i,e.y=t.y+(s-t.y)*i,e.z=t.z+(o-t.z)*i,void(e.w=t.w+(l-t.w)*i);const c=Math.acos(r),h=Math.sin(c),d=Math.sin((1-i)*c)/h,u=Math.sin(i*c)/h;e.x=t.x*d+a*u,e.y=t.y*d+s*u,e.z=t.z*d+o*u,e.w=t.w*d+l*u}interpolate(e,t,n){null==this.scratchA&&(this.scratchA=this.empty(e),this.scratchB=this.empty(e));this.scratchFlip=1-this.scratchFlip;const i=0===this.scratchFlip?this.scratchA:this.scratchB,r=t.position.x-e.position.x,a=t.position.y-e.position.y,s=t.position.z-e.position.z,o=r*r+a*a+s*s>25;let l=o?1:(n-e.frames)/Math.max(1,t.frames-e.frames);l=Math.max(0,Math.min(1,l)),i.id=t.id,i.frames=n,i.speedKmh=e.speedKmh+(t.speedKmh-e.speedKmh)*l,i.steering=e.steering+(t.steering-e.steering)*l,i.hasStarted=t.hasStarted,i.finishFrames=t.finishFrames,i.nextCheckpointIndex=t.nextCheckpointIndex,i.hasCheckpointToRespawnAt=t.hasCheckpointToRespawnAt,i.collisionImpulses=t.collisionImpulses,i.wheelContact=t.wheelContact,i.wheelSuspensionVelocity=t.wheelSuspensionVelocity,i.wheelDeltaRotation=t.wheelDeltaRotation,i.wheelSkidInfo=t.wheelSkidInfo,i.brakeLightEnabled=t.brakeLightEnabled,i.controls=t.controls,i.position.x=e.position.x+r*l,i.position.y=e.position.y+a*l,i.position.z=e.position.z+s*l,this.slerp(i.quaternion,e.quaternion,t.quaternion,l);for(let c=0;c<4;c++)i.wheelSuspensionLength[c]=e.wheelSuspensionLength[c]+(t.wheelSuspensionLength[c]-e.wheelSuspensionLength[c])*l;return i.smooth=!o,i}};';

function patchMain(source) {
  source = replaceOnce(source, TRACK_FROM, TRACK_TO, "track stream mesh hook");
  source = replaceOnce(source, CLEAR_FROM, CLEAR_TO, "track stream release on clear");
  source = replaceOnce(source, REMOVE_MESH_FROM, REMOVE_MESH_TO, "track stream incremental rebuild hook");
  source = replaceOnce(
    source,
    REPLAY_FROM,
    "var Kt;Kt=new WeakMap;" +
      GHOST_STATE_BYTES +
      REPLAY_CLASS +
      'if(location.search.includes("replaytest"))window.__PolyTrackReplayBuffer=qt;',
    "replay keyframe buffer"
  );
  source = replaceOnce(
    source,
    'n.token==t.token&&n.nickname==t.nickname&&n.countryCode==t.countryCode&&n.carStyle.serialize()==t.carStyle.serialize()&&(this.setNickname(e.nickname),this.setCountryCode(e.countryCode),this.setCarStyle(e.carStyle),this.setIsVerifier(e.isVerifier))',
    'n.token==t.token&&n.nickname==t.nickname&&n.countryCode==t.countryCode&&n.carStyle.serialize()==t.carStyle.serialize()&&(this.setNickname(e.nickname),this.setCountryCode(e.countryCode),this.setIsVerifier(e.isVerifier))',
    "preserve local car style during profile sync"
  );
  // The repo bundle ships already patched, so the exact pool marker is the
  // reliable test: it exists only after this patch has run.
  if (!source.includes("window.PolyTrackCarTexturePool||(window.PolyTrackCarTexturePool=")) {
    source = replaceOnce(source, TEXTURE_START_FROM, TEXTURE_START_TO, "car texture pool");
  }
  source = replaceOnce(source, TEXTURE_END_FROM, TEXTURE_END_TO, "car texture lifetime");
  source = replaceOnce(source, CAR_CANVAS_FROM, CAR_CANVAS_TO, "car canvas release");
  source = replaceOnce(source, FRAME_CAP_FROM, FRAME_CAP_TO, "iPad 60 fps render cap");
  source = replaceOnce(source, RENDER_FROM, RENDER_TO, "realism post-processing hook");
  source = replaceOnce(source, SPEEDFX_BRAKE_FROM, SPEEDFX_BRAKE_TO, "speedfx brake light hook");
  source = replaceOnce(source, SPEEDFX_CAR_FROM, SPEEDFX_CAR_TO, "speedfx car update hook");
  source = replaceOnce(source, CAR_MAT_FROM, CAR_MAT_TO, "materials car hook");
  source = replaceOnce(source, TRACK_MAT_FROM, TRACK_MAT_TO, "materials track hook");
  source = replaceOnce(source, TRACK_PART_MESH_FROM, TRACK_PART_MESH_TO, "materials track part hook");
  source = replaceOnce(source, CAMERA_FROM, CAMERA_TO, "arcade chase camera hook");
  source = replaceOnce(source, SUN_FROM, SUN_TO, "arcade low sun");
  source = replaceOnce(source, SUN_LIGHT_FROM, SUN_LIGHT_TO, "arcade warm sun light");
  source = replaceOnce(source, HEMI_FROM, HEMI_TO, "arcade ambient light");
  source = replaceOnce(source, CSM_LIGHT_FROM, CSM_LIGHT_TO, "arcade cascaded sun intensity");
  source = replaceOnce(source, BASIC_SHADOW_FROM, BASIC_SHADOW_TO, "arcade basic shadow softness");
  source = replaceOnce(source, CSM_SHADOW_FROM, CSM_SHADOW_TO, "arcade cascaded shadow softness");
  source = replaceOnce(source, FOG_FROM, FOG_TO, "arcade warm haze");
  source = replaceOnce(source, SKY_BAND_FROM, SKY_BAND_TO, "arcade warm horizon sky");
  source = replaceOnce(source, SKY_SUN_FROM, SKY_SUN_TO, "arcade sun glow");
  source = replaceOnce(source, SKY_HAZE_FROM, SKY_HAZE_TO, "scenery horizon haze");
  source = replaceOnce(source, CLOUD_LIGHT_FROM, CLOUD_LIGHT_TO, "arcade warm clouds");
  source = replaceOnce(source, CLOUD_DENSITY_FROM, CLOUD_DENSITY_TO, "arcade thinner clouds");
  source = replaceOnce(source, TRACK_SAVE_FROM, TRACK_SAVE_TO, "compressed track cache");
  source = replaceOnce(source, TRACK_ENV_FROM, TRACK_ENV_TO, "track cache invalidation on environment");
  source = replaceOnce(source, TRACK_SUN_FROM, TRACK_SUN_TO, "track cache invalidation on sun");
  source = replaceOnce(source, TRACK_PART_FROM, TRACK_PART_TO, "track cache invalidation on part add");
  source = replaceOnce(source, RESET_FROM, RESET_TO, "ghost start reset rewind");
  source = replaceOnce(source, GHOST_MARGIN_FROM, GHOST_MARGIN_TO, "ghost worker margin");
  source = replaceOnce(source, GHOST_RELEASE_FROM, GHOST_RELEASE_TO, "ghost worker release");
  // The 0.6.3 bundle now ships the include-own-ghost feature, so these patches
  // only apply to an older bundle that lacks it. A newer bundle must not get
  // a second copy of the selection-trim method.
  if (!source.includes("setSelectionLimit")) {
    source = replaceOnce(source, OWN_GHOST_ROW_FROM, OWN_GHOST_ROW_TO, "own ghost row id");
    source = replaceOnce(source, OWN_GHOST_CAP_FROM, OWN_GHOST_CAP_TO, "own ghost selection cap");
    source = replaceOnce(source, OWN_GHOST_METHOD_FROM, OWN_GHOST_METHOD_TO, "own ghost selection trim");
    source = replaceOnce(source, OWN_GHOST_SETUP_FROM, OWN_GHOST_SETUP_TO, "own ghost setup");
    source = replaceOnce(source, OWN_GHOST_LIMIT_FROM, OWN_GHOST_LIMIT_TO, "own ghost initial limit");
    source = replaceOnce(source, OWN_GHOST_TOGGLE_FROM, OWN_GHOST_TOGGLE_TO, "own ghost switch");
    source = replaceOnce(source, OWN_GHOST_WATCH_FROM, OWN_GHOST_WATCH_TO, "own ghost in watch list");
    source = replaceOnce(source, OWN_GHOST_PLAY_FROM, OWN_GHOST_PLAY_TO, "own ghost in play list");
    source = replaceOnce(source, OWN_GHOST_GRAPH_NAME_FROM, OWN_GHOST_GRAPH_NAME_TO, "own ghost name in watch graph");
    source = replaceOnce(source, OWN_GHOST_TIMER_NAME_FROM, OWN_GHOST_TIMER_NAME_TO, "own ghost name in watch timer");
    source = replaceOnce(source, OWN_GHOST_TIMER_SETUP_FROM, OWN_GHOST_TIMER_SETUP_TO, "own ghost initial watch timer name");
  }
  source = replaceOnce(
    source,
    'createMultiplayerHostWebSocket(){if(this.determinismState!=Mo.Ok)throw new Error("WebSocket creation not allowed with non-deterministic physics");return new WebSocket(location.origin+"/"+(0,R.gn)(this,Af,"f")+"multiplayer/host")}createMultiplayerJoinWebSocket(){if(this.determinismState!=Mo.Ok)throw new Error("WebSocket creation not allowed with non-deterministic physics");return new WebSocket(location.origin+"/"+(0,R.gn)(this,Af,"f")+"multiplayer/join")}',
    'createMultiplayerHostWebSocket(){if(this.determinismState!=Mo.Ok)throw new Error("WebSocket creation not allowed with non-deterministic physics");return window.PolyTrackOfficialSignaling.hostWebSocket()}createMultiplayerJoinWebSocket(){if(this.determinismState!=Mo.Ok)throw new Error("WebSocket creation not allowed with non-deterministic physics");return window.PolyTrackOfficialSignaling.joinWebSocket()}',
    "official multiplayer signaling bridge"
  );
  source = replaceOnce(source, PLAY_FROM, PLAY_TO, "ghost play sampling");
  source = replaceOnce(source, WATCH_FROM, WATCH_TO, "ghost watch sampling");
  source = replaceOnce(
    source,
    'const i=n.getFrame(t);if(null==i)throw new Error("Car Replay missing frame");',
    'const i=n.sample(t);if(null==i)throw new Error("Car Replay missing frame");',
    "replay graph sampling"
  );
  // Remember the community-track version group (0.5.2, 0.6.3, ...) the
  // player last used. Without this, a new track-selection screen starts at
  // the first group and sends a 0.5.2 player back to the 0.6.3 section.
  source = replaceOnce(
    source,
    'trackSelectionTabKey:Fu+"selected_track_tab",unlockedCarStylesKey:Fu+"unlocked_car_styles"',
    'trackSelectionTabKey:Fu+"selected_track_tab",communityTrackGroupKey:Fu+"selected_community_track_group",unlockedCarStylesKey:Fu+"unlocked_car_styles"',
    "community track group storage key"
  );
  source = replaceOnce(
    source,
    'return"official"}saveUnlockedCarStyles',
    'return"official"}saveCommunityTrackGroup(e){try{(0,R.gn)(this,Hu,"f").setItem(Ou.communityTrackGroupKey,e)}catch(e){console.error(e)}}loadCommunityTrackGroup(){try{const e=(0,R.gn)(this,Hu,"f").getItem(Ou.communityTrackGroupKey);if("string"==typeof e&&e.length>0)return e}catch(e){console.error(e)}return null}saveUnlockedCarStyles',
    "community track group storage methods"
  );
  source = replaceOnce(
    source,
    'se=function(e){(0,i.GG)(this,N,e,"f");',
    'se=function(e){(0,i.GG)(this,N,e,"f"),(0,i.gn)(this,M,"f").saveCommunityTrackGroup(e);',
    "save community track group on selection"
  );
  source = replaceOnce(
    source,
    'if(null==c){null==(0,i.gn)(this,N,"f")&&(0,i.GG)(this,N,n,"f");',
    'if(null==c){if(null==(0,i.gn)(this,N,"f")){const savedGroup=(0,i.gn)(this,M,"f").loadCommunityTrackGroup();(0,i.GG)(this,N,null!=savedGroup?savedGroup:n,"f")}',
    "restore community track group"
  );
  return source;
}

function patchWorker(source) {
  source = replaceOnce(
    source,
    "function n(e,r){",
    "function n(e,r,x){",
    "worker state builder"
  );
  source = replaceOnce(
    source,
    "return new Uint8Array(t.HEAPU8.buffer,i,227).slice().buffer",
    "return x?null:new Uint8Array(t.HEAPU8.buffer,i,227).slice().buffer",
    "worker state return"
  );
  source = replaceOnce(
    source,
    "i.push(n(t,e)),t.frames++,r=!1",
    "(15&t.frames)===0||t.frames+1>=t.targetSimulationFrames?i.push(n(t,e)):n(t,e,!0),t.frames++,r=!1",
    "worker keyframe sampling"
  );
  return source;
}

// A patch that inserts a declaration in the middle of an expression makes the
// whole bundle a syntax error; browsers then show "Unexpected keyword 'const'"
// and nothing runs. Refuse to ship a bundle that does not parse.
function assertParses(source, label) {
  try {
    new vm.Script(source, { filename: label });
  } catch (err) {
    throw new Error(`${label} does not parse after patching: ${err.message}`);
  }
}

function main() {
  if (!fs.existsSync(mainPath) || !fs.existsSync(workerPath)) {
    throw new Error("dist bundles are missing; run npm run build first");
  }
  const mainSource = fs.readFileSync(mainPath, "utf8");
  const workerSource = fs.readFileSync(workerPath, "utf8");
  const patchedMain = patchMain(mainSource);
  const patchedWorker = patchWorker(workerSource);
  assertParses(patchedMain, "dist/main.bundle.js");
  assertParses(patchedWorker, "dist/simulation_worker.bundle.js");
  fs.writeFileSync(mainPath, patchedMain);
  fs.writeFileSync(workerPath, patchedWorker);
  console.log("Patched dist/main.bundle.js and dist/simulation_worker.bundle.js");
}

if (require.main === module) {
  main();
}

module.exports = { patchMain, patchWorker };
