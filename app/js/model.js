// The Ship Designer's project model: the .deships format, .hbdata reading and writing (number-exact, key order
// kept), derived stats, validation, and the game <-> viewer axis conversion. No DOM: the tests run it in Node.
(function (root) {
  const Schema = root.Schema || (typeof require !== "undefined" ? require("./schema.js") : null);
  const { ENUMS, HARDPOINT_ACCEPTS, TYPES } = Schema;
  const FORMAT = "deships", VERSION = 2; // 2: MaxLinearSpeed (and the speed budgets) in m/s, not cm/s
  const KINDS = ["ship", "weapon", "projectile"];
  const LIST = { ship: "ships", weapon: "weapons", projectile: "projectiles" };

  // ---------------------------------------------------------------- paths in objects
  const get = (o, path) => path.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
  function set(o, path, v, kind) {
    const ks = path.split(".");
    let cur = o;
    for (let i = 0; i < ks.length - 1; i++) {
      if (cur[ks[i]] == null || typeof cur[ks[i]] !== "object") insertOrdered(cur, ks[i], {}, kind, ks.slice(0, i).join("."));
      cur = cur[ks[i]];
    }
    const last = ks[ks.length - 1];
    if (last in cur) cur[last] = v; else insertOrdered(cur, last, v, kind, ks.slice(0, -1).join("."));
  }
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  // The schema's key order inside a parent object (parentPath "" = top level, "Ship_Stats"...).
  function schemaKeys(kind, parentPath) {
    const pre = parentPath ? parentPath + "." : "", seen = [];
    for (const f of TYPES[kind].fields) {
      if (!f.path.startsWith(pre)) continue;
      const k = f.path.slice(pre.length).split(".")[0];
      if (!seen.includes(k)) seen.push(k);
    }
    return seen;
  }
  // Insert a missing key where the C++ order puts it (after the nearest schema key before it that's present), so
  // files keep the game's key order and git diffs stay small.
  function insertOrdered(obj, key, value, kind, parentPath) {
    const order = kind ? schemaKeys(kind, parentPath || "") : [];
    const idx = order.indexOf(key);
    if (idx < 0) { obj[key] = value; return; }
    let after = null;
    for (let i = idx - 1; i >= 0; i--) if (order[i] in obj) { after = order[i]; break; }
    const entries = Object.entries(obj);
    for (const k of Object.keys(obj)) delete obj[k];
    if (after === null) obj[key] = value;
    for (const [k, v] of entries) { obj[k] = v; if (k === after) obj[key] = value; }
  }

  // ---------------------------------------------------------------- fields
  const fieldsOf = (kind) => TYPES[kind].fields;
  const field = (kind, path) => fieldsOf(kind).find((f) => f.path === path);
  // A field applies to this item (weapon behaviour by kind, homing by projectile kind).
  const applies = (f, data) => !f.kinds || f.kinds.includes(data.Kind);

  // A new asset's data: every applicable field at its default, in C++ order. Optional groups (reverse engineering)
  // are left out until edited.
  function newData(kind, over) {
    const d = {};
    for (const f of fieldsOf(kind)) {
      if (f.optional) continue;
      if (f.kinds && !f.kinds.includes((over && over.Kind) || field(kind, "Kind").def)) continue;
      set(d, f.path, clone(f.def), kind);
    }
    if (over) for (const [p, v] of Object.entries(over)) set(d, p, v, kind);
    return d;
  }
  // After a kind change: add the fields the new kind uses (others are kept as they were).
  function ensureKindFields(kind, data) {
    for (const f of fieldsOf(kind)) if (!f.optional && applies(f, data) && get(data, f.path) === undefined) set(data, f.path, clone(f.def), kind);
  }

  // ---------------------------------------------------------------- .hbdata text
  // A JSON parser that also records which number literals had a decimal point or exponent, by path ("Ship_Stats.X",
  // arrays as "*"), so unknown float keys keep their ".0" on export.
  function parseJsonTracked(text) {
    let i = 0;
    const floats = new Set();
    const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
    const fail = (m) => { throw new Error(`JSON: ${m} at ${i}`); };
    function val(path) {
      ws();
      const c = text[i];
      if (c === "{") {
        i++; const o = {}; ws();
        if (text[i] === "}") { i++; return o; }
        for (;;) {
          ws(); if (text[i] !== '"') fail("key expected");
          const k = str(); ws(); if (text[i++] !== ":") fail(": expected");
          o[k] = val(path ? path + "." + k : k); ws();
          if (text[i] === ",") { i++; continue; }
          if (text[i] === "}") { i++; return o; }
          fail(", or } expected");
        }
      }
      if (c === "[") {
        i++; const a = []; ws();
        if (text[i] === "]") { i++; return a; }
        for (;;) {
          a.push(val(path + ".*")); ws();
          if (text[i] === ",") { i++; continue; }
          if (text[i] === "]") { i++; return a; }
          fail(", or ] expected");
        }
      }
      if (c === '"') return str();
      const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 40));
      if (m) { i += m[0].length; if (m[1] || m[2]) floats.add(path); return Number(m[0]); }
      for (const [lit, v] of [["true", true], ["false", false], ["null", null]]) if (text.startsWith(lit, i)) { i += lit.length; return v; }
      fail("value expected");
    }
    function str() {
      const s = i; i++;
      while (text[i] !== '"') { if (text[i] === "\\") i++; i++; if (i > text.length) fail("unterminated string"); }
      i++;
      return JSON.parse(text.slice(s, i));
    }
    const v = val("");
    ws(); if (i < text.length) fail("trailing text");
    return { value: v, floats };
  }

  function parseHbdata(text) {
    const type = (text.match(/^type\s*=\s*(\S+)/m) || [])[1] || "";
    const brace = text.indexOf("{");
    if (brace < 0) return { type, data: {}, floats: [] };
    const r = parseJsonTracked(text.slice(brace));
    return { type, data: r.value, floats: [...r.floats] };
  }

  // Python-style number text: floats always have a point (24000.0, -0.0), like the game's existing files.
  function numText(v, asFloat) {
    if (!Number.isFinite(v)) return "0";
    if (!asFloat) return String(Math.round(v));
    if (Object.is(v, -0)) return "-0.0";
    if (Number.isInteger(v) && Math.abs(v) < 1e16) return v.toFixed(1);
    return String(v);
  }
  function stringify(kind, data, extraFloats) {
    const kinds = Schema.NUMBER_KINDS[kind] || {};
    const floats = new Set(extraFloats || []);
    const go = (v, path, ind) => {
      const pad = "  ".repeat(ind + 1), end = "  ".repeat(ind);
      if (Array.isArray(v)) {
        if (!v.length) return "[]";
        return "[\n" + v.map((x) => pad + go(x, path + ".*", ind + 1)).join(",\n") + "\n" + end + "]";
      }
      if (v && typeof v === "object") {
        const ks = Object.keys(v);
        if (!ks.length) return "{}";
        return "{\n" + ks.map((k) => pad + JSON.stringify(k) + ": " + go(v[k], path ? path + "." + k : k, ind + 1)).join(",\n") + "\n" + end + "}";
      }
      if (typeof v === "number") {
        const t = kinds[path];
        return numText(v, t ? t === "float" : floats.has(path) || !Number.isInteger(v));
      }
      return JSON.stringify(v);
    };
    return go(data, "", 0);
  }
  const HEADER = (short) => `# Hyperborea data asset (${short}), written by the Ship Designer. Edit it in the Ship Designer; edits here are overwritten on the next export.`;
  function formatHbdata(kind, data, extraFloats) {
    const t = TYPES[kind];
    return `${HEADER(t.short)}\ntype = ${t.type}\n${stringify(kind, data, extraFloats)}\n`;
  }
  // The part of a file the game reads (type line and body), for comparing exports with what's on disk.
  const bodyOf = (text) => { const i = text.search(/^type\s*=/m); return i < 0 ? text : text.slice(i).replace(/\r\n/g, "\n"); };

  // ---------------------------------------------------------------- project
  let seq = 0;
  const newId = (k) => `${k[0]}${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  function newProject() {
    return {
      format: FORMAT, version: VERSION,
      ships: [], weapons: [], projectiles: [],
      budgets: Object.fromEntries(ENUMS.HullSize.map((h) => [h, {}])),
      settings: { beamTicksPerSecond: 60, showRuntime: false },
      owned: {},        // asset file -> hash of the body the designer last imported or wrote
      gameProject: "",  // the Hyperborea project folder exports go to
    };
  }
  const items = (P, kind) => P[LIST[kind]];
  const allItems = (P) => KINDS.flatMap((k) => items(P, k).map((it) => it));
  const byId = (P, id) => allItems(P).find((x) => x.id === id) || null;
  const byFile = (P, kind, file) => {
    if (!file) return null;
    const lc = String(file).toLowerCase();
    return items(P, kind).find((x) => x.file.toLowerCase() === lc) || null;
  };
  const stemOf = (file) => String(file || "").split("/").pop().replace(/\.hbdata$/i, "");
  const safeStem = (s) => String(s || "").replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, "");
  const fileFor = (kind, name) => `${TYPES[kind].dir}/${name}.hbdata`;

  // A name unused by every item of the kind (case-insensitive: Windows file names) and by other files on disk.
  function uniqueName(P, kind, want, diskFiles) {
    const base = safeStem(want) || { ship: "NewShip", weapon: "NewWeapon", projectile: "NewProjectile" }[kind];
    const taken = new Set(items(P, kind).map((x) => x.name.toLowerCase()));
    const disk = new Set((diskFiles || []).map((f) => f.toLowerCase()));
    for (let i = 1; ; i++) {
      const n = i === 1 ? base : `${base}_${i}`;
      if (!taken.has(n.toLowerCase()) && !disk.has(fileFor(kind, n).toLowerCase())) return n;
    }
  }

  function newItem(P, kind, want, diskFiles, over) {
    const name = uniqueName(P, kind, want, diskFiles);
    const it = { id: newId(kind), kind, name, file: fileFor(kind, name), exported: false, data: newData(kind, over), floats: [], editor: { notes: "", model: null } };
    items(P, kind).push(it);
    return it;
  }
  function duplicate(P, it, diskFiles) {
    const c = clone(it);
    c.id = newId(it.kind); c.name = uniqueName(P, it.kind, it.name + "_Copy", diskFiles); c.file = fileFor(it.kind, c.name); c.exported = false;
    const list = items(P, it.kind);
    list.splice(list.indexOf(it) + 1, 0, c);
    return c;
  }
  // Rename: an item not yet in the game moves its file too, and every reference to it follows. One already in the
  // game keeps its file (levels and other assets point at it).
  function rename(P, it, want, diskFiles) {
    const others = { ...P, [LIST[it.kind]]: items(P, it.kind).filter((x) => x !== it) };
    const name = uniqueName(others, it.kind, want, diskFiles);
    it.name = name;
    if (!it.exported) {
      const old = it.file;
      it.file = fileFor(it.kind, name);
      relink(P, it.kind, old, it.file);
    }
    return name;
  }
  function relink(P, kind, oldFile, newFile) {
    const same = (a) => String(a || "").toLowerCase() === String(oldFile).toLowerCase();
    if (kind === "weapon") for (const s of P.ships) for (const m of s.data.WeaponHardpoints || []) if (same(m.DefaultWeaponClass)) m.DefaultWeaponClass = newFile;
    if (kind === "projectile") for (const w of P.weapons) if (w.data.Weapon && same(w.data.Weapon.ProjectileClass)) w.data.Weapon.ProjectileClass = newFile;
  }
  function remove(P, it) {
    const list = items(P, it.kind);
    list.splice(list.indexOf(it), 1);
  }
  // Ship hardpoints using a weapon; weapons using a projectile.
  function usedBy(P, it) {
    const same = (a) => String(a || "").toLowerCase() === it.file.toLowerCase();
    if (it.kind === "weapon") return P.ships.flatMap((s) => (s.data.WeaponHardpoints || []).filter((m) => same(m.DefaultWeaponClass)).map((m) => ({ item: s, hardpoint: m })));
    if (it.kind === "projectile") return P.weapons.filter((w) => same(get(w.data, "Weapon.ProjectileClass"))).map((w) => ({ item: w }));
    return [];
  }

  // Weapon mounts became hardpoints (the game's Ship_Weapon_Hardpoint): rename an older ship's or budget's keys in
  // place, keeping their order (WeaponMounts, MountName, MountType "X_Mount", maxMounts...).
  const renameKeys = (o, fn) => { if (!o || typeof o !== "object") return o; const e = Object.entries(o); for (const [k] of e) delete o[k]; for (const [k, v] of e) o[fn(k)] = v; return o; };
  function migrateShipData(d) {
    if (!d || !Array.isArray(d.WeaponMounts)) return d;
    renameKeys(d, (k) => (k === "WeaponMounts" ? "WeaponHardpoints" : k));
    for (const m of d.WeaponHardpoints) {
      renameKeys(m, (k) => ({ MountName: "HardpointName", MountType: "HardpointType" })[k] || k);
      if (typeof m.HardpointType === "string") m.HardpointType = m.HardpointType.replace(/_Mount$/, "_Hardpoint");
    }
    return d;
  }
  const migrateBudget = (b) => renameKeys(b, (k) => k.replace(/^maxMounts/, "maxHardpoints"));

  // Load a .deships (JSON) into a project, filling anything an older file lacks.
  function load(text) {
    const o = JSON.parse(text);
    if (o.format !== FORMAT) throw new Error("Not a Ship Designer project (.deships).");
    const from = Number(o.version) || 1;
    if (from > VERSION) throw new Error(`This project was saved by a newer Ship Designer (format ${from}).`);
    const P = Object.assign(newProject(), o);
    P.version = VERSION;
    P.settings = Object.assign(newProject().settings, o.settings || {});
    for (const h of ENUMS.HullSize) P.budgets[h] = migrateBudget(P.budgets[h] || {});
    for (const k of KINDS) for (const it of items(P, k)) { it.kind = k; it.floats = it.floats || []; it.editor = Object.assign({ notes: "", model: null }, it.editor || {}); }
    for (const it of P.ships) migrateShipData(it.data);
    // Version 1 kept max speed in cm/s (UE's units); the game's data is m/s now.
    if (from < 2) {
      const toMs = (v) => (typeof v === "number" ? v / 100 : v);
      for (const it of P.ships) if (it.data && it.data.Ship_Stats && "MaxLinearSpeed" in it.data.Ship_Stats) it.data.Ship_Stats.MaxLinearSpeed = toMs(it.data.Ship_Stats.MaxLinearSpeed);
      for (const h of ENUMS.HullSize) for (const k of ["minSpeed", "maxSpeed"]) if (k in P.budgets[h]) P.budgets[h][k] = toMs(P.budgets[h][k]);
    }
    return P;
  }
  // JSON.stringify writes -0 as 0; the game's files have "Roll": -0.0, so keep it (JSON.parse reads -0.0 as -0).
  const NEG0 = "\u0000neg0";
  const save = (P) => JSON.stringify(P, (k, v) => (Object.is(v, -0) ? NEG0 : v), 1).replace(/"\\u0000neg0"/g, "-0.0");

  // ---------------------------------------------------------------- merging a change made on disk
  // Another tool (the Hull Blockout) wrote the open project. base: the file as this window last read or wrote it;
  // mine: the project in memory; theirs: the file now (all projects). Merged item by item (by id): an item changed
  // on one side only takes that side; changed on both, it's a conflict, settled by prefer ("theirs" or "mine").
  // Top-level settings, budgets and owned hashes merge key by key the same way.
  // Returns { P, taken: [names from disk], conflicts: [{ kind, id, name }], added, removed }.
  function merge3(base, mine, theirs, prefer) {
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const out = clone(mine);
    const res = { taken: [], conflicts: [], added: [], removed: [] };
    const pick = (b, m, t, label) => {
      if (eq(m, b)) return t;
      if (eq(t, b) || eq(m, t)) return m;
      if (label) res.conflicts.push(label);
      return prefer === "theirs" ? t : m;
    };
    for (const k of KINDS) {
      const B = new Map(items(base, k).map((x) => [x.id, x])), Mi = new Map(items(mine, k).map((x) => [x.id, x])), T = new Map(items(theirs, k).map((x) => [x.id, x]));
      const list = [];
      // Theirs' order, then items only mine has.
      for (const t of items(theirs, k)) {
        const b = B.get(t.id), m = Mi.get(t.id);
        if (!m) {
          if (!b) { list.push(clone(t)); res.added.push(t.name); continue; } // new on disk
          // deleted here: stays deleted unless disk changed it
          if (eq(t, b)) continue;
          res.conflicts.push({ kind: k, id: t.id, name: t.name });
          if (prefer === "theirs") { list.push(clone(t)); res.taken.push(t.name); }
          continue;
        }
        const r = b ? pick(b, m, t, { kind: k, id: t.id, name: t.name }) : (eq(m, t) ? m : (res.conflicts.push({ kind: k, id: t.id, name: t.name }), prefer === "theirs" ? t : m));
        if (r === t && !eq(m, t)) res.taken.push(t.name);
        list.push(clone(r));
      }
      for (const m of items(mine, k)) {
        if (T.has(m.id)) continue;
        const b = B.get(m.id);
        if (!b) { list.push(clone(m)); continue; } // new here
        // deleted on disk: goes unless changed here
        if (eq(m, b)) { res.removed.push(m.name); continue; }
        res.conflicts.push({ kind: k, id: m.id, name: m.name });
        if (prefer === "theirs") res.removed.push(m.name); else list.push(clone(m));
      }
      out[LIST[k]] = list;
    }
    const lists = new Set(Object.values(LIST));
    const keys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)].filter((k) => !lists.has(k)));
    for (const k of keys) {
      const b = base[k], m = mine[k], t = theirs[k];
      const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
      if (isObj(m) && isObj(t)) {
        const o = {};
        for (const kk of new Set([...Object.keys(m), ...Object.keys(t), ...Object.keys(isObj(b) ? b : {})])) {
          const v = pick(isObj(b) ? b[kk] : undefined, m[kk], t[kk], null);
          if (v !== undefined) o[kk] = clone(v);
        }
        out[k] = o;
      } else {
        const v = pick(b, m, t, null);
        if (v === undefined) delete out[k]; else out[k] = clone(v);
      }
    }
    res.P = load(save(out));
    return res;
  }

  // A project from the game's files. g: { project, files: [{file, text, hash}], models: {meshName: sourcePath} }
  function fromGame(g) {
    const P = newProject();
    P.gameProject = g.project || "";
    for (const f of g.files) {
      const r = parseHbdata(f.text);
      const kind = Schema.kindOfType(r.type);
      if (!kind) continue;
      if (kind === "ship") migrateShipData(r.data);
      const it = { id: newId(kind), kind, name: stemOf(f.file), file: f.file, exported: true, data: r.data, floats: r.floats, editor: { notes: "", model: null } };
      const src = g.models && it.data.Mesh && g.models[String(it.data.Mesh).toLowerCase()];
      if (src) it.editor.model = Object.assign(defaultModelXform(src), { path: src, autoOrient: kind === "ship" });
      items(P, kind).push(it);
      P.owned[f.file] = f.hash;
    }
    for (const k of KINDS) items(P, k).sort((a, b) => a.name.localeCompare(b.name));
    return P;
  }

  // ---------------------------------------------------------------- uniform scale
  // A ship f times bigger in every direction: its source model (as shown), sockets, collision box, mesh bounds and
  // engine mesh. The model file isn't touched and the game shows a file at the file's own size, so editor.model.scaled
  // keeps the factor and validate warns until the file matches.
  function scaleShip(it, f) {
    if (!(f > 0) || !Number.isFinite(f)) throw new Error("A scale must be above zero.");
    const d = it.data, by = (v) => { if (v) for (const c of ["X", "Y", "Z"]) if (typeof v[c] === "number") v[c] = tidy(v[c] * f); };
    for (const s of d.Sockets || []) by(s.Location);
    for (const k of ["MovementCollisionCenter", "MovementCollisionExtent", "MeshBoundsOrigin", "MeshBoundsExtent", "EngineMeshScale"]) by(d[k]);
    const x = it.editor.model;
    if (x) {
      x.scale = +(n(x.scale) * f).toPrecision(9); x.offset = (x.offset || [0, 0, 0]).map((v) => tidy(n(v) * f));
      const all = +((x.scaled || 1) * f).toPrecision(9);
      if (Math.abs(all - 1) < 1e-6) delete x.scaled; else x.scaled = all;
    }
    return it;
  }

  // ---------------------------------------------------------------- models (viewer)
  // How a source model maps into game space: Unreal-exported FBX is already in game units with Z up as the FBX
  // loader reads it (Y-up in three.js, which the viewer turns back); glTF is metres, Y up.
  function defaultModelXform(p) {
    const ext = String(p || "").split(".").pop().toLowerCase();
    return { path: p, scale: ext === "glb" || ext === "gltf" ? 100 : 1, rot: [0, 0, 0], offset: [0, 0, 0] };
  }

  // ---------------------------------------------------------------- derived stats (never exported)
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const shotDamage = (ws) => (n(ws.Primary_Weapon_Damage) > 0 ? n(ws.Primary_Weapon_Damage) : n(ws.Second_Weapon_Damage));
  const shotDamageType = (ws) => (n(ws.Primary_Weapon_Damage) > 0 ? ws.Primary_Damage_Type : ws.Damage_Type);
  // DPS: Fire_Rate is shots a minute (the game fires every 60 / rate s). A beam deals its damage every tick it
  // touches, and pays Capacitor_Cost and Ammo_Charge_Cost per second.
  function weaponDerived(P, w) {
    const ws = w.data.WeaponStats || {}, beam = w.data.Kind === "Beam";
    const tps = n(P.settings.beamTicksPerSecond) || 60;
    const shotsPerSec = beam ? tps : n(ws.Fire_Rate) / 60;
    const dps = shotDamage(ws) * shotsPerSec;
    const capPerSec = beam ? n(ws.Capacitor_Cost) : n(ws.Capacitor_Cost) * n(ws.Fire_Rate) / 60;
    const ammoPerSec = beam ? n(ws.Ammo_Charge_Cost) : n(ws.Ammo_Charge_Cost) * n(ws.Fire_Rate) / 60;
    const ammoSeconds = ammoPerSec > 0 ? n(ws.Max_Ammo_Charges) / ammoPerSec : Infinity;
    return { dps, damageType: shotDamageType(ws), shotDamage: shotDamage(ws), shotsPerSec, capPerSec, ammoSeconds, beam };
  }
  // Speed from thrust against mass, as the game flies it (Ship.cpp simulateLinearMotion): drag = base + mass x drag
  // per mass, so the speed settles at thrust / drag, and Max speed only caps it (0 = no cap). Too small a crew (below
  // the skeleton crew) weakens the engines. Speeds in cm/s, like thrust / mass; turning in degrees/s.
  function shipSpeed(st) {
    const mass = Math.max(n(st.Ship_Mass), 1), skeleton = Math.max(n(st.Skeleton_Crew), 0);
    const crew = skeleton > 0 ? Math.min(Math.max(n(st.Current_Crew), 0) / skeleton, 1) : 1;
    const thrust = Math.max(n(st.Engine_Thrust_Power), 0) * crew;
    const drag = n(st.BaseDragCoefficient) + mass * n(st.DragPerMassUnit), accel = thrust / mass;
    const cap = n(st.MaxLinearSpeed) > 0 ? n(st.MaxLinearSpeed) * 100 : Infinity; // m/s -> cm/s
    const thrustSpeed = thrust <= 0 ? 0 : drag > 0 ? thrust / drag : Infinity;
    const topSpeed = Math.min(thrustSpeed, cap);
    // Time to 95% of it from rest: the throttle ramps up linearly over the ramp time, then stays full.
    const ramp = Math.max(n(st.ThrottleRampUpTime), 0.01), tau = drag > 0 ? mass / drag : Infinity, goal = topSpeed * 0.95;
    const inRamp = (t) => (drag > 0 ? thrustSpeed / ramp * (t + tau * Math.expm1(-t / tau)) : accel * t * t / (2 * ramp));
    const vRamp = inRamp(ramp);
    let topSpeedTime = Infinity;
    if (topSpeed > 0 && Number.isFinite(topSpeed)) {
      if (vRamp >= goal) {
        let lo = 0, hi = ramp;
        for (let i = 0; i < 50; i++) { const t = (lo + hi) / 2; if (inRamp(t) < goal) lo = t; else hi = t; }
        topSpeedTime = hi;
      } else topSpeedTime = ramp + (drag > 0 ? tau * Math.log((thrustSpeed - vRamp) / (thrustSpeed - goal)) : (goal - vRamp) / accel);
    }
    const turnThrust = thrust * Math.max(n(st.RotationThrustPercentOfEnginePower), 0) / 100;
    const turnRate = Math.min(turnThrust <= 0 ? 0 : drag > 0 ? turnThrust / drag : Infinity, Math.max(n(st.MaxAngularSpeedDegrees), 0));
    return { thrustToMass: accel, drag, thrustSpeed, topSpeed, speedCapped: thrustSpeed > cap, topSpeedTime, turnRate, crewFactor: crew,
      thrustForMax: Number.isFinite(cap) && crew > 0 ? cap * drag / crew : null };
  }
  function shipDerived(P, s) {
    const st = s.data.Ship_Stats || {};
    const byType = {}; let dps = 0, cap = 0;
    const hardpoints = s.data.WeaponHardpoints || [];
    for (const m of hardpoints) {
      const w = byFile(P, "weapon", m.DefaultWeaponClass);
      if (!w) continue;
      const d = weaponDerived(P, w);
      dps += d.dps; cap += d.capPerSec;
      byType[d.damageType] = (byType[d.damageType] || 0) + d.dps;
    }
    const regen = n(st.Capacitor_RegenPerSecond), net = cap - regen;
    return {
      dps, dpsByType: byType, hardpoints: hardpoints.length,
      ehp: n(st.Hull_HitPointsMax) + n(st.Armor_HitPointsMax), armorThreshold: n(st.Armor_Threshold),
      ...shipSpeed(st),
      capDrain: cap, capRegen: regen, sustain: net > 0 ? n(st.Capacitor_EnergyMax) / net : Infinity,
      operationCost: n(s.data.Operation_Cost), upkeep: n(st.Material_Upkeep),
    };
  }

  // ---------------------------------------------------------------- validation
  // { level: "error" | "warn", item, field, msg, fix? }. Errors block export unless overridden; warnings don't.
  const BUDGETS = [
    { key: "maxHullHP", label: "Max hull HP", get: (s, d) => n(get(s.data, "Ship_Stats.Hull_HitPointsMax")), max: true },
    { key: "maxArmorHP", label: "Max armor HP", get: (s) => n(get(s.data, "Ship_Stats.Armor_HitPointsMax")), max: true },
    { key: "maxDPS", label: "Max total DPS", get: (s, d) => d.dps, max: true },
    { key: "maxHardpoints", label: "Max hardpoints", get: (s) => (s.data.WeaponHardpoints || []).length, max: true },
    ...ENUMS.WeaponSize.map((z) => ({ key: "maxHardpoints_" + z, label: `Max ${z.replace("_Weapon", "").toLowerCase()} hardpoints`, get: (s) => (s.data.WeaponHardpoints || []).filter((m) => m.MaxWeaponSize === z).length, max: true })),
    { key: "maxOperationCost", label: "Max operation cost", get: (s) => n(s.data.Operation_Cost), max: true },
    { key: "maxUpkeep", label: "Max upkeep", get: (s) => n(get(s.data, "Ship_Stats.Material_Upkeep")), max: true },
    { key: "minSpeed", label: "Min speed (m/s)", get: (s) => n(get(s.data, "Ship_Stats.MaxLinearSpeed")), max: false },
    { key: "maxSpeed", label: "Max speed (m/s)", get: (s) => n(get(s.data, "Ship_Stats.MaxLinearSpeed")), max: true },
  ];
  const fmt = (v) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString("en-US") : String(+(+v).toFixed(2)));
  const sizeRank = (z) => ENUMS.WeaponSize.indexOf(z);
  // The engine's built-in primitives: meshes the game uses that live in the engine, not under Content/assets.
  const BUILTIN_MESHES = ["shape_cube.mesh", "shape_sphere.mesh", "shape_cylinder.mesh", "shape_cone.mesh", "shape_plane.mesh"];
  // A socket name that names a hardpoint type ("LMountMissile01") but sits on another type looks swapped.
  const NAME_HINTS = [[/ballistic/i, "Ballistic_Hardpoint"], [/missile/i, "Missile_Hardpoint"], [/beam|energy|laser/i, "Energy_Hardpoint"], [/hybrid/i, "Hybrid_Hardpoint"], [/composite/i, "Composite_Hardpoint"]];

  // scan: what's in the game project (optional): { meshes: [lowercase names], files: [asset paths], ai: [paths] }
  function validate(P, scan) {
    const out = [];
    const add = (level, item, field, msg, fix) => out.push({ level, item, field, msg, fix });
    const meshes = scan ? new Set([...(scan.meshes || []), ...BUILTIN_MESHES]) : null;
    const diskFiles = scan ? new Set((scan.files || []).map((f) => f.toLowerCase())) : null;
    const pendingModel = (it) => it.editor && it.editor.model && it.editor.model.path;
    const checkMesh = (it, path, label, required) => {
      const m = get(it.data, path);
      if (!m) { if (required) add("warn", it, path, `${label} is empty: the game shows nothing.`); return; }
      if (!/\.mesh$/i.test(m)) add("error", it, path, `${label} "${m}" isn't a .mesh name.`);
      else if (meshes && !meshes.has(String(m).toLowerCase())) {
        if (path === "Mesh" && pendingModel(it)) add("warn", it, path, `${label} ${m} isn't in the project yet: export copies the source model, then import it in the Hyperborea editor.`);
        else add("error", it, path, `${label} ${m} isn't in the project (no such .mesh under Content/assets).`);
      }
    };
    const checkMax = (it, cur, max, label) => {
      const c = get(it.data, cur), m = get(it.data, max);
      if (typeof c === "number" && typeof m === "number" && c > m)
        add("error", it, cur, `${label} is ${fmt(c)}, above its max of ${fmt(m)}.`, { set: cur, value: m, label: `Set to ${fmt(m)}` });
    };
    const names = {};
    for (const it of allItems(P)) {
      const k = it.kind + ":" + it.file.toLowerCase();
      if (names[k]) add("error", it, null, `Same file as ${names[k].name}: ${it.file}.`); else names[k] = it;
      if (!safeStem(it.name) || safeStem(it.name) !== it.name) add("error", it, null, `Name "${it.name}" can only use letters, digits, _ and -.`);
    }

    for (const s of P.ships) {
      const d = s.data, sockets = d.Sockets || [];
      const sockName = new Set(sockets.map((x) => String(x.Name).toLowerCase()));
      const seen = new Set();
      for (const x of sockets) {
        const lc = String(x.Name || "").toLowerCase();
        if (!lc) add("error", s, "Sockets", "A socket has no name.");
        else if (seen.has(lc)) add("error", s, "Sockets", `Two sockets are named ${x.Name}.`);
        seen.add(lc);
      }
      const mounted = new Set();
      (d.WeaponHardpoints || []).forEach((m, i) => {
        const where = `Hardpoint ${i + 1} (${m.SocketName || "no socket"})`;
        const fld = `WeaponHardpoints.${i}`;
        if (!m.SocketName) add("error", s, fld, `${where} has no socket.`);
        else if (!sockName.has(String(m.SocketName).toLowerCase())) add("error", s, fld, `${where}: there's no socket named ${m.SocketName}.`);
        else mounted.add(String(m.SocketName).toLowerCase());
        const hint = NAME_HINTS.find(([re]) => re.test(m.SocketName || ""));
        if (hint && hint[1] !== m.HardpointType) add("warn", s, fld, `${where}: the socket's name suggests a ${hint[1]}, but the hardpoint is a ${m.HardpointType}. Swapped?`);
        if (!m.DefaultWeaponClass) { add("warn", s, fld, `${where} has no default weapon: it starts empty.`); return; }
        const w = byFile(P, "weapon", m.DefaultWeaponClass);
        if (!w) {
          if (!diskFiles || !diskFiles.has(String(m.DefaultWeaponClass).toLowerCase())) add("error", s, fld, `${where}: weapon ${m.DefaultWeaponClass} doesn't exist.`);
          return;
        }
        const wt = get(w.data, "WeaponStats.Weapon_Type"), wz = get(w.data, "WeaponStats.Weapon_Size");
        if (!(HARDPOINT_ACCEPTS[m.HardpointType] || []).includes(wt))
          add("error", s, fld, `${where}: ${w.name} is a ${wt} weapon on a ${m.HardpointType} (takes ${(HARDPOINT_ACCEPTS[m.HardpointType] || []).join(" or ") || "nothing"}). The game won't fit it.`);
        if (sizeRank(wz) > sizeRank(m.MaxWeaponSize)) add("error", s, fld, `${where}: ${w.name} is ${wz}, bigger than the hardpoint's ${m.MaxWeaponSize}.`);
      });
      const engine = get(d, "Pawn.EngineSocketName");
      if (engine && !sockName.has(String(engine).toLowerCase())) add("warn", s, "Pawn.EngineSocketName", `No socket named ${engine} for the engine: the engine mesh sits at the ship's origin.`);
      for (const x of sockets) {
        const lc = String(x.Name || "").toLowerCase();
        if (lc && !mounted.has(lc) && lc !== String(engine || "").toLowerCase()) add("warn", s, "Sockets", `Socket ${x.Name} has no hardpoint.`);
      }
      for (const f of fieldsOf("ship")) if (f.syncTo) checkMax(s, f.path, f.syncTo, f.label);
      checkMax(s, "Ship_Stats.Cargo_CapacityCurrent", "Ship_Stats.Cargo_CapacityMax", "Cargo current");
      const st = d.Ship_Stats || {};
      if (n(st.Skeleton_Crew) > n(st.Maximum_Crew)) add("error", s, "Ship_Stats.Skeleton_Crew", `Skeleton crew (${st.Skeleton_Crew}) is above the crew max (${st.Maximum_Crew}).`);
      if (n(st.Minimum_Crew) > n(st.Maximum_Crew)) add("error", s, "Ship_Stats.Minimum_Crew", `Crew min (${st.Minimum_Crew}) is above the crew max (${st.Maximum_Crew}).`);
      checkMesh(s, "Mesh", "Hull mesh", true);
      checkMesh(s, "EngineMesh", "Engine mesh", false);
      const sx = s.editor && s.editor.model && s.editor.model.scaled;
      if (sx) add("warn", s, "Mesh", `Scaled × ${+sx.toPrecision(4)} here, but its model file isn't: the game shows the file at its own size. Scale it in Blender by the same factor and choose it again.`);
      if (d.AIClass && scan && !(scan.ai || []).some((a) => a.toLowerCase() === String(d.AIClass).toLowerCase())) add("warn", s, "AIClass", `AI class ${d.AIClass} isn't in the project: the ship uses the default AI.`);
      const ext = d.MovementCollisionExtent || {};
      if (["X", "Y", "Z"].some((c) => !(n(ext[c]) > 0))) add("error", s, "MovementCollisionExtent", "The collision box needs a size above 0 on every axis.");
      // Budgets
      const b = P.budgets[st.HullSize] || {}, der = shipDerived(P, s);
      for (const r of BUDGETS) {
        const lim = b[r.key];
        if (lim === undefined || lim === null || lim === "") continue;
        const v = r.get(s, der);
        if (r.max ? v > lim : v < lim) add("warn", s, null, `${r.label} for ${st.HullSize}: ${fmt(v)} is ${r.max ? "over" : "under"} the budget of ${fmt(lim)} by ${fmt(Math.abs(v - lim))}${r.max && lim > 0 ? ` (${Math.round((v / lim - 1) * 100)}%)` : ""}.`, null);
      }
    }

    for (const w of P.weapons) {
      const d = w.data, ws = d.WeaponStats || {};
      checkMax(w, "WeaponStats.Current_Ammo_Charges", "WeaponStats.Max_Ammo_Charges", "Ammo current");
      if (n(ws.Min_Ammo_Charges) > n(ws.Max_Ammo_Charges)) add("error", w, "WeaponStats.Min_Ammo_Charges", "Ammo min is above ammo max.");
      if (d.Kind === "Projectile") {
        const pc = get(d, "Weapon.ProjectileClass");
        if (!pc) add("error", w, "Weapon.ProjectileClass", "A Projectile weapon needs a projectile: it can't fire without one.");
        else if (!byFile(P, "projectile", pc) && (!diskFiles || !diskFiles.has(String(pc).toLowerCase()))) add("error", w, "Weapon.ProjectileClass", `Projectile ${pc} doesn't exist.`);
      }
      if (d.Kind !== "Beam" && !(n(ws.Fire_Rate) > 0)) add("warn", w, "WeaponStats.Fire_Rate", "Fire rate is 0: it never fires.");
      if (!(shotDamage(ws) > 0)) add("warn", w, "WeaponStats.Primary_Weapon_Damage", "Deals no damage.");
      const sockKey = d.Kind === "Projectile" ? "Weapon.ProjectileSpawnSocketName" : "Weapon.TraceEmitterSocketName";
      const sn = get(d, sockKey);
      if (sn && !(d.Sockets || []).some((x) => String(x.Name).toLowerCase() === String(sn).toLowerCase())) add("warn", w, sockKey, `No socket named ${sn} on the turret: it fires from the turret's origin.`);
      if (d.Kind === "Beam" && !get(d, "Weapon.bBeamEnabled")) add("warn", w, "Weapon.bBeamEnabled", "Beam enabled is off: this beam never fires.");
      checkMesh(w, "Mesh", "Turret mesh", false);
      if (!usedBy(P, w).length) add("info", w, null, "No ship carries it.");
    }
    for (const p of P.projectiles) {
      checkMesh(p, "Mesh", "Mesh", true);
      const r = p.data.Projectile || {};
      if (n(r.ProjectileSpeed) > n(r.ProjectileMaxSpeed) && p.data.Kind !== "Projectile") add("warn", p, "Projectile.ProjectileSpeed", "Launch speed is above max speed.");
      if (!usedBy(P, p).length) add("info", p, null, "No weapon fires it.");
    }
    return out;
  }

  // ---------------------------------------------------------------- axes
  // Game space is Unreal's: X forward, Y right, Z up, left-handed, cm, rotators in degrees (Pitch about Y, Yaw
  // about Z, Roll about X). three.js is right-handed, Y up. Swapping Y and Z maps one onto the other exactly:
  // game (X, Y, Z) -> three (X, Z, Y). A rotation R in game space is S R S in three space (S the swap).
  const Axes = {
    toThree: (v) => [n(v.X), n(v.Z), n(v.Y)],
    fromThree: (a) => ({ X: a[0], Y: a[2], Z: a[1] }),
    // Unreal's FRotationMatrix: columns are the rotated X (forward), Y (right) and Z (up) axes, row-major 3x3.
    rotatorToMatrix(r) {
      const d = Math.PI / 180, P = n(r.Pitch) * d, Y = n(r.Yaw) * d, R = n(r.Roll) * d;
      const sp = Math.sin(P), cp = Math.cos(P), sy = Math.sin(Y), cy = Math.cos(Y), sr = Math.sin(R), cr = Math.cos(R);
      const X = [cp * cy, cp * sy, sp];
      const Yax = [sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, -sr * cp];
      const Z = [-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp];
      return [[X[0], Yax[0], Z[0]], [X[1], Yax[1], Z[1]], [X[2], Yax[2], Z[2]]];
    },
    // Unreal's FMatrix::Rotator.
    matrixToRotator(m) {
      const X = [m[0][0], m[1][0], m[2][0]], Yax = [m[0][1], m[1][1], m[2][1]], Z = [m[0][2], m[1][2], m[2][2]];
      const r2d = 180 / Math.PI;
      const pitch = Math.atan2(X[2], Math.hypot(X[0], X[1])) * r2d, yaw = Math.atan2(X[1], X[0]) * r2d;
      const sy = Axes.rotatorToMatrix({ Pitch: pitch, Yaw: yaw, Roll: 0 });
      const SY = [sy[0][1], sy[1][1], sy[2][1]];
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const roll = Math.atan2(dot(Z, SY), dot(Yax, SY)) * r2d;
      return { Pitch: pitch, Yaw: yaw, Roll: roll };
    },
    // Swap rows and columns 1 and 2 (S M S).
    swap(m) { const p = [0, 2, 1]; return p.map((i) => p.map((j) => m[i][j])); },
    rotatorToThree(r) { return Axes.swap(Axes.rotatorToMatrix(r)); },
    rotatorFromThree(m) { return Axes.matrixToRotator(Axes.swap(m)); },
  };
  // Tidy a number from the viewer for the files (no 109.99999999).
  const tidy = (v, dp = 3) => { const r = Math.round(v * 10 ** dp) / 10 ** dp; return Object.is(r, -0) ? 0 : r; };

  const Model = {
    FORMAT, KINDS, LIST, get, set, clone, fieldsOf, field, applies, newData, ensureKindFields,
    parseHbdata, parseJsonTracked, stringify, formatHbdata, bodyOf, numText, HEADER,
    newProject, items, allItems, byId, byFile, stemOf, safeStem, fileFor, uniqueName, newItem, duplicate, rename, remove, usedBy,
    load, save, scaleShip, fromGame, merge3, defaultModelXform, migrateShipData,
    weaponDerived, shipDerived, shotDamage, validate, BUDGETS, BUILTIN_MESHES, fmt, Axes, tidy, newId,
  };
  root.Model = Model;
  if (typeof module !== "undefined" && module.exports) module.exports = Model;
})(typeof window !== "undefined" ? window : globalThis);
