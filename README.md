# Derelict Empires Ship Designer (source, v0.1)

Desktop designer for *Derelict Empires* ships, weapons and projectiles. It edits the game's own data assets
(`DE::ShipClass`, `DE::WeaponClass`, `DE::ProjectileClass`, Source/Derelict_Empires/Ships/ShipData.h) and exports
them straight into the Hyperborea project. Electron app; the editor is plain HTML/CSS/JS with no build step, like
the Research Designer and the Cartographer. The 3D viewer is three.js (vendored into `app/vendor` by
`npm run vendor`).

## Run from source

    npm install
    npm run vendor
    npm start

## Build the Windows app

    npm run build-win
    npm run release                                 (that, zipped)
    npm run release -- --publish --notes notes.md   (and published on GitHub, where the Tool Manager installs it from:
                                                     bump the version in package.json, commit and push first)

The portable app goes to `dist/Derelict Empires Ship Designer-win32-x64/`. The installed copy lives in
`Tools/Derelict-Empires-Ship-Designer-0.1-win64/`, which `Derelict_Empires/HyBrazil/ship-designer.hybrazil.json`
points the Hyperborea editor at (it opens `.deships` files).

## Using it

- **Import from game** reads every ship, weapon and projectile under `Content/assets/data` into a new project,
  finds their source models (the `.hbmesh` settings' source, or a same-named FBX / GLB / glTF / OBJ under
  `Content/assets/Meshes` or the Derelict Empires folder), and lines each ship's model up with the mesh bounds the
  game recorded. Save it as a `.deships`: one JSON file with every ship, weapon and projectile, the hull size
  budgets, notes, source models and which game files the designer owns. The game never reads it.
- **Ships**: the list filters by hull size and tag; *+ New*, *Duplicate* (Ctrl+D), *Delete*. Tabs:
  - *Stats*: the `Ship_Stats` groups (Identity, Durability, Power, Crew, Mobility, Sensors, Logistics), the AI
    class and tags, with range checks on each field, and derived numbers below (DPS by damage type, effective HP,
    capacitor drain against regen and seconds of sustained fire, running cost). *Speed: engine thrust against mass*
    works out the ship's real top speed the way the game flies it: drag = base drag + mass × drag per mass, top
    speed = thrust / drag, capped by Max speed. It also gives acceleration, time to 95% of top speed, turn rate and
    the thrust needed to get to Max speed. Logistics has the troop capacity, in companies.
    Runtime fields (current HP, crew, fuel, capacitor) are hidden and follow their max; *Show runtime fields*
    shows them.
  - *Hardpoints*: sockets (name, location, rotation) and weapon hardpoints (socket, hardpoint type, max weapon size, default
    weapon). *Place on model* then click the hull drops a socket on its surface; select a socket to move (W) or
    rotate (E) it with the gizmo, or type values. Weapons that won't fit a hardpoint are marked ✕. The default
    weapon's turret model shows on its socket.
  - *Model*: the source model and how it maps into game space (the file's unit in metres, rotation about game axes, offset,
    mirror), *Auto-orient to mesh bounds*, *Recompute mesh bounds*, *Fit collision box to model*, and the mesh,
    engine mesh, engine socket, collision box and mesh bounds fields (drawn as outlines in the viewer).
  - *Advanced*: the pawn's flight tuning (`Pawn`) and reverse engineering.
- **Weapons**: kind (Projectile, Hitscan, Beam: only that kind's behaviour fields show), stats, the turret model
  and its Barrel socket, derived DPS, and *Used by* (the ship hardpoints that carry it).
- **Projectiles**: kind (Projectile, HomingMissile, DummyMissile), flight and homing values, mesh and scale.
- **Warnings** (badges in the lists, the status bar): every edit is checked. Data errors block export unless you
  export anyway: a hardpoint on a missing socket, a weapon whose type the hardpoint doesn't take (the game's
  `isWeaponTypeCompatible`) or that's bigger than its max size, a current value above its max, a missing weapon,
  projectile or mesh, a Projectile weapon with no projectile, duplicate names. Warnings: sockets without a hardpoint, a
  socket whose name suggests another hardpoint type, no engine socket, budget breaks. Click one to go to its field;
  some have a one-click fix. Set each hull size's **budgets** there (max hull and armor HP, total DPS, hardpoints and
  hardpoints per size, operation cost, upkeep, min and max speed).
- **Live refresh**: the open `.deships` is watched. When another tool writes it (the Hull Blockout's *Export to
  Ship Designer*), the window updates by itself: with no unsaved changes it takes the file; with some, it merges
  item by item (a ship changed only on disk comes in, one changed only here stays) and asks only about items changed
  in both. Selection, view and tabs stay, and Ctrl+Z undoes the refresh. The models shown are watched too: a
  re-exported GLB reloads in the viewer. *Reload* (Ctrl+R) checks by hand. On launch, a restored session that's
  older than the file brings the file's changes in. One window: launching it again with a project (the Hull
  Blockout's "open afterwards", the Hyperborea editor) hands the project to the running window.
- Ctrl+Z / Ctrl+Y undo and redo; Ctrl+S save; Ctrl+O open; Ctrl+E export. The session is restored on launch, and
  an open project is backed up to `<name>.deships.bak` every 30 s while it has unsaved changes.

Everything shown or typed is in **metres** (m/s, m/s²), seconds and degrees, as in the Hull Blockout; the `.deships` and
the game's files keep Unreal's cm (`unit` on a field in `schema.js`; `app/js/scale.js`, the same file in both tools).
Length × beam × height is in the header and drawn beside the ship (*Dimensions*); *Compare* puts a Star Citizen ship's
box next to it. **Scale…** makes a ship bigger or smaller, the same in every direction: its model as shown, sockets,
collision box, mesh bounds and engine mesh. The game shows a model file at the file's own size, so scale the file too (a
warning stays until you choose it again); a ship from the Hull Blockout is scaled there and exported again.

Axes are the game's (Unreal's): X forward, Y right, Z up. The viewer maps game
(X, Y, Z) to three.js (X, Z, Y), so a socket placed in the viewer lands at the same spot in game.

## Export to game

Writes, under `Content/assets`:

| File | What |
|---|---|
| `data/Ships/<Name>.hbdata` | one `DE::ShipClass` per ship |
| `data/Ships/Weapons/<Name>.hbdata` | one `DE::WeaponClass` per weapon |
| `data/Ships/Projectiles/<Name>.hbdata` | one `DE::ProjectileClass` per projectile |
| `Meshes/Ship_Meshes/<Name>/<model>` | the source model, for the Hyperborea editor to import as `<model>.mesh` |

Files keep the game's key order and number format (`24000.0`, `-0.0`), so an unchanged asset exports byte for byte
and an edit shows as a one-line diff. A file whose content wouldn't change is left alone. Export never overwrites a
file the designer didn't import or write, nor a file of another type, and asks before overwriting one changed on
disk since it last wrote it. An item keeps its file once it's in the game (renaming it doesn't move it); a new
item's file follows its name, and hardpoints and weapons pointing at it follow too. New files get their `.hbid` when
the Hyperborea editor next scans the project; existing `.hbid` files are never touched. `.mesh` files are built only
by the editor: after an export that copied a model, import it in the editor. Restart Play to see changes.

## Layout

| File | What it does |
|---|---|
| `main.js` | Electron main process: window, file dialogs, the `.deships` passed by the editor, unsaved-changes prompt |
| `hyperborea.js` | Project side: find the project, scan ship data, meshes and source models, export, copy models |
| `preload.js` | Safe bridge (`window.native`) between the page and the main process |
| `app/js/schema.js` | Every field of the three asset types: type, group, default, range, enum, kind |
| `app/js/scale.js` | cm to metres, the dimension lines, the Star Citizen sizes. The same file in both tools: change both |
| `app/js/model.js` | Project model, `.hbdata` read / write, derived stats, validation, axis conversion (no DOM) |
| `app/js/viewer.js` | three.js viewer: models, sockets and gizmo, outlines, turrets, auto-orient |
| `app/js/app.js` | Controller: views, schema-driven editors, sockets and hardpoints, warnings, undo, files |
| `scripts/vendor-three.js` | Copies the three.js modules the viewer uses into `app/vendor` |
| `test/model.js` | Round trips of the game's files, each validation rule, derived stats, axes (`npm test`) |
| `test/export.js` | Export against a temporary copy of the project: unchanged, edited, hand-edited, new (`npm test`) |
| `test/ui.js` | Drives the real app with Playwright (`npm i --no-save playwright`, then `node test/ui.js`) |
| `test/make_icon.js` | Draws `icon.png` / `icon.ico` |

Adding a field the C++ gained: one line in `app/js/schema.js` adds it to the editor, the export and the checks.
