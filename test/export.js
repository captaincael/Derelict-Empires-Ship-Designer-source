// Export to Game against a temporary copy of the project: import, export unchanged, edit, protect hand edits,
// add a ship with a source model. node test/export.js [project dir]
const fs = require("fs"), path = require("path"), os = require("os"), assert = require("assert");
const M = require("../app/js/model.js"), hb = require("../hyperborea");
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

const src = hb.resolveProject(process.argv[2]) || hb.guessProject(__dirname);
ok(src, "no Hyperborea project found");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sd-test-"));
const copy = (rel) => fs.cpSync(path.join(src, rel), path.join(tmp, rel), { recursive: true });
copy(fs.readdirSync(src).find((f) => f.endsWith(".hbproject")));
for (const rel of ["Content/assets/data/Ships", "Content/assets/Meshes/Ship_Meshes"]) copy(rel);
console.log("project copy:", tmp);
const real = hb.scan(src); // the real project's source models (the copy has none nearby)

// The live ammo is the user's and changes: start the copy from the value this test edits.
const lmlAbs = path.join(tmp, "Content/assets/data/Ships/Weapons/LargeMissileLauncher.hbdata");
fs.writeFileSync(lmlAbs, fs.readFileSync(lmlAbs, "utf8").replace(/"Current_Ammo_Charges": [\d.]+/, '"Current_Ammo_Charges": 8106.663086'));
const s = hb.scan(tmp, { models: false });
ok(!s.error, s.error);
const P = M.fromGame({ project: tmp, files: s.files, models: real.models });
const exportItems = (P) => M.allItems(P).map((it) => ({ kind: it.kind, file: it.file, name: it.name, text: M.formatHbdata(it.kind, it.data, it.floats), model: it.editor.model, mesh: it.data.Mesh || "" }));
const run = (o) => { const r = hb.exportAll(Object.assign({ project: tmp, items: exportItems(P), owned: P.owned }, o)); ok(!r.error, r.error); return r; };
const read = (rel) => fs.readFileSync(path.join(tmp, "Content/assets", rel), "utf8");
const before = Object.fromEntries(s.files.map((f) => [f.file, f.text]));
const hbids = Object.fromEntries(s.files.map((f) => [f.file, fs.readFileSync(path.join(tmp, "Content/assets", f.file + ".hbid"), "utf8")]));

// 1. Nothing edited: every file is unchanged and left alone (no rewrite, header kept).
let r = run({ items: exportItems(P).map((x) => Object.assign(x, { model: null })) });
ok(r.written.length === 0 && r.unchanged.length === s.files.length, `unchanged export: ${r.written.length} written, ${r.unchanged.length} unchanged`);
for (const f of s.files) ok(read(f.file) === before[f.file], "untouched " + f.file);

// 2. Edit: fix the ammo; only that file is written, with the designer's header and the same body otherwise.
const lml = P.weapons.find((x) => x.name === "LargeMissileLauncher");
M.set(lml.data, "WeaponStats.Current_Ammo_Charges", 10, "weapon");
r = run({ items: exportItems(P).map((x) => Object.assign(x, { model: null })) });
ok(r.written.length === 1 && r.written[0] === lml.file, "one file written");
Object.assign(P.owned, r.owned);
const out = read(lml.file);
ok(out.startsWith("# Hyperborea data asset (WeaponClass), written by the Ship Designer.") && out.includes("type = DE::WeaponClass\n"), "header and type");
const diff = out.split("\n").filter((l, i, a) => !before[lml.file].includes(l));
ok(diff.some((l) => l.includes('"Current_Ammo_Charges": 10.0')) && diff.filter((l) => !l.startsWith("#")).length === 1, "body differs only in the ammo line: " + JSON.stringify(diff));
ok(fs.readFileSync(path.join(tmp, "Content/assets", lml.file + ".hbid"), "utf8") === hbids[lml.file], ".hbid untouched");

// 3. A hand edit on disk since the export: a conflict, written only when allowed.
fs.writeFileSync(path.join(tmp, "Content/assets", lml.file), out.replace('"Fire_Rate": 3.0', '"Fire_Rate": 4.0'));
M.set(lml.data, "WeaponStats.Weapon_Range", 3300, "weapon");
r = run({ dryRun: true });
ok(r.conflicts.length === 1 && r.conflicts[0] === lml.file, "conflict found");
r = run({ items: exportItems(P).map((x) => Object.assign(x, { model: null })) });
ok(r.conflicts.length === 1 && read(lml.file).includes('"Fire_Rate": 4.0'), "not overwritten without consent");
r = run({ overwrite: [lml.file], items: exportItems(P).map((x) => Object.assign(x, { model: null })) });
ok(r.written.includes(lml.file) && read(lml.file).includes('"Weapon_Range": 3300.0') && read(lml.file).includes('"Fire_Rate": 3.0'), "overwritten when allowed");
Object.assign(P.owned, r.owned);

// 4. A file the designer never wrote or imported is skipped, and a file of another type is never replaced.
const stray = M.newItem(P, "weapon", "HandMade", []);
fs.writeFileSync(path.join(tmp, "Content/assets", stray.file), "# by hand\ntype = DE::WeaponClass\n{}\n");
const notWeapon = M.newItem(P, "weapon", "NotAWeapon", []);
fs.writeFileSync(path.join(tmp, "Content/assets", notWeapon.file), "type = DE::ShipAIClass\n{}\n");
r = run({ items: exportItems(P).map((x) => Object.assign(x, { model: null })) });
ok(r.skipped.some((x) => x.file === stray.file && /didn't write/.test(x.why)) && read(stray.file).startsWith("# by hand"), "hand-made file skipped");
ok(r.skipped.some((x) => x.file === notWeapon.file && /ShipAIClass/.test(x.why)), "other type skipped");
M.remove(P, stray); M.remove(P, notWeapon);

// 5. A new ship with a source model: new .hbdata, model copied to Ship_Meshes/<Name>/, flagged for editor import.
const shipTest = P.ships.find((x) => x.name === "ShipTest");
const ns = M.duplicate(P, shipTest, s.all);
ok(ns.name === "ShipTest_Copy" && ns.file === "data/Ships/ShipTest_Copy.hbdata" && !ns.exported, "duplicate");
const model = shipTest.editor.model;
if (model) {
  ns.editor.model = Object.assign({}, model);
  ns.data.Mesh = "ShipTest_CopyModel.mesh";
  r = run({});
  ok(r.written.includes(ns.file), "new ship written");
  const copied = path.join(tmp, "Content/assets/Meshes/Ship_Meshes/ShipTest_Copy", path.basename(model.path));
  ok(fs.existsSync(copied), "model copied: " + copied);
  ok(r.needImport.some((x) => x.name === "ShipTest_Copy" && x.mesh === "ShipTest_CopyModel.mesh"), "needs editor import");
  ok(!fs.existsSync(path.join(tmp, "Content/assets", ns.file + ".hbid")), "no .hbid written (the editor makes it)");
  r = run({});
  ok(!r.copied.length, "unchanged model not copied again");
} else console.log("  (no source model found for ShipTest: model copy not tested)");
const reread = M.parseHbdata(read(ns.file));
ok(reread.type === "DE::ShipClass" && reread.data.WeaponHardpoints.length === shipTest.data.WeaponHardpoints.length, "new ship reads back");

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`export.js: ${n} checks passed`);
