// The 3D viewer: a source model (GLB, glTF, FBX, OBJ) in game space, its sockets with a move / rotate gizmo,
// the collision box and mesh bounds as outlines, and the default weapons' turrets on their sockets.
//
// Everything is placed from game coordinates (Unreal: X forward, Y right, Z up, cm) through Model.Axes, which
// maps game (X, Y, Z) to three.js (X, Z, Y) exactly; so a socket placed here lands on the same spot in game.
// A source model is read in its own file's frame, then scaled, rotated (about game axes) and offset by its
// transform ({scale, rot: [x, y, z] degrees, offset: [X, Y, Z] cm, mirror}).
import * as THREE from "../vendor/three/build/three.module.js";
import { OrbitControls } from "../vendor/three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "../vendor/three/examples/jsm/controls/TransformControls.js";
import { GLTFLoader } from "../vendor/three/examples/jsm/loaders/GLTFLoader.js";
import { FBXLoader } from "../vendor/three/examples/jsm/loaders/FBXLoader.js";
import { OBJLoader } from "../vendor/three/examples/jsm/loaders/OBJLoader.js";

const { Axes } = window.Model, U = window.Scale;
const v3 = (g) => new THREE.Vector3(...Axes.toThree(g || {}));
const COLORS = { socket: 0x5aa2ff, sel: 0xffd166, engine: 0xe58a3a, collision: 0xe5605f, bounds: 0x4fc3c9, model: 0x8d99a6 };

// Game-space rotation (Euler degrees about game X, then Y, then Z) as a three.js matrix, with S G S.
function gameRotToThree(rot) {
  const d = Math.PI / 180;
  const g = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((rot[0] || 0) * d, (rot[1] || 0) * d, (rot[2] || 0) * d, "XYZ"));
  const e = g.elements; // column-major
  const m = [[e[0], e[4], e[8]], [e[1], e[5], e[9]], [e[2], e[6], e[10]]];
  return mat3To4(Axes.swap(m));
}
function mat3To4(m) {
  return new THREE.Matrix4().set(m[0][0], m[0][1], m[0][2], 0, m[1][0], m[1][1], m[1][2], 0, m[2][0], m[2][1], m[2][2], 0, 0, 0, 0, 1);
}
function mat4To3(M) { const e = M.elements; return [[e[0], e[4], e[8]], [e[1], e[5], e[9]], [e[2], e[6], e[10]]]; }
const quatFromRotator = (r) => new THREE.Quaternion().setFromRotationMatrix(mat3To4(Axes.rotatorToThree(r || {})));
function rotatorFromQuat(q) { return Axes.rotatorFromThree(mat4To3(new THREE.Matrix4().makeRotationFromQuaternion(q))); }

// The model's transform as one matrix in three space.
function modelMatrix(x) {
  const s = x.scale || 1;
  const M = new THREE.Matrix4().makeTranslation(...Axes.toThree({ X: x.offset?.[0], Y: x.offset?.[1], Z: x.offset?.[2] }));
  M.multiply(gameRotToThree(x.rot || [0, 0, 0]));
  // Mirror across the game's XZ plane (Y right -> left): three's Z.
  M.multiply(new THREE.Matrix4().makeScale(s, s, x.mirror ? -s : s));
  return M;
}

const cache = new Map(); // path -> Promise<Object3D> (the parsed file, cloned per use)
async function loadFile(path) {
  if (!cache.has(path)) {
    cache.set(path, (async () => {
      const r = await window.native.readModel(path);
      if (!r || r.error) throw new Error(r ? r.error : "can't read " + path);
      let obj;
      if (r.ext === ".glb" || r.ext === ".gltf") {
        const data = r.ext === ".glb" ? r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) : r.text;
        obj = await new Promise((ok, bad) => new GLTFLoader().parse(data, "", (g) => ok(g.scene), bad));
      } else if (r.ext === ".fbx") {
        obj = new FBXLoader().parse(r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength), "");
        neutral(obj);
      } else if (r.ext === ".obj") { obj = new OBJLoader().parse(r.text); neutral(obj); }
      else throw new Error("Unsupported model type " + r.ext);
      obj.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.userData.pickable = true; } });
      return obj;
    })());
    cache.get(path).catch(() => cache.delete(path));
  }
  return (await cache.get(path)).clone(true);
}
// FBX and OBJ materials often point at textures that aren't beside the file: a plain hull material instead.
function neutral(obj) {
  const mat = new THREE.MeshStandardMaterial({ color: COLORS.model, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide });
  obj.traverse((o) => { if (o.isMesh) o.material = mat; });
}

function boxLines(color) {
  const g = new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2));
  return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false }));
}

export class Viewer {
  constructor(host, cb = {}) {
    this.host = host; this.cb = cb;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x15171a);
    host.appendChild(this.renderer.domElement);
    this.labels = document.createElement("div"); this.labels.className = "vlabels"; host.appendChild(this.labels);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 1, 2e6);
    this.camera.position.set(-900, 700, -1100);
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true; this.orbit.dampingFactor = 0.15; this.orbit.screenSpacePanning = true;
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x20242a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2); sun.position.set(-1, 2, -1.5); this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0x9fb4ff, 0.7); fill.position.set(1.5, -0.5, 1); this.scene.add(fill);
    this.grid = new THREE.GridHelper(4000, 40, 0x3a3f46, 0x25292e); this.scene.add(this.grid);
    this.axes = this.makeAxes(); this.scene.add(this.axes);
    this.root = new THREE.Group(); this.scene.add(this.root);
    this.modelHolder = new THREE.Group(); this.root.add(this.modelHolder);
    this.socketGroup = new THREE.Group(); this.root.add(this.socketGroup);
    this.boxes = {}; for (const k of ["collision", "bounds"]) { this.boxes[k] = boxLines(COLORS[k]); this.boxes[k].visible = false; this.root.add(this.boxes[k]); }
    this.engineBox = boxLines(COLORS.engine); this.engineBox.visible = false; this.root.add(this.engineBox);
    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.8); this.gizmo.setSpace("local");
    this.scene.add(this.gizmo.getHelper ? this.gizmo.getHelper() : this.gizmo);
    this.gizmo.addEventListener("dragging-changed", (e) => {
      this.orbit.enabled = !e.value;
      if (!e.value && this.dragged) { this.dragged = false; this.cb.onSocketCommit && this.cb.onSocketCommit(this.selected, this.socketValue(this.selected)); }
    });
    this.gizmo.addEventListener("objectChange", () => {
      if (!this.selected) return;
      this.dragged = true;
      this.cb.onSocketMoved && this.cb.onSocketMoved(this.selected, this.socketValue(this.selected));
    });
    this.markers = new Map(); this.turrets = new Map(); this.wire = false; this.placing = false;
    this.ray = new THREE.Raycaster(); this.modelKey = ""; this.model = null; this.state = {};
    const el = this.renderer.domElement;
    let down = null;
    el.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
    el.addEventListener("pointerup", (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || e.button !== 0) return;
      if (this.gizmo.dragging || this.gizmo.axis) return;
      this.click(e);
    });
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    const loop = () => { if (this.dead) return; requestAnimationFrame(loop); this.orbit.update(); this.renderer.render(this.scene, this.camera); this.placeLabels(); };
    loop();
  }
  dispose() { this.dead = true; this.renderer.dispose(); this.host.innerHTML = ""; }

  makeAxes() {
    const g = new THREE.Group(), L = 160;
    // Game X forward (red), Y right (green), Z up (blue).
    for (const [dir, color] of [[{ X: 1 }, 0xe5605f], [{ Y: 1 }, 0x2fae74], [{ Z: 1 }, 0x5aa2ff]]) {
      const d = v3(dir); g.add(new THREE.ArrowHelper(d, new THREE.Vector3(), L, color, 30, 16));
    }
    return g;
  }
  resize() {
    const w = Math.max(this.host.clientWidth, 10), h = Math.max(this.host.clientHeight, 10);
    this.renderer.setSize(w, h, false); this.renderer.domElement.style.width = w + "px"; this.renderer.domElement.style.height = h + "px";
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // ---- scene from the app's state
  // st: { model: xform|null, sockets: [{Name, Location, Rotation, engine}], selected, collision: {center, extent},
  //       bounds: {origin, extent}, engine: {socket, scale}, turrets: [{socket, model}], showBoxes }
  async set(st) {
    this.state = st;
    this.setSockets(st.sockets || []);
    this.setBox("collision", st.collision, st.showBoxes);
    this.setBox("bounds", st.bounds, st.showBoxes);
    const es = st.engine && (st.sockets || []).find((s) => s.Name.toLowerCase() === String(st.engine.socket || "").toLowerCase());
    this.engineBox.visible = !!es && st.showBoxes !== false;
    if (es) {
      this.engineBox.position.copy(v3(es.Location));
      const sc = st.engine.scale || { X: 1, Y: 1, Z: 1 };
      this.engineBox.scale.set(...Axes.toThree({ X: 50 * sc.X, Y: 50 * sc.Y, Z: 50 * sc.Z }));
      this.engineBox.quaternion.copy(quatFromRotator(es.Rotation));
    }
    this.select(st.selected || null);
    this.showDims();
    await this.setModel(st.model);
    if (this.state === st) this.setSockets(st.sockets || []); // marker size follows the loaded model
    if (this.state === st) this.showDims();
    await this.setTurrets(st.turrets || []);
  }
  // Length, beam and height beside the model (without one, beside the recorded mesh bounds), and the reference ship's box.
  showDims() {
    if (!this.dimGroup) { this.dimGroup = new THREE.Group(); this.scene.add(this.dimGroup); }
    for (const o of [...this.dimGroup.children]) { this.dimGroup.remove(o); o.geometry.dispose(); o.material.dispose(); }
    for (const l of this.dimLabels || []) l.el.remove();
    this.dimLabels = []; this.compareBounds = null;
    const st = this.state, b = this.modelBounds() || (st.bounds && { origin: st.bounds.origin, extent: st.bounds.extent });
    if (!b) return;
    const c = ["X", "Y", "Z"], min = c.map((k) => b.origin[k] - Math.abs(b.extent[k])), max = c.map((k) => b.origin[k] + Math.abs(b.extent[k]));
    const T = (p) => v3({ X: p[0], Y: p[1], Z: p[2] });
    const lines = (segs, color) => this.dimGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs.flat().map(T)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 })));
    const label = (text, p, cls, seg) => { const el = document.createElement("div"); el.className = "vlabel " + cls; el.textContent = text; this.labels.appendChild(el); this.dimLabels.push({ el, p: T(p), seg: seg && seg.map(T) }); };
    if (st.dims) {
      const d = U.dimensions(min, max, -1);
      lines(d.lines.flatMap((l) => [[l.a, l.b], ...l.ticks]), 0xe8edf3);
      for (const l of d.lines) label(l.text, l.a.map((v, i) => (v + l.b[i]) / 2), "dim", [l.a, l.b]);
    }
    const x = st.compare && U.compareBox(st.compare, min, max, -1);
    if (x) {
      lines(U.boxEdges(x.min, x.max), 0xc79bff);
      label(x.text, [(x.min[0] + x.max[0]) / 2, (x.min[1] + x.max[1]) / 2, x.max[2]], "dim cmp");
      this.compareBounds = new THREE.Box3().setFromPoints([T(x.min), T(x.max)]);
    }
  }
  setBox(k, b, show) {
    const box = this.boxes[k];
    box.visible = !!b && show !== false;
    if (!b) return;
    box.position.copy(v3(b.center));
    box.scale.set(...Axes.toThree(b.extent).map((x) => Math.max(Math.abs(x), 0.01)));
  }
  // A model file changed on disk (a tool re-exported it): read it again; keep the camera where it is.
  reloadModel(path) {
    for (const k of [...cache.keys()]) if (k === path) cache.delete(k);
    if (!this.model || this.model.userData.path !== path) return false;
    const x = this.modelKey ? JSON.parse(this.modelKey) : null;
    this.model.userData.path = null; this.modelKey = ""; this.keepFrame = true;
    if (x) this.setModel(x);
    return true;
  }
  async setModel(x) {
    const key = x && x.path ? JSON.stringify(x) : "";
    if (key === this.modelKey) return;
    this.modelKey = key;
    const want = key;
    if (!x || !x.path) { this.modelHolder.clear(); this.model = null; this.cb.onModel && this.cb.onModel(null); return; }
    try {
      const pathChanged = !this.model || this.model.userData.path !== x.path;
      let obj = this.model;
      if (pathChanged) { obj = await loadFile(x.path); obj.userData.path = x.path; }
      if (want !== this.modelKey) return; // a newer request won
      if (pathChanged) { this.modelHolder.clear(); this.model = obj; this.modelHolder.add(obj); this.applyWire(); }
      this.modelHolder.matrixAutoUpdate = false;
      this.modelHolder.matrix.copy(modelMatrix(x));
      this.modelHolder.updateMatrixWorld(true);
      this.showDims(); // before framing: the reference ship's box is framed too
      if (pathChanged && !this.keepFrame) this.frame();
      this.keepFrame = false;
      this.cb.onModel && this.cb.onModel({ ok: true, bounds: this.modelBounds() });
    } catch (err) {
      if (want !== this.modelKey) return;
      this.modelHolder.clear(); this.model = null;
      this.cb.onModel && this.cb.onModel({ error: err.message || String(err) });
    }
  }
  async setTurrets(list) {
    const keep = new Set();
    for (const t of list) {
      const sock = (this.state.sockets || []).find((s) => s.Name.toLowerCase() === String(t.socket).toLowerCase());
      if (!sock || !t.model || !t.model.path) continue;
      const key = t.socket + "|" + JSON.stringify(t.model);
      keep.add(key);
      let g = this.turrets.get(key);
      if (!g) {
        g = new THREE.Group(); g.userData.socket = t.socket; this.turrets.set(key, g); this.socketGroup.add(g);
        const inner = new THREE.Group(); inner.matrixAutoUpdate = false; inner.matrix.copy(modelMatrix(t.model)); g.add(inner);
        loadFile(t.model.path).then((o) => { o.traverse((m) => { if (m.isMesh) { m.userData.pickable = false; m.material = m.material.clone(); m.material.color?.offsetHSL(0.55, 0.2, 0); } }); inner.add(o); this.applyWire(); }).catch(() => {});
      }
      g.position.copy(v3(sock.Location)); g.quaternion.copy(quatFromRotator(sock.Rotation));
    }
    for (const [k, g] of this.turrets) if (!keep.has(k)) { this.socketGroup.remove(g); this.turrets.delete(k); }
  }
  setSockets(list) {
    const names = new Set(list.map((s) => s.Name));
    for (const [n, m] of this.markers) if (!names.has(n)) { if (this.gizmo.object === m) this.gizmo.detach(); this.socketGroup.remove(m); m.userData.label.remove(); this.markers.delete(n); }
    const r = this.markerSize();
    for (const s of list) {
      let m = this.markers.get(s.Name);
      if (!m) {
        m = new THREE.Group(); m.userData.socket = s.Name;
        const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: COLORS.socket, depthTest: false, transparent: true, opacity: 0.9 }));
        ball.renderOrder = 10; ball.userData.marker = s.Name; m.add(ball); m.userData.ball = ball;
        // The socket's forward (game X) as a short line: where a weapon or engine faces.
        const fwd = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 2.6, 0xe5605f, 0.8, 0.5);
        fwd.traverse((o) => { if (o.material) { o.material.depthTest = false; o.renderOrder = 11; } }); m.add(fwd); m.userData.fwd = fwd;
        const lab = document.createElement("div"); lab.className = "vlabel"; this.labels.appendChild(lab); m.userData.label = lab;
        this.markers.set(s.Name, m); this.socketGroup.add(m);
      }
      m.userData.label.textContent = s.Name; m.userData.engine = !!s.engine;
      m.userData.ball.material.color.setHex(s.engine ? COLORS.engine : COLORS.socket);
      m.userData.ball.scale.setScalar(r); m.userData.fwd.scale.setScalar(r);
      if (!(this.gizmo.dragging && this.gizmo.object === m)) { m.position.copy(v3(s.Location)); m.quaternion.copy(quatFromRotator(s.Rotation)); }
    }
  }
  // Socket markers scale with what they sit on: the model, else the recorded mesh bounds.
  markerSize() {
    let e = 0;
    const mb = this.model && this.modelBounds();
    if (mb) e = Math.max(mb.extent.X, mb.extent.Y, mb.extent.Z);
    else if (this.state.bounds) { const x = this.state.bounds.extent; e = Math.max(Math.abs(x.X), Math.abs(x.Y), Math.abs(x.Z)); }
    return Math.max((e || 300) * 0.025, 0.4);
  }
  select(name) {
    this.selected = name;
    for (const [n, m] of this.markers) {
      const on = n === name;
      m.userData.ball.material.color.setHex(on ? COLORS.sel : m.userData.engine ? COLORS.engine : COLORS.socket);
      m.userData.label.classList.toggle("sel", on);
    }
    const m = name && this.markers.get(name);
    if (m) this.gizmo.attach(m); else this.gizmo.detach();
  }
  setMode(mode) { this.gizmo.setMode(mode); }
  setPlacing(on) { this.placing = on; this.renderer.domElement.style.cursor = on ? "crosshair" : ""; }
  setWire(on) { this.wire = on; this.applyWire(); }
  applyWire() { this.root.traverse((o) => { if (o.isMesh && o.userData.pickable !== undefined) [].concat(o.material).forEach((m) => (m.wireframe = this.wire)); }); }
  socketValue(name) {
    const m = this.markers.get(name);
    if (!m) return null;
    const loc = Axes.fromThree([m.position.x, m.position.y, m.position.z]);
    return { Location: loc, Rotation: rotatorFromQuat(m.quaternion) };
  }

  click(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const p = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(p, this.camera);
    const balls = [...this.markers.values()].map((m) => m.userData.ball);
    const hitBall = this.ray.intersectObjects(balls, false)[0];
    if (hitBall && !this.placing) { this.cb.onSelect && this.cb.onSelect(hitBall.object.userData.marker); return; }
    if (this.placing) {
      const meshes = []; this.modelHolder.traverse((o) => { if (o.isMesh) meshes.push(o); });
      const hit = this.ray.intersectObjects(meshes, false)[0];
      if (hit) this.cb.onPlace && this.cb.onPlace(Axes.fromThree([hit.point.x, hit.point.y, hit.point.z]));
      else this.cb.onPlaceMiss && this.cb.onPlaceMiss();
      return;
    }
    this.cb.onSelect && this.cb.onSelect(null);
  }
  placeLabels() {
    const w = this.renderer.domElement.clientWidth, h = this.renderer.domElement.clientHeight, v = new THREE.Vector3();
    for (const l of this.dimLabels || []) {
      const px = (q) => { v.copy(q).project(this.camera); return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h, v.z]; };
      const at = px(l.p), ends = l.seg && l.seg.map(px), on = at[2] < 1 && (!ends || Math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1]) > 14);
      l.el.style.display = on ? "" : "none";
      if (on) l.el.style.transform = `translate(${at[0]}px, ${at[1]}px) translate(-50%, -50%)`;
    }
    for (const m of this.markers.values()) {
      m.getWorldPosition(v); v.project(this.camera);
      const lab = m.userData.label;
      if (v.z > 1) { lab.style.display = "none"; continue; }
      lab.style.display = ""; lab.style.transform = `translate(${((v.x + 1) / 2) * w + 8}px, ${((1 - v.y) / 2) * h - 8}px)`;
    }
  }

  // The loaded model's bounds in game space (origin and half extent), as the game's MeshBounds.
  modelBounds() {
    if (!this.model) return null;
    this.modelHolder.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(this.modelHolder, true);
    if (b.isEmpty()) return null;
    const c = b.getCenter(new THREE.Vector3()), s = b.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    const o = Axes.fromThree([c.x, c.y, c.z]), e = Axes.fromThree([s.x, s.y, s.z]);
    return { origin: o, extent: e };
  }
  // Auto-orient: of the 24 right-angle rotations and a few unit scales, the one whose bounds best match the
  // recorded MeshBounds (what the game had for this mesh). Returns {rot, scale, error} or null.
  autoOrient(target, x) {
    if (!this.model || !target) return null;
    // Bounds in the file's own frame: measure with the holder's transform off.
    const keep = this.modelHolder.matrix.clone();
    this.modelHolder.matrix.identity(); this.modelHolder.updateMatrixWorld(true);
    const raw = new THREE.Box3().setFromObject(this.model, true);
    this.modelHolder.matrix.copy(keep); this.modelHolder.updateMatrixWorld(true);
    if (raw.isEmpty()) return null;
    const c3 = raw.getCenter(new THREE.Vector3()), s3 = raw.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    const c = Axes.fromThree([c3.x, c3.y, c3.z]), e = Axes.fromThree([s3.x, s3.y, s3.z]);
    const T = { c: [target.origin.X, target.origin.Y, target.origin.Z], e: [target.extent.X, target.extent.Y, target.extent.Z].map(Math.abs) };
    const cv = [c.X, c.Y * (x.mirror ? -1 : 1), c.Z], ev = [e.X, e.Y, e.Z];
    let best = null;
    for (const rx of [0, 90, 180, 270]) for (const ry of [0, 90, 180, 270]) for (const rz of [0, 90, 180, 270]) {
      const d = Math.PI / 180;
      const M = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx * d, ry * d, rz * d, "XYZ")).elements;
      const R = [[M[0], M[4], M[8]], [M[1], M[5], M[9]], [M[2], M[6], M[10]]].map((r) => r.map((q) => Math.round(q)));
      const rc = R.map((r) => r[0] * cv[0] + r[1] * cv[1] + r[2] * cv[2]);
      const re = R.map((r) => Math.abs(r[0]) * ev[0] + Math.abs(r[1]) * ev[1] + Math.abs(r[2]) * ev[2]);
      const den = re.reduce((a, q) => a + q * q, 0); if (!den) continue;
      let s = re.reduce((a, q, i) => a + q * T.e[i], 0) / den;
      // Unreal pads recorded bounds a few % per axis: a common unit scale within 8% wins.
      for (const snap of [1, 100, 0.01, 2.54, 10, 0.1]) if (Math.abs(s / snap - 1) < 0.08) s = snap;
      const size = Math.max(...T.e, 1);
      const err = (re.reduce((a, q, i) => a + (q * s - T.e[i]) ** 2, 0) + rc.reduce((a, q, i) => a + (q * s - T.c[i]) ** 2, 0)) / (size * size);
      if (!best || err < best.error - 1e-9) best = { rot: [rx, ry, rz], scale: s, error: err };
    }
    return best;
  }
  frame() {
    let b = this.model ? new THREE.Box3().setFromObject(this.modelHolder, true) : null;
    if (!b || b.isEmpty()) {
      const bb = this.state.bounds; if (!bb) return;
      b = new THREE.Box3().setFromCenterAndSize(v3(bb.origin), new THREE.Vector3(...Axes.toThree(bb.extent).map((q) => Math.abs(q) * 2)));
    }
    if (this.compareBounds) b.union(this.compareBounds);
    const c = b.getCenter(new THREE.Vector3()), r = b.getSize(new THREE.Vector3()).length() / 2 || 300;
    const dir = new THREE.Vector3(-0.8, 0.55, -0.9).normalize();
    this.camera.position.copy(c).addScaledVector(dir, (r * 2.8) / Math.min(1, this.camera.aspect)) // (a narrow view stands further back);
    this.orbit.target.copy(c); this.camera.near = Math.max(r / 200, 0.5); this.camera.far = r * 200; this.camera.updateProjectionMatrix();
    this.grid.scale.setScalar(Math.max(r / 1500, 0.1));
    this.axes.scale.setScalar(Math.max(r / 600, 0.2));
  }
}
window.Viewer = Viewer;
window.dispatchEvent(new Event("viewer-ready"));
