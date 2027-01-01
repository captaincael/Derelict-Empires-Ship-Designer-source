// The parts that can break the game silently: number-exact round trips of the game's files, the axis conversion,
// and each validation rule. node test/model.js [project dir]
const fs = require("fs"), path = require("path"), assert = require("assert");
const S = require("../app/js/schema.js"), M = require("../app/js/model.js"), hb = require("../hyperborea");
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

const dir = hb.resolveProject(process.argv[2]) || hb.guessProject(__dirname);
ok(dir, "no Hyperborea project found");
const scan = hb.scan(dir);
ok(!scan.error, scan.error);
const P = M.fromGame({ project: dir, files: scan.files, models: scan.models });
console.log(`game: ${P.ships.length} ships, ${P.weapons.length} weapons, ${P.projectiles.length} projectiles; source models found for: ${M.allItems(P).filter((x) => x.editor.model).map((x) => x.name).join(", ") || "none"}`);
ok(P.ships.length >= 1 && P.weapons.length >= 4 && P.projectiles.length >= 2, "imported the test ships");

// 1. Round trip: every file exports to the same type line and body, byte for byte.
for (const f of scan.files) {
  const it = M.allItems(P).find((x) => x.file === f.file);
  ok(M.bodyOf(M.formatHbdata(it.kind, it.data, it.floats)) === M.bodyOf(f.text), "round trip " + f.file);
}
// ... and through a saved .deships.
const P2 = M.load(M.save(P));
for (const it of M.allItems(P2)) ok(M.formatHbdata(it.kind, it.data, it.floats) === M.formatHbdata(it.kind, M.allItems(P).find((x) => x.id === it.id).data, it.floats), ".deships round trip " + it.name);
ok(M.formatHbdata("ship", { Ship_Stats: { Hull_HitPointsMax: 24000, Ship_Mass: 1000 } }).includes('"Hull_HitPointsMax": 24000.0'), "floats keep .0");
ok(M.formatHbdata("ship", { Ship_Stats: { Ship_Mass: 1000.4 } }).includes('"Ship_Mass": 1000\n'), "ints round");
ok(M.numText(-0, true) === "-0.0", "-0.0");
ok(M.formatHbdata("ship", {}).startsWith("# Hyperborea data asset (ShipClass), written by the Ship Designer."), "header");

// 2. New assets: every field, C++ order, kind-specific behaviour.
const P3 = M.newProject();
const w = M.newItem(P3, "weapon", "Laser", [], { Kind: "Beam" });
ok(w.file === "data/Ships/Weapons/Laser.hbdata" && "BeamCapsuleRadius" in w.data.Weapon && !("ProjectileClass" in w.data.Weapon), "beam fields");
w.data.Kind = "Projectile"; M.ensureKindFields("weapon", w.data);
const wk = Object.keys(w.data.Weapon);
ok(wk.indexOf("ProjectileClass") === wk.indexOf("WeaponLogInterval") + 1, "projectile fields inserted in C++ order: " + wk.join(","));
const s = M.newItem(P3, "ship", "Corvette", []);
ok(Object.keys(s.data).join(",") === "Ship_Stats,WeaponHardpoints,Pawn,AIClass,Tags,Mesh,Sockets,EngineMesh,EngineMeshScale,MovementCollisionCenter,MovementCollisionExtent,MeshBoundsOrigin,MeshBoundsExtent,Operation_Cost", "ship key order");
ok(Object.keys(s.data.Ship_Stats).length === 49, "all 49 Ship_Stats fields");
M.set(s.data, "ReverseEngineering.Pips", 5, "ship");
ok(Object.keys(s.data).pop() === "ReverseEngineering" && s.data.ReverseEngineering.Pips === 5, "optional group added at the end");
ok(M.newItem(P3, "ship", "corvette", []).name === "corvette_2", "unique names ignore case");
// Rename: a new weapon's file follows, and so do hardpoints that point at it; an exported one keeps its file.
s.data.WeaponHardpoints.push({ HardpointName: "", SocketName: "A", HardpointType: "Energy_Hardpoint", MaxWeaponSize: "Small_Weapon", DefaultWeaponClass: w.file });
M.rename(P3, w, "Lance", []);
ok(w.file.endsWith("/Lance.hbdata") && s.data.WeaponHardpoints[0].DefaultWeaponClass === w.file, "rename relinks");
w.exported = true; M.rename(P3, w, "Lance2", []);
ok(w.file.endsWith("/Lance.hbdata") && w.name === "Lance2", "exported keeps its file");

// 3. Validation: the swapped ShipTest hardpoints and LargeMissileLauncher's ammo.
// (Set here: the live files are the user's and change.)
{
  const st = P.ships.find((x) => x.name === "ShipTest").data, rot = { Pitch: 0, Yaw: 0, Roll: 0 };
  st.Sockets = ["EngineSocket", "LMountBallistic01", "LMountMissile01", "LMountBeam01"].map((Name) => ({ Name, Location: { X: 0, Y: 0, Z: 0 }, Rotation: rot }));
  st.WeaponHardpoints = [["LMountBallistic01", "Missile", "LargeMissileLauncher"], ["LMountMissile01", "Ballistic", "LargeProjectileTest"], ["LMountBeam01", "Energy", "BeamTest"]]
    .map(([SocketName, t, w]) => ({ HardpointName: "", SocketName, HardpointType: t + "_Hardpoint", MaxWeaponSize: "Large_Weapon", DefaultWeaponClass: `data/Ships/Weapons/${w}.hbdata` }));
  Object.assign(st.Ship_Stats, { Hull_HitPointsMax: 24000, Hull_HitPointsCurrent: 24000, Armor_HitPointsMax: 12000, Armor_HitPointsCurrent: 12000 });
  M.set(P.weapons.find((x) => x.name === "LargeMissileLauncher").data, "WeaponStats.Current_Ammo_Charges", 8106.663086, "weapon");
}
const probs = M.validate(P, { meshes: scan.meshes, files: scan.all, ai: scan.ai });
const has = (name, re, level = "error") => probs.some((p) => p.item.name === name && p.level === level && re.test(p.msg));
for (const p of probs.filter((p) => p.level !== "info")) console.log(`  ${p.level.padEnd(5)} ${p.item.name}: ${p.msg}`);
// Each hardpoint's type fits its weapon; only the socket names look swapped (LMountBallistic01 is a Missile_Hardpoint).
ok(has("ShipTest", /LMountBallistic01.*suggests a Ballistic_Hardpoint, but the hardpoint is a Missile_Hardpoint/, "warn") && has("ShipTest", /LMountMissile01.*suggests a Missile_Hardpoint, but the hardpoint is a Ballistic_Hardpoint/, "warn"), "swapped hardpoint names flagged");
ok(!probs.some((p) => p.item.name === "ShipTest" && p.level === "error"), "ShipTest has no data errors");
ok(!probs.some((p) => /Shape_(Cube|Cone|Cylinder)/.test(p.msg)), "engine primitives count as meshes");
ok(has("LargeMissileLauncher", /Ammo current is 8,107, above its max of 10/), "ammo above max flagged");
const fix = probs.find((p) => p.item.name === "LargeMissileLauncher" && p.fix);
ok(fix && fix.fix.value === 10, "fix sets current to max");
ok(!probs.some((p) => p.item.name === "ShipTest" && /mesh/i.test(p.msg)), "ShipTest mesh exists");

// Each rule on a small project.
const Q = M.newProject();
const ship = M.newItem(Q, "ship", "T", []), gun = M.newItem(Q, "weapon", "Gun", [], { Kind: "Hitscan" }), mis = M.newItem(Q, "weapon", "Mis", [], { Kind: "Projectile" });
M.set(mis.data, "WeaponStats.Weapon_Type", "Missile", "weapon"); M.set(mis.data, "WeaponStats.Weapon_Size", "Large_Weapon", "weapon");
ship.data.Sockets = [{ Name: "EngineSocket", Location: { X: 0, Y: 0, Z: 0 }, Rotation: { Pitch: 0, Yaw: 0, Roll: 0 } }, { Name: "M1", Location: { X: 1, Y: 0, Z: 0 }, Rotation: { Pitch: 0, Yaw: 0, Roll: 0 } }, { Name: "Spare", Location: { X: 1, Y: 0, Z: 0 }, Rotation: { Pitch: 0, Yaw: 0, Roll: 0 } }];
ship.data.WeaponHardpoints = [
  { HardpointName: "", SocketName: "Nope", HardpointType: "Ballistic_Hardpoint", MaxWeaponSize: "Small_Weapon", DefaultWeaponClass: gun.file },
  { HardpointName: "", SocketName: "M1", HardpointType: "Hybrid_Hardpoint", MaxWeaponSize: "Small_Weapon", DefaultWeaponClass: mis.file },
  { HardpointName: "", SocketName: "M1", HardpointType: "Composite_Hardpoint", MaxWeaponSize: "Huge_Weapon", DefaultWeaponClass: "data/Ships/Weapons/Ghost.hbdata" },
];
const q = M.validate(Q).filter((p) => p.item === ship || p.item === mis || p.item === gun);
const qh = (re, level = "error") => q.some((p) => p.level === level && re.test(p.msg));
ok(qh(/no socket named Nope/), "hardpoint socket missing");
ok(qh(/Mis is a Missile weapon on a Hybrid_Hardpoint/), "type mismatch (Hybrid takes Ballistic or Energy)");
ok(qh(/Large_Weapon, bigger than the hardpoint's Small_Weapon/), "size too big");
ok(qh(/Ghost.hbdata doesn't exist/), "missing weapon file");
ok(qh(/Socket Spare has no hardpoint/, "warn") && !qh(/Socket EngineSocket has no hardpoint/, "warn"), "unmounted socket warns, engine excepted");
ok(qh(/needs a projectile/), "projectile weapon without projectile");
ok(qh(/Hull mesh is empty/, "warn"), "empty hull mesh");
ship.data.WeaponHardpoints = [{ HardpointName: "", SocketName: "M1", HardpointType: "Composite_Hardpoint", MaxWeaponSize: "Huge_Weapon", DefaultWeaponClass: mis.file }];
ok(!M.validate(Q).some((p) => p.item === ship && /Composite_Hardpoint/.test(p.msg)), "Composite takes Missile");
M.set(ship.data, "Ship_Stats.Hull_HitPointsCurrent", 999, "ship");
ok(M.validate(Q).some((p) => p.item === ship && /Hull HP current is 999, above its max of 200/.test(p.msg)), "current above max");
// Budgets
Q.budgets.Small_Ship = { maxHullHP: 150, maxHardpoints: 0, minSpeed: 50 };
const b = M.validate(Q).filter((p) => p.item === ship && /budget/.test(p.msg)).map((p) => p.msg);
ok(b.some((m) => /Max hull HP for Small_Ship: 200 is over the budget of 150 by 50 \(33%\)/.test(m)), "hull budget: " + b.join(" | "));
ok(b.some((m) => /Max hardpoints/.test(m)) && b.some((m) => /Min speed \(m\/s\) for Small_Ship: 30 is under the budget of 50/.test(m)), "hardpoint and speed budgets");

// 4. Derived: DPS from shots a minute; beam damage per tick.
const hs = P.weapons.find((x) => x.name === "HitscanTest");
ok(Math.abs(M.weaponDerived(P, hs).dps - 30 * 900 / 60) < 1e-9, "hitscan DPS = 450");
const beam = P.weapons.find((x) => x.name === "BeamTest");
ok(M.weaponDerived(P, beam).dps === 12 * 60 && M.weaponDerived(P, beam).capPerSec === 12, "beam DPS per tick, capacitor per second");
const sd = M.shipDerived(P, P.ships.find((x) => x.name === "ShipTest"));
ok(sd.hardpoints === 3 && sd.ehp === 36000 && sd.dps > 0, "ship derived");
console.log(`  ShipTest: ${M.fmt(sd.dps)} DPS ${JSON.stringify(sd.dpsByType)}, EHP ${sd.ehp}, ${M.fmt(sd.thrustToMass)} cm/s², top speed in ${M.fmt(sd.topSpeedTime)} s, capacitor -${M.fmt(sd.capDrain)}/+${sd.capRegen} per s`);

// Speed, against the game's own step (Ship.cpp simulateLinearMotion and updateThrottleResponse, 60 a second).
{
  const fly = (st) => {
    const drag = st.BaseDragCoefficient + st.Ship_Mass * st.DragPerMassUnit, cap = st.MaxLinearSpeed > 0 ? st.MaxLinearSpeed * 100 : Infinity, v = [0];
    let u = 0;
    for (let i = 1; i < 60 * 400; i++) { u = Math.min(1, u + 1 / 60 / Math.max(st.ThrottleRampUpTime, 0.01)); v.push(Math.min(cap, v[i - 1] + (st.Engine_Thrust_Power * u - v[i - 1] * drag) / st.Ship_Mass / 60)); }
    const top = v[v.length - 1];
    return { top, time: v.findIndex((x) => x >= top * 0.95) / 60 };
  };
  const base = { Ship_Mass: 1000, Engine_Thrust_Power: 350000, BaseDragCoefficient: 80, DragPerMassUnit: 0.15, MaxLinearSpeed: 30, ThrottleRampUpTime: 2, RotationThrustPercentOfEnginePower: 10, MaxAngularSpeedDegrees: 90, Skeleton_Crew: 60, Current_Crew: 100 };
  const at = (o) => M.shipDerived(P, { data: { Ship_Stats: Object.assign({}, base, o) } });
  for (const o of [{}, { Engine_Thrust_Power: 2e6 }, { Ship_Mass: 8000, Engine_Thrust_Power: 1350000 }, { Ship_Mass: 1000000 }, { MaxLinearSpeed: 0 }, { ThrottleRampUpTime: 0 }, { ThrottleRampUpTime: 30 }, { MaxLinearSpeed: 2 }]) {
    const d = at(o), f = fly(Object.assign({}, base, o));
    ok(Math.abs(d.topSpeed - f.top) < f.top * 0.001 && Math.abs(d.topSpeedTime - f.time) < 0.06, `speed ${JSON.stringify(o)}: ${d.topSpeed} in ${d.topSpeedTime} s, flown ${f.top} in ${f.time} s`);
  }
  ok(Math.abs(at({}).topSpeed - 350000 / 230) < 1e-6 && !at({}).speedCapped && at({}).thrustForMax === 690000, "ShipTest's numbers: 15.2 m/s, limited by thrust");
  ok(at({ Engine_Thrust_Power: 690001 }).speedCapped && at({ Engine_Thrust_Power: 2e6 }).topSpeed === 3000, "enough thrust: Max speed caps it");
  ok(at({ Current_Crew: 30 }).topSpeed === at({}).topSpeed / 2, "half the skeleton crew, half the thrust");
  const none = at({ Engine_Thrust_Power: 0 }), slick = at({ BaseDragCoefficient: 0, DragPerMassUnit: 0 });
  ok(none.topSpeed === 0 && none.topSpeedTime === Infinity && none.turnRate === 0, "no thrust");
  ok(slick.topSpeed === 3000 && Math.abs(slick.topSpeedTime - (2 + (2850 - 350) / 350)) < 1e-9, "no drag");
  ok(at({}).turnRate === 90 && Math.abs(at({ Ship_Mass: 20000 }).turnRate - 35000 / 3080) < 1e-9, "turn rate");
}
// Troop capacity: absent (the game's 0) until set, then written as a whole number after the running cost.
{
  const t = M.newItem(M.newProject(), "ship", "Trooper", []);
  ok(!("Troop_Capacity" in t.data), "no troop capacity until set");
  M.set(t.data, "ReverseEngineering.Pips", 5, "ship"); M.set(t.data, "Troop_Capacity", 12, "ship");
  ok(/"Operation_Cost": 0,\n  "Troop_Capacity": 12,\n/.test(M.formatHbdata("ship", t.data)), "troop capacity exported");
}

// 5. Axes: game (X fwd, Y right, Z up) <-> three (X, Z, Y); rotators survive the trip both ways.
const A = M.Axes;
ok(JSON.stringify(A.toThree({ X: 1, Y: 2, Z: 3 })) === "[1,3,2]" && JSON.stringify(A.fromThree([1, 3, 2])) === '{"X":1,"Y":2,"Z":3}', "positions");
const close = (a, b) => Math.abs(a - b) < 1e-6;
for (const r of [{ Pitch: 0, Yaw: 0, Roll: 0 }, { Pitch: 30, Yaw: 0, Roll: 0 }, { Pitch: 0, Yaw: 90, Roll: 0 }, { Pitch: 0, Yaw: 0, Roll: 45 }, { Pitch: -20, Yaw: 135, Roll: 70 }, { Pitch: 80, Yaw: -170, Roll: -100 }]) {
  const back = A.rotatorFromThree(A.rotatorToThree(r));
  ok(close(back.Pitch, r.Pitch) && close(back.Yaw, r.Yaw) && close(back.Roll, r.Roll), "rotator round trip " + JSON.stringify(r) + " -> " + JSON.stringify(back));
}
// Yaw 90 turns forward (game +X) to game +Y (right): in three, +Z.
const m = A.rotatorToThree({ Pitch: 0, Yaw: 90, Roll: 0 });
ok(close(m[0][0], 0) && close(m[2][0], 1), "yaw 90: forward -> right");
// Pitch 30 raises the nose: forward gains +Z (game up) = three +Y.
const pm = A.rotatorToThree({ Pitch: 30, Yaw: 0, Roll: 0 });
ok(close(pm[1][0], 0.5), "pitch up raises the nose");
// A project saved before mounts became hardpoints opens with the new keys, in the same order.
const old = JSON.parse(M.save(P));
old.budgets.Small_Ship = { maxMounts: 2, maxMounts_Small_Weapon: 1, minSpeed: 5 };
for (const s of old.ships) { const d = s.data; const e = Object.entries(d); for (const [k] of e) delete d[k]; for (const [k, v] of e) d[k === "WeaponHardpoints" ? "WeaponMounts" : k] = v;
  d.WeaponMounts = d.WeaponMounts.map((m) => ({ MountName: m.HardpointName, SocketName: m.SocketName, MountType: m.HardpointType.replace("_Hardpoint", "_Mount"), MaxWeaponSize: m.MaxWeaponSize, DefaultWeaponClass: m.DefaultWeaponClass })); }
const re = M.load(JSON.stringify(old));
ok(re.ships.every((s, i) => JSON.stringify(s.data) === JSON.stringify(P.ships[i].data)), "old mounts load as hardpoints");
ok(Object.keys(re.budgets.Small_Ship).join(",") === "maxHardpoints,maxHardpoints_Small_Weapon,minSpeed", "old mount budgets load as hardpoint budgets");
// A version 1 project kept max speed in cm/s: it opens in m/s, budgets too, and saves as version 2.
{
  const v1 = JSON.parse(M.save(P)); v1.version = 1;
  for (const s of v1.ships) s.data.Ship_Stats.MaxLinearSpeed = 3000;
  v1.budgets.Small_Ship = { minSpeed: 2500, maxSpeed: 6000, maxHullHP: 100 };
  const up = M.load(JSON.stringify(v1));
  ok(up.version === 2 && up.ships.every((s) => s.data.Ship_Stats.MaxLinearSpeed === 30), "v1 max speed cm/s -> m/s");
  ok(up.budgets.Small_Ship.minSpeed === 25 && up.budgets.Small_Ship.maxSpeed === 60 && up.budgets.Small_Ship.maxHullHP === 100, "v1 speed budgets -> m/s");
  ok(M.load(M.save(up)).ships.every((s) => s.data.Ship_Stats.MaxLinearSpeed === 30), "migrated once only");
  let threw = false; try { M.load(JSON.stringify(Object.assign(v1, { version: 3 }))); } catch (e) { threw = true; }
  ok(threw, "newer format refused");
}
// Merging a change another tool made on disk into the open project (merge3).
{
  const base = M.newProject();
  const a = M.newItem(base, "ship", "Alpha"), b = M.newItem(base, "ship", "Bravo"), c = M.newItem(base, "ship", "Charlie");
  const mine = M.load(M.save(base)), theirs = M.load(M.save(base));
  const byName = (Q, nm) => Q.ships.find((x) => x.name === nm);
  byName(theirs, "Alpha").data.Sockets = [{ Name: "S1", Location: { X: 1, Y: 0, Z: 0 }, Rotation: { Pitch: 0, Yaw: 0, Roll: 0 } }]; // disk only
  byName(mine, "Bravo").editor.notes = "mine";                                                                                       // here only
  byName(mine, "Charlie").editor.notes = "mine"; byName(theirs, "Charlie").editor.notes = "theirs";                                // both
  M.newItem(theirs, "ship", "Delta");                                                                                                  // new on disk
  M.newItem(mine, "ship", "Echo");                                                                                                     // new here
  theirs.settings.beamTicksPerSecond = 30;
  let r = M.merge3(base, mine, theirs, "mine");
  ok(byName(r.P, "Alpha").data.Sockets.length === 1, "merge: a change on disk comes in");
  ok(byName(r.P, "Bravo").editor.notes === "mine", "merge: a change here stays");
  ok(byName(r.P, "Charlie").editor.notes === "mine" && r.conflicts.length === 1 && r.conflicts[0].name === "Charlie", "merge: changed in both is a conflict, kept mine");
  ok(byName(r.P, "Delta") && byName(r.P, "Echo"), "merge: items new on either side are kept");
  ok(r.P.settings.beamTicksPerSecond === 30, "merge: settings changed on disk come in");
  ok(r.taken.includes("Alpha") && r.added.includes("Delta"), "merge: reports what came in");
  r = M.merge3(base, mine, theirs, "theirs");
  ok(byName(r.P, "Charlie").editor.notes === "theirs", "merge: a conflict can take the file's");
  const gone = M.load(M.save(base)); gone.ships = gone.ships.filter((x) => x.name !== "Bravo" && x.name !== "Alpha");
  r = M.merge3(base, mine, gone, "mine");
  ok(!byName(r.P, "Alpha") && byName(r.P, "Bravo"), "merge: deleted on disk goes, unless changed here");
  void a; void b; void c;
}
// Uniform scale: everything placed grows by the factor, back again exactly; the model file's mismatch is warned about.
{
  const Q = M.newProject(), s = M.newItem(Q, "ship", "Scaled"), d = s.data;
  d.Sockets = [{ Name: "EngineSocket", Location: { X: -100, Y: 5, Z: 2.5 }, Rotation: { Pitch: 10, Yaw: 0, Roll: 0 } }];
  d.MeshBoundsExtent = { X: 660, Y: 150, Z: 120 };
  s.editor.model = { path: "a.glb", scale: 100, rot: [0, 90, 0], offset: [10, 0, 0] };
  const before = JSON.stringify(s);
  M.scaleShip(s, 10);
  ok(d.Sockets[0].Location.X === -1000 && d.Sockets[0].Location.Z === 25 && d.Sockets[0].Rotation.Pitch === 10, "scale: sockets move out, rotations stay");
  ok(d.MeshBoundsExtent.X === 6600 && d.MovementCollisionExtent.X === 500 && d.EngineMeshScale.X === 10, "scale: bounds, collision box and engine mesh");
  ok(s.editor.model.scale === 1000 && s.editor.model.offset[0] === 100 && s.editor.model.scaled === 10, "scale: the model as shown");
  ok(M.validate(Q).some((p) => p.item === s && /its model file isn't/.test(p.msg)), "scale: warns that the file is still its old size");
  M.scaleShip(s, 0.1);
  ok(JSON.stringify(s) === before, "scale: x10 then x0.1 gives the ship back");
}
// The shared units file is the same one the Hull Blockout has.
{
  const fs2 = require("fs"), p2 = require("path"), read = (f) => fs2.readFileSync(f, "utf8").replace(/\r/g, "");
  const other = p2.join(__dirname, "../../Derelict-Empires-Hull-Blockout-0.2-source/app/js/scale.js");
  if (fs2.existsSync(other)) ok(read(other) === read(p2.join(__dirname, "../app/js/scale.js")), "scale.js matches the Hull Blockout's");
}
console.log(`model.js: ${n} checks passed`);
