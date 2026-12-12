// Hyperborea project side (main process): find the project, read its ship data and meshes, export.
//
// The game's ship data (Source/Derelict_Empires/Ships/ShipData.h):
//   DE::ShipClass       data/Ships/<Name>.hbdata
//   DE::WeaponClass     data/Ships/Weapons/<Name>.hbdata
//   DE::ProjectileClass data/Ships/Projectiles/<Name>.hbdata
// Asset references are paths relative to Content/assets; meshes are named by file ("ShipTestModel.mesh").
//
// Export never touches a file the designer didn't import or write (it keeps a hash of each one's body in the
// .deships), and asks before overwriting one changed on disk since. Source models are copied to
// Content/assets/Meshes/Ship_Meshes/<Name>/ for the Hyperborea editor to import (only it builds .mesh files).
// New .hbdata files get their .hbid when the Hyperborea editor next scans the project; existing .hbid files are
// never touched.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const TYPES = { "DE::ShipClass": "ship", "DE::WeaponClass": "weapon", "DE::ProjectileClass": "projectile" };
const MODEL_EXTS = [".glb", ".gltf", ".fbx", ".obj"];
const SKIP_DIRS = new Set(["node_modules", ".git", ".idea", "Intermediate", "Binaries", "Saved", "dist", "BackUp", "Build", "DerivedDataCache"]);

function projectFileIn(dir) {
  try { return fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith(".hbproject")) || null; } catch (e) { return null; }
}
// The project folder for a path the user picked: the folder, its parent (Content picked), or a .hbproject's folder.
function resolveProject(p) {
  if (!p) return null;
  let dir = p;
  try { if (fs.statSync(p).isFile()) dir = path.dirname(p); } catch (e) { return null; }
  for (const d of [dir, path.dirname(dir)]) if (projectFileIn(d) && fs.existsSync(path.join(d, "Content"))) return d;
  return null;
}
// A likely project next to the tool: <Derelict Empires>/Derelict_Empires_Hyperborea/*/ (the tool lives in
// <Derelict Empires>/Tools/<tool folder>[/resources/app]).
function guessProject(fromDir) {
  let d = fromDir;
  for (let i = 0; i < 7; i++) {
    const hb = path.join(d, "Derelict_Empires_Hyperborea");
    if (fs.existsSync(hb)) for (const sub of fs.readdirSync(hb)) { const r = resolveProject(path.join(hb, sub)); if (r) return r; }
    const up = path.dirname(d); if (up === d) break; d = up;
  }
  return null;
}

const assetsOf = (dir) => path.join(dir, "Content", "assets");
const toRel = (base, abs) => path.relative(base, abs).split(path.sep).join("/");
function assetPath(assets, rel) {
  const clean = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const abs = path.resolve(assets, clean);
  if (!clean || (abs !== assets && !abs.startsWith(assets + path.sep))) throw new Error("Not a path in Content/assets: " + rel);
  return abs;
}
function walk(dir, test, out = [], depth = 0, maxDepth = 12) {
  if (depth > maxDepth) return out;
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(p, test, out, depth + 1, maxDepth); }
    else if (test(e.name, p)) out.push(p);
  }
  return out;
}
function headType(file) {
  try {
    const fd = fs.openSync(file, "r"); const buf = Buffer.alloc(2048); const n = fs.readSync(fd, buf, 0, 2048, 0); fs.closeSync(fd);
    return (buf.toString("utf8", 0, n).match(/^type\s*=\s*(\S+)/m) || [])[1] || "";
  } catch (e) { return ""; }
}
// The part of a data file the game reads, normalised: what the "changed since export" check compares.
const bodyOf = (text) => { const i = text.search(/^type\s*=/m); return (i < 0 ? text : text.slice(i)).replace(/\r\n/g, "\n"); };
const hashText = (text) => crypto.createHash("sha1").update(bodyOf(text)).digest("hex").slice(0, 16);
const hashFile = (abs) => crypto.createHash("sha1").update(fs.readFileSync(abs)).digest("hex");

// Source models for mesh names: the .hbmesh settings' "source" if it still exists, else a model file with the
// mesh's stem under Content/assets/Meshes or near the project (the Derelict Empires folder, a few levels deep).
function findModels(dir, meshNames) {
  const want = new Map(meshNames.filter(Boolean).map((m) => [String(m).toLowerCase().replace(/\.mesh$/, ""), m]));
  const found = {};
  for (const [stem, mesh] of want) {
    const hbm = path.join(dir, "Content", "mesh_settings", mesh + ".hbmesh");
    try {
      const src = (fs.readFileSync(hbm, "utf8").match(/^source\s+"([^"]+)"/m) || [])[1];
      if (src && fs.existsSync(src)) found[mesh.toLowerCase()] = path.normalize(src);
    } catch (e) { /* none */ }
  }
  const missing = () => [...want].filter(([, m]) => !found[m.toLowerCase()]);
  const roots = [[path.join(assetsOf(dir), "Meshes"), 8], [path.resolve(dir, "..", ".."), 3]];
  for (const [r, depth] of roots) {
    if (!missing().length) break;
    walk(r, (name, p) => {
      const ext = path.extname(name).toLowerCase();
      if (!MODEL_EXTS.includes(ext)) return false;
      const stem = path.basename(name, path.extname(name)).toLowerCase();
      const mesh = want.get(stem);
      if (mesh && !found[mesh.toLowerCase()]) found[mesh.toLowerCase()] = p;
      return false;
    }, [], 0, depth);
  }
  return found;
}

// What the editor needs from the project: every ship / weapon / projectile file (with text and hash), AI classes,
// the .mesh names that exist, all data files (for links to assets outside the designer), and source models.
function scan(projectDir, opts = {}) {
  const dir = resolveProject(projectDir);
  if (!dir) return { error: "No Hyperborea project there (a folder with a .hbproject file and a Content folder)." };
  const assets = assetsOf(dir);
  const files = [], ai = [], all = [];
  for (const f of walk(path.join(assets, "data"), (n) => n.toLowerCase().endsWith(".hbdata"))) {
    const rel = toRel(assets, f), type = headType(f);
    all.push(rel);
    if (type === "DE::ShipAIClass") ai.push(rel);
    if (TYPES[type]) { const text = fs.readFileSync(f, "utf8"); files.push({ file: rel, kind: TYPES[type], text, hash: hashText(text) }); }
  }
  const meshes = walk(assets, (n) => n.toLowerCase().endsWith(".mesh")).map((f) => path.basename(f).toLowerCase());
  const meshNames = files.map((f) => (f.text.match(/"Mesh"\s*:\s*"([^"]*)"/) || [])[1]).filter(Boolean);
  const models = opts.models === false ? {} : findModels(dir, [...new Set(meshNames)]);
  return { dir, project: (projectFileIn(dir) || "").replace(/\.hbproject$/i, ""), files, ai: ai.sort(), meshes: [...new Set(meshes)].sort(), all: all.sort(), models };
}

// Copy a source model (and, for .gltf, the buffers and images it names) into Meshes/Ship_Meshes/<name>/.
function copyModel(dir, src, name) {
  const destDir = path.join(assetsOf(dir), "Meshes", "Ship_Meshes", name);
  const list = [src];
  if (/\.gltf$/i.test(src)) {
    try {
      const g = JSON.parse(fs.readFileSync(src, "utf8"));
      for (const x of [...(g.buffers || []), ...(g.images || [])]) if (x.uri && !/^data:/.test(x.uri)) list.push(path.resolve(path.dirname(src), decodeURIComponent(x.uri)));
    } catch (e) { /* copy the file alone */ }
  }
  const copied = [];
  for (const f of list) {
    if (!fs.existsSync(f)) continue;
    const dest = path.join(destDir, path.relative(path.dirname(src), f));
    if (fs.existsSync(dest) && hashFile(dest) === hashFile(f)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(f, dest);
    copied.push(toRel(path.join(dir, "Content"), dest));
  }
  return copied;
}

// o: { project, items: [{kind, file, text, name, model}], owned: {file: hash}, overwrite: [files ok to overwrite
//      though changed on disk], dryRun }
// Returns what was (or, dry, would be) written, left as it was, skipped, and in conflict.
function exportAll(o) {
  const dir = resolveProject(o.project);
  if (!dir) return { error: "No Hyperborea project there (a folder with a .hbproject file and a Content folder)." };
  const assets = assetsOf(dir);
  const owned = o.owned || {}, overwrite = new Set((o.overwrite || []).map((f) => f.toLowerCase()));
  const want = { ship: "DE::ShipClass", weapon: "DE::WeaponClass", projectile: "DE::ProjectileClass" };
  const plan = [], skipped = [], conflicts = [], unchanged = [];
  for (const it of o.items) {
    const abs = assetPath(assets, it.file);
    if (fs.existsSync(abs)) {
      const cur = fs.readFileSync(abs, "utf8");
      const type = (cur.match(/^type\s*=\s*(\S+)/m) || [])[1] || "";
      if (type !== want[it.kind]) { skipped.push({ file: it.file, why: `it's a ${type || "file with no type"}, not a ${want[it.kind]}` }); continue; }
      if (bodyOf(cur) === bodyOf(it.text)) { unchanged.push(it.file); continue; }
      const h = hashText(cur);
      if (!(it.file in owned)) { skipped.push({ file: it.file, why: "the designer didn't write or import it (made by hand or another tool)" }); continue; }
      if (owned[it.file] !== h && !overwrite.has(it.file.toLowerCase())) { conflicts.push(it.file); continue; }
    }
    plan.push({ it, abs });
  }
  const models = o.items.filter((it) => it.model && it.model.path);
  const missingModels = models.filter((it) => !fs.existsSync(it.model.path)).map((it) => ({ name: it.name, path: it.model.path }));
  if (o.dryRun) return { ok: true, dryRun: true, write: plan.map((p) => p.it.file), skipped, conflicts, unchanged, missingModels };

  const written = [], newOwned = {}, copied = [];
  for (const { it, abs } of plan) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, it.text, "utf8");
    written.push(it.file);
    newOwned[it.file] = hashText(it.text);
  }
  for (const f of unchanged) newOwned[f] = hashText(o.items.find((x) => x.file === f).text);
  for (const it of models) if (fs.existsSync(it.model.path)) copied.push(...copyModel(dir, it.model.path, it.name));
  const meshes = new Set(walk(assets, (n) => n.toLowerCase().endsWith(".mesh")).map((f) => path.basename(f).toLowerCase()));
  const needImport = o.items.filter((it) => it.mesh && !meshes.has(it.mesh.toLowerCase()) && it.model && it.model.path)
    .map((it) => ({ name: it.name, mesh: it.mesh, folder: `Content/assets/Meshes/Ship_Meshes/${it.name}` }));
  return { ok: true, project: dir, written, unchanged, skipped, conflicts, owned: newOwned, copied, needImport, missingModels };
}

// A model file's bytes for the viewer. A .gltf comes back with its buffers and images inlined as data URIs.
function readModel(p) {
  if (!p || !fs.existsSync(p)) return { error: "Model file not found: " + p };
  const ext = path.extname(p).toLowerCase();
  if (ext === ".gltf") {
    const g = JSON.parse(fs.readFileSync(p, "utf8"));
    for (const x of [...(g.buffers || []), ...(g.images || [])]) {
      if (!x.uri || /^data:/.test(x.uri)) continue;
      const f = path.resolve(path.dirname(p), decodeURIComponent(x.uri));
      const mime = /\.png$/i.test(f) ? "image/png" : /\.jpe?g$/i.test(f) ? "image/jpeg" : "application/octet-stream";
      x.uri = `data:${mime};base64,` + fs.readFileSync(f).toString("base64");
    }
    return { ext, text: JSON.stringify(g) };
  }
  if (ext === ".obj") return { ext, text: fs.readFileSync(p, "utf8") };
  const b = fs.readFileSync(p);
  return { ext, bytes: new Uint8Array(b.buffer, b.byteOffset, b.byteLength) };
}

module.exports = { resolveProject, guessProject, scan, exportAll, readModel, findModels, hashText, bodyOf, copyModel, MODEL_EXTS };
