// Ship Designer controller: views, lists, schema-driven editors, sockets and hardpoints, the viewer, warnings,
// undo / redo, files, import and export.
(function () {
  const U = window.Scale; // lengths: the data is cm; everything shown or typed is metres
  const M = window.Model, S = window.Schema, native = window.native;
  const $ = (s, r = document) => r.querySelector(s);
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "class") e.className = v;
      else if (k === "html") e.innerHTML = v;
      else if (k === "value") e.value = v;
      else if (v === true && (k === "selected" || k === "checked" || k === "disabled")) { e.setAttribute(k, ""); e[k] = true; }
      else if (k in e && typeof v !== "string") e[k] = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(9)) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : String(c));
    return e;
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const short = (v) => String(v || "").replace(/_(Ship|Weapon|Hardpoint)$/, "");
  const fmt = M.fmt;
  const fmtT = (s) => (!Number.isFinite(s) ? "∞" : s >= 120 ? `${fmt(s / 60)} min` : `${fmt(s)} s`);

  // ---------------------------------------------------------------- state
  let P = null, docPath = null, dirty = false, snap = "", undoStack = [], redoStack = [];
  let diskText = null; // the project file's text as this window last read or wrote it (the base for merging)
  let view = "ship", scanData = null, problems = [], showOutlines = true, showDims = true, compare = "", placing = false, gizmoMode = "translate", wire = false;
  const sel = { ship: null, weapon: null, projectile: null }, tab = { ship: "stats", weapon: "stats", projectile: "stats" };
  let selSocket = null, filters = { text: "", hull: "", tag: "" }, modelInfo = null, viewer = null, pendingFlash = null;

  const cur = () => (M.KINDS.includes(view) ? M.byId(P, sel[view]) : null);

  // ---------------------------------------------------------------- history and files
  function setProject(p, path, text) {
    P = p; docPath = path || null; snap = M.save(P); undoStack = []; redoStack = []; dirty = false;
    diskText = docPath ? (text != null ? text : snap) : null;
    for (const k of M.KINDS) sel[k] = (M.items(P, k)[0] || {}).id || null;
    selSocket = null; native.setDirty(false); saveSession(); render();
  }
  // Commit the current project as one undo step (no-op if nothing changed).
  function commit() {
    const now = M.save(P);
    if (now === snap) return;
    undoStack.push(snap); if (undoStack.length > 300) undoStack.shift();
    redoStack = []; snap = now; markDirty();
  }
  function markDirty() { dirty = true; native.setDirty(true); saveSessionSoon(); }
  function undo() { if (!undoStack.length) return; redoStack.push(snap); snap = undoStack.pop(); P = M.load(snap); markDirty(); render(); }
  function redo() { if (!redoStack.length) return; undoStack.push(snap); snap = redoStack.pop(); P = M.load(snap); markDirty(); render(); }
  // Edit: run fn on the project, commit, re-render.
  function edit(fn) { fn(); commit(); render(); }

  let sessT = 0;
  function saveSessionSoon() { clearTimeout(sessT); sessT = setTimeout(saveSession, 600); }
  function saveSession() { try { localStorage.setItem("sd.session", JSON.stringify({ path: docPath, text: M.save(P), dirty, base: diskText })); } catch (e) { /* full */ } }
  setInterval(() => { if (dirty && docPath) native.writeBackup(docPath, M.save(P)); }, 30000);

  async function saveDoc(as) {
    const data = M.save(P);
    const r = await native.saveFile({ path: as ? null : docPath, defaultName: docPath || "Ships.deships", data, filters: [{ name: "Ship Designer project", extensions: ["deships"] }] });
    if (!r) return false;
    if (r.error) { toast("Save failed: " + r.error, true); return false; }
    docPath = r; dirty = false; diskText = data; sendWatch(); native.setDirty(false); saveSession(); renderTitle(); toast("Saved " + r.split(/[\\/]/).pop());
    return true;
  }
  async function confirmDiscard() {
    if (!dirty) return true;
    const r = await ask("Unsaved changes", "<p>This project has unsaved changes.</p>", ["Save", "Discard", "Cancel"]);
    if (r === "Save") return saveDoc(false);
    return r === "Discard";
  }
  async function openDoc() {
    if (!(await confirmDiscard())) return;
    const r = await native.openFile({ filters: [{ name: "Ship Designer project", extensions: ["deships"] }] });
    if (!r) return;
    if (r.error) return toast(r.error, true);
    try { setProject(M.load(r.text), r.path, r.text); await rescan(); toast("Opened " + r.name); } catch (e) { toast(e.message, true); }
  }

  // ---------------------------------------------------------------- the project changed on disk
  // Another tool wrote the open project (the Hull Blockout's "Export to Ship Designer"), or Reload was pressed.
  // With no unsaved changes the window takes the file as it is; with some, it merges item by item (a ship changed
  // only on disk comes in, one changed only here stays) and asks about items changed in both. Either way it's one
  // undo step, and the selection, view and tabs stay.
  let refreshing = false;
  const listNames = (a) => (a.length > 3 ? a.slice(0, 3).join(", ") + ` and ${a.length - 3} more` : a.join(", "));
  let pendingText = null;
  async function refreshFromDisk(text, how) {
    if (!docPath) return;
    if (refreshing) { pendingText = text; return; } // a refresh is waiting on a question: take this one after it
    if (text === diskText) { if (how === "manual") toast("Up to date with the file."); return; }
    let theirs;
    try { theirs = M.load(text); } catch (e) { if (how === "manual") toast("The file on disk can't be read: " + e.message, true); return; }
    refreshing = true;
    try {
      const name = docPath.split(/[\\/]/).pop();
      let r;
      if (!dirty) r = M.merge3(P, P, theirs, "theirs");
      else {
        const base = diskText ? M.load(diskText) : theirs;
        r = M.merge3(base, P, theirs, "mine");
        if (r.conflicts.length) {
          const pick = await ask("Changed here and on disk", `<p><b>${esc(name)}</b> changed on disk while you had unsaved changes. Changes to other items are merged; these changed in both places:</p><ul>${r.conflicts.map((c) => `<li><b>${esc(c.name)}</b> (${c.kind})</li>`).join("")}</ul>`, ["Take the file's", "Keep mine"]);
          if (pick === "Take the file's") r = M.merge3(base, P, theirs, "theirs");
        }
      }
      if (M.save(r.P) === snap) { diskText = text; saveSession(); return; }
      undoStack.push(snap); if (undoStack.length > 300) undoStack.shift(); redoStack = [];
      P = r.P; snap = M.save(P); diskText = text;
      dirty = snap !== M.save(theirs); native.setDirty(dirty);
      for (const k of M.KINDS) if (!M.byId(P, sel[k])) sel[k] = (M.items(P, k)[0] || {}).id || null;
      const it = cur();
      if (selSocket && !((it && it.data.Sockets) || []).some((x) => x.Name === selSocket)) selSocket = null;
      saveSession();
      if (viewer) for (const x of M.allItems(P)) if (x.editor.model && x.editor.model.path && r.taken.concat(r.added).includes(x.name)) viewer.reloadModel(x.editor.model.path);
      render();
      const parts = [r.taken.length && `updated ${listNames(r.taken)}`, r.added.length && `added ${listNames(r.added)}`, r.removed.length && `removed ${listNames(r.removed)}`].filter(Boolean);
      toast(`${name} changed on disk: ${parts.join("; ") || "reloaded"}.${dirty ? " Your unsaved changes are kept." : ""} Ctrl+Z undoes it.`);
    } finally {
      refreshing = false;
      if (pendingText !== null) { const t = pendingText; pendingText = null; refreshFromDisk(t, "watch"); }
    }
  }
  async function reloadDoc(how = "manual") {
    if (!docPath) { if (how === "manual") toast("This project isn't saved to a file yet."); return; }
    const r = await native.readDoc(docPath);
    if (!r) { if (how === "manual") toast("The file isn't there any more: " + docPath, true); return; }
    if (r.error) return toast(r.error, true);
    await refreshFromDisk(r.text, how);
  }
  // Watch the project file and every model it shows, so changes other tools make come in by themselves.
  let watchKey = "";
  function sendWatch() {
    if (!P) return;
    const models = [...new Set(M.allItems(P).map((x) => x.editor.model && x.editor.model.path).filter(Boolean))].sort();
    const key = JSON.stringify([docPath, models]);
    if (key === watchKey) return;
    watchKey = key; native.watch({ doc: docPath, models });
  }
  native.onDocChanged((d) => { if (docPath && d.path === docPath) refreshFromDisk(d.text, "watch"); });
  native.onModelChanged((d) => {
    if (viewer && viewer.reloadModel(d.path)) toast("Reloaded the model " + d.path.split(/[\\/]/).pop() + ".");
    else if (viewer) viewer.reloadModel(d.path); // not shown now: next time it is, it's read fresh
  });
  // A second launch handed us a project (the Hull Blockout's "open in the Ship Designer").
  native.onOpenArg(async (d) => {
    const same = (a, b) => String(a || "").replace(/\\/g, "/").toLowerCase() === String(b || "").replace(/\\/g, "/").toLowerCase();
    if (docPath && same(docPath, d.path)) return reloadDoc("manual");
    if (!(await confirmDiscard())) return;
    const r = await native.readDoc(d.path);
    if (!r || r.error) return toast(r ? r.error : "Can't read " + d.path, true);
    try { setProject(M.load(r.text), r.path, r.text); await rescan(); toast("Opened " + d.path.split(/[\\/]/).pop()); } catch (e) { toast(e.message, true); }
  });
  async function newDoc() {
    if (!(await confirmDiscard())) return;
    const p = M.newProject(); p.gameProject = (P && P.gameProject) || ""; setProject(p, null);
  }

  // ---------------------------------------------------------------- game project
  async function gameDir(askIfMissing) {
    if (P.gameProject) return P.gameProject;
    let d = await native.hbGuess();
    if (!d && askIfMissing) { const r = await native.hbPick(); if (!r) return null; if (r.error) { toast(r.error, true); return null; } d = r; }
    if (d) P.gameProject = d;
    return d;
  }
  async function rescan() {
    const d = await gameDir(false);
    if (!d) { scanData = null; render(); return; }
    const r = await native.hbScan(d, { models: false });
    scanData = r && !r.error ? r : null;
    render();
  }
  async function importGame() {
    if (!(await confirmDiscard())) return;
    let d = P && P.gameProject ? P.gameProject : await native.hbGuess();
    const pick = await ask("Import from game", `<p>Read every <code>DE::ShipClass</code>, <code>DE::WeaponClass</code> and <code>DE::ProjectileClass</code> in the Hyperborea project into a new Ship Designer project.</p><p class="muted">${d ? "Project: " + esc(d) : "No project found next to the tool."}</p>`, d ? ["Import", "Choose another project…", "Cancel"] : ["Choose project…", "Cancel"]);
    if (pick === "Cancel" || !pick) return;
    if (pick !== "Import") { const r = await native.hbPick(); if (!r) return; if (r.error) return toast(r.error, true); d = r; }
    toast("Reading the project…");
    const s = await native.hbScan(d);
    if (!s || s.error) return toast(s ? s.error : "Scan failed", true);
    const p = M.fromGame({ project: s.dir, files: s.files, models: s.models });
    setProject(p, null); scanData = s; render();
    const found = M.allItems(p).filter((x) => x.editor.model).length;
    toast(`Imported ${p.ships.length} ships, ${p.weapons.length} weapons, ${p.projectiles.length} projectiles${found ? `; found ${found} source models` : ""}. Save it as a .deships.`);
  }

  // ---------------------------------------------------------------- export
  async function exportGame() {
    const d = await gameDir(true);
    if (!d) return;
    // Items with a source model but no mesh name get <model stem>.mesh: what the editor's import will build.
    let named = false;
    for (const it of M.allItems(P)) if (it.editor.model && it.editor.model.path && !it.data.Mesh) { it.data.Mesh = it.editor.model.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, "") + ".mesh"; named = true; }
    if (named) { commit(); render(); }
    const errs = problems.filter((p) => p.level === "error");
    if (errs.length) {
      const r = await ask("Data errors", `<p>${errs.length} data error${errs.length > 1 ? "s" : ""} would put broken data in the game:</p><ul>${errs.slice(0, 30).map((p) => `<li><b>${esc(p.item.name)}</b>: ${esc(p.msg)}</li>`).join("")}</ul>`, ["Fix first", "Export anyway"]);
      if (r !== "Export anyway") { if (r === "Fix first") setView("warnings"); return; }
    }
    const items = M.allItems(P).map((it) => ({ kind: it.kind, file: it.file, name: it.name, text: M.formatHbdata(it.kind, it.data, it.floats), model: it.editor.model, mesh: it.data.Mesh || "" }));
    const o = { project: d, items, owned: P.owned, overwrite: [] };
    const dry = await native.hbExport(Object.assign({ dryRun: true }, o));
    if (!dry || dry.error) return toast(dry ? dry.error : "Export failed", true);
    if (dry.conflicts.length) {
      const r = await ask("Changed since the last export", `<p>These files were changed outside the Ship Designer since it last wrote them:</p><ul>${dry.conflicts.map((f) => `<li><code>${esc(f)}</code></li>`).join("")}</ul><p>Overwrite them with the designer's version?</p>`, ["Overwrite", "Skip them", "Cancel"]);
      if (r === "Cancel" || !r) return;
      if (r === "Overwrite") o.overwrite = dry.conflicts;
    }
    const res = await native.hbExport(o);
    if (!res || res.error) return toast(res ? res.error : "Export failed", true);
    Object.assign(P.owned, res.owned);
    const done = new Set([...res.written, ...res.unchanged].map((f) => f.toLowerCase()));
    for (const it of M.allItems(P)) if (done.has(it.file.toLowerCase())) it.exported = true;
    commit(); await rescan();
    const li = (a, f) => (a.length ? `<ul>${a.map(f).join("")}</ul>` : "");
    await ask("Exported to game", `
      <p><b>${res.written.length}</b> written, <b>${res.unchanged.length}</b> unchanged${res.skipped.length ? `, <b>${res.skipped.length}</b> skipped` : ""}${res.conflicts.length ? `, <b>${res.conflicts.length}</b> left as changed on disk` : ""}.</p>
      ${li(res.written, (f) => `<li><code>${esc(f)}</code></li>`)}
      ${res.skipped.length ? "<p>Skipped (never overwritten):</p>" + li(res.skipped, (s) => `<li><code>${esc(s.file)}</code>: ${esc(s.why)}</li>`) : ""}
      ${res.copied.length ? "<p>Source models copied:</p>" + li(res.copied, (f) => `<li><code>${esc(f)}</code></li>`) : ""}
      ${res.needImport.length ? `<p><b>Import in the Hyperborea editor</b> to build the meshes (only it makes <code>.mesh</code> files):</p>` + li(res.needImport, (x) => `<li>${esc(x.name)}: <code>${esc(x.folder)}</code> → <code>${esc(x.mesh)}</code></li>`) : ""}
      ${res.missingModels.length ? "<p>Source models not found (not copied):</p>" + li(res.missingModels, (x) => `<li>${esc(x.name)}: <code>${esc(x.path)}</code></li>`) : ""}
      <p class="muted">New files get their .hbid when the editor next scans the project. Restart Play to see the changes.</p>`, ["OK"]);
  }

  // ---------------------------------------------------------------- modal and toast
  function ask(title, html, buttons) {
    return new Promise((ok) => {
      const m = $("#modal"); m.innerHTML = `<h3>${esc(title)}</h3><div id="askBody">${typeof html === "string" ? html : ""}</div>`;
      if (typeof html !== "string") $("#askBody").append(html); // (or a node, with its own inputs)
      const b = h("div", { class: "btns" });
      buttons.forEach((t, i) => b.append(h("button", { class: i === 0 ? "primary" : "", onclick: () => close(t) }, t)));
      m.append(b);
      const close = (v) => { $("#modalBack").classList.add("hidden"); document.removeEventListener("keydown", key, true); ok(v); };
      const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(null); } };
      document.addEventListener("keydown", key, true);
      $("#modalBack").classList.remove("hidden");
      b.firstChild && b.firstChild.focus();
    });
  }
  let toastT = 0;
  function toast(msg, bad) { const t = $("#toast"); t.textContent = msg; t.className = bad ? "bad" : ""; clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hidden"), bad ? 6000 : 3500); }

  // ---------------------------------------------------------------- render
  function render() {
    if (!P) return;
    problems = M.validate(P, scanData ? { meshes: scanData.meshes, files: scanData.all, ai: scanData.ai } : null);
    renderTitle(); renderSide(); renderList(); renderEditor(); renderStatus(); renderViewer(); sendWatch();
  }
  function renderTitle() {
    const name = docPath ? docPath.split(/[\\/]/).pop() : "Untitled.deships";
    $("#docname").textContent = (dirty ? "● " : "") + name;
    native.setTitle(`${name}${dirty ? " *" : ""} - Derelict Empires Ship Designer`);
  }
  const probsOf = (it) => problems.filter((p) => p.item === it);
  const counts = (ps) => ({ e: ps.filter((p) => p.level === "error").length, w: ps.filter((p) => p.level === "warn").length });
  const badge = (ps) => { const c = counts(ps); return c.e ? h("span", { class: "badge e", title: `${c.e} error(s)` }, c.e) : c.w ? h("span", { class: "badge w", title: `${c.w} warning(s)` }, c.w) : null; };

  function renderSide() {
    const s = $("#side"); s.innerHTML = "";
    const c = counts(problems);
    const nav = [["ship", "Ships", P.ships.length], ["weapon", "Weapons", P.weapons.length], ["projectile", "Projectiles", P.projectiles.length]];
    for (const [k, label, n] of nav) s.append(h("button", { class: view === k ? "on" : "", onclick: () => setView(k) }, label, h("span", { class: "ct" }, n)));
    s.append(h("button", { disabled: true, title: "Side-by-side compare and charts come in v0.2" }, "Compare", h("span", { class: "soon" }, "v0.2")));
    s.append(h("button", { class: view === "warnings" ? "on" : "", onclick: () => setView("warnings") }, "Warnings", c.e ? h("span", { class: "badge e" }, c.e) : c.w ? h("span", { class: "badge w" }, c.w) : h("span", { class: "ct" }, "0")));
  }
  function setView(v) { view = v; selSocket = null; placing = false; render(); }

  function subtitle(it) {
    const d = it.data;
    if (it.kind === "ship") return [short(M.get(d, "Ship_Stats.HullSize")), `${(d.WeaponHardpoints || []).length} hardpoints`, `${U.text(2 * Math.abs((d.MeshBoundsExtent || {}).X || 0))} m`, ...(d.Tags || [])].join(" · ");
    if (it.kind === "weapon") { const w = M.weaponDerived(P, it); return [d.Kind, M.get(d, "WeaponStats.Weapon_Type"), short(M.get(d, "WeaponStats.Weapon_Size")), `${fmt(w.dps)} DPS`].join(" · "); }
    return [d.Kind, `${fmt((M.get(d, "Projectile.ProjectileSpeed") || 0) / U.CM)} m/s`].join(" · ");
  }
  function renderList() {
    const L = $("#list");
    L.classList.toggle("hidden", view === "warnings");
    if (view === "warnings") return;
    L.innerHTML = "";
    const head = h("div", { class: "lhead" }, h("input", { placeholder: "Filter…", value: filters.text, oninput: (e) => { filters.text = e.target.value; renderItems(); } }));
    if (view === "ship") {
      const tags = [...new Set(P.ships.flatMap((s) => s.data.Tags || []))].sort();
      head.append(h("div", { class: "row" },
        h("select", { onchange: (e) => { filters.hull = e.target.value; renderItems(); } }, h("option", { value: "" }, "All hull sizes"), S.ENUMS.HullSize.map((z) => h("option", { value: z, selected: filters.hull === z }, short(z)))),
        h("select", { onchange: (e) => { filters.tag = e.target.value; renderItems(); } }, h("option", { value: "" }, "All tags"), tags.map((t) => h("option", { value: t, selected: filters.tag === t }, t)))));
    }
    L.append(head, h("div", { class: "items" }),
      h("div", { class: "lfoot" },
        h("button", { onclick: () => addItem(view) }, "+ New"),
        h("button", { onclick: () => dupItem(), disabled: !cur(), title: "Duplicate (Ctrl+D)" }, "Duplicate"),
        h("span", { class: "sep" }),
        h("button", { class: "danger", onclick: () => delItem(), disabled: !cur() }, "Delete")));
    renderItems();
  }
  function renderItems() {
    const box = $("#list .items"); if (!box) return;
    box.innerHTML = "";
    const q = filters.text.toLowerCase();
    for (const it of M.items(P, view)) {
      if (q && !(it.name + " " + subtitle(it)).toLowerCase().includes(q)) continue;
      if (view === "ship" && filters.hull && M.get(it.data, "Ship_Stats.HullSize") !== filters.hull) continue;
      if (view === "ship" && filters.tag && !(it.data.Tags || []).includes(filters.tag)) continue;
      box.append(h("div", { class: "item" + (it.id === sel[view] ? " on" : ""), onclick: () => { sel[view] = it.id; selSocket = null; placing = false; render(); } },
        h("div", { class: "nm" }, h("span", null, it.name), badge(probsOf(it))),
        h("div", { class: "sub" }, subtitle(it))));
    }
    if (!box.children.length) box.append(h("div", { class: "hint", style: "padding:10px" }, M.items(P, view).length ? "Nothing matches the filter." : "None yet: + New, or Import from game."));
  }

  // ---------------------------------------------------------------- items
  const disk = () => (scanData ? scanData.all : []);
  function addItem(kind) {
    let it;
    edit(() => {
      const over = kind === "weapon" ? { Kind: "Projectile" } : undefined;
      it = M.newItem(P, kind, null, disk(), over);
      if (kind === "ship") { it.data.Sockets = [{ Name: "EngineSocket", Location: { X: -100, Y: 0, Z: 0 }, Rotation: { Pitch: 0, Yaw: 0, Roll: 0 } }]; it.data.Tags = []; }
      sel[kind] = it.id;
    });
    setTimeout(() => { const t = $(".ehead .title input"); if (t) { t.focus(); t.select(); } }, 0);
  }
  function dupItem() { const it = cur(); if (!it) return; edit(() => { const c = M.duplicate(P, it, disk()); sel[view] = c.id; }); }
  async function delItem() {
    const it = cur(); if (!it) return;
    const refs = M.usedBy(P, it);
    const r = await ask(`Delete ${it.name}?`, `<p>Removes it from the project.${it.exported ? ` Its file <code>${esc(it.file)}</code> stays in the game until you delete it there.` : ""}</p>${refs.length ? `<p>Still used by: ${refs.map((x) => esc(x.item.name)).join(", ")}</p>` : ""}`, ["Delete", "Cancel"]);
    if (r !== "Delete") return;
    edit(() => { const list = M.items(P, it.kind), i = list.indexOf(it); M.remove(P, it); sel[it.kind] = (list[Math.min(i, list.length - 1)] || {}).id || null; });
  }

  // ---------------------------------------------------------------- editor
  function renderEditor() {
    const E = $("#editor"), keep = E.scrollTop;
    E.innerHTML = ""; E.classList.toggle("wide", view === "warnings");
    if (view === "warnings") { renderWarnings(E); return; }
    const it = cur();
    if (!it) { E.append(welcome()); return; }
    const tabs = view === "ship" ? [["stats", "Stats"], ["hardpoints", "Hardpoints"], ["model", "Model"], ["advanced", "Advanced"]]
      : view === "weapon" ? [["stats", "Stats"], ["model", "Model"], ["advanced", "Advanced"]] : [["stats", "Projectile"], ["model", "Model"]];
    if (!tabs.some(([k]) => k === tab[view])) tab[view] = "stats";
    const ps = probsOf(it);
    const tabProbs = (k) => ps.filter((p) => tabOf(it, p.field) === k);
    E.append(h("div", { class: "ehead" },
      h("div", { class: "title" }, h("input", { value: it.name, title: "Name (the file name in game)", onchange: (e) => edit(() => { const n = M.rename(P, it, e.target.value, disk()); if (n !== e.target.value) toast(`Named ${n}`); }) }), badge(ps)),
      view === "ship" ? h("div", { class: "sizebar", title: "Length × beam × height, in metres" }, "Length × beam × height", h("b", { id: "shipSize" }, U.sizeText(shipSize(it))), h("button", { class: "mini", onclick: () => scaleShipDialog(it) }, "Scale…")) : null,
      h("div", { class: "file" }, it.file, it.exported ? " · in game" : " · new"),
      h("div", { class: "tabs" }, tabs.map(([k, label]) => h("button", { class: tab[view] === k ? "on" : "", onclick: () => { tab[view] = k; placing = false; render(); } }, label, badge(tabProbs(k)))))));
    const body = h("div", { class: "ebody" });
    E.append(body);
    const t = tab[view];
    if (view === "ship") {
      if (t === "stats") { body.append(runtimeToggle()); for (const g of S.TYPES.ship.groups) body.append(group(it, g)); body.append(shipDerivedBox(it), notes(it)); }
      if (t === "hardpoints") body.append(socketsEditor(it), hardpointsEditor(it));
      if (t === "model") body.append(modelEditor(it), group(it, "Model", "Meshes, engine and collision"));
      if (t === "advanced") body.append(h("p", { class: "hint" }, "The pawn's flight tuning (ShipPawnSettings): autopilot gains, collision response and axes. Ships face +X with +Z up."), group(it, "Advanced", "Pawn"));
    } else if (view === "weapon") {
      if (t === "stats") { body.append(runtimeToggle()); for (const g of ["Weapon", "Damage", "Ammo & power", "Behaviour"]) body.append(group(it, g)); body.append(weaponDerivedBox(it), usedByBox(it), notes(it)); }
      if (t === "model") body.append(modelEditor(it), group(it, "Model", "Turret mesh"), socketsEditor(it));
      if (t === "advanced") body.append(group(it, "Debug"), group(it, "Reverse engineering"));
    } else {
      if (t === "stats") { for (const g of ["Projectile", "Flight", "Homing"]) body.append(group(it, g)); body.append(usedByBox(it), notes(it)); }
      if (t === "model") body.append(modelEditor(it), group(it, "Model", "Mesh"));
    }
    E.scrollTop = keep;
    if (pendingFlash) { const f = pendingFlash; pendingFlash = null; setTimeout(() => flash(f), 0); }
  }
  function welcome() {
    return h("div", { class: "welcome" },
      h("h2", null, `No ${view === "ship" ? "ships" : view === "weapon" ? "weapons" : "projectiles"} yet`),
      h("p", null, "Import the game's ships, weapons and projectiles to start from them, or make a new one."),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: importGame }, "Import from game"), h("button", { onclick: () => addItem(view) }, "+ New"), h("button", { onclick: openDoc }, "Open .deships")));
  }
  // Which tab a field lives on (for badges and jumping to it).
  function tabOf(it, path) {
    if (!path) return "stats";
    if (/^(WeaponHardpoints|Sockets)/.test(path)) return it.kind === "weapon" ? "model" : "hardpoints";
    if (path === "Pawn.EngineSocketName") return "model";
    const f = M.field(it.kind, path);
    if (!f) return "stats";
    if (f.group === "Model") return "model";
    if (["Advanced", "Debug", "Reverse engineering"].includes(f.group)) return "advanced";
    return "stats";
  }
  function runtimeToggle() {
    return h("label", { class: "row hint", title: "Runtime fields (current HP, crew, fuel, ammo) are what a fresh ship starts with. Hidden, they follow their max." },
      h("input", { type: "checkbox", checked: P.settings.showRuntime, onchange: (e) => edit(() => (P.settings.showRuntime = e.target.checked)) }), "Show runtime fields (current HP, crew, ammo…)");
  }
  function notes(it) {
    return h("div", { class: "group" }, h("h4", null, "Notes (designer only)"),
      h("textarea", { value: it.editor.notes || "", placeholder: "Design intent, balance notes… (never exported)", onchange: (e) => edit(() => (it.editor.notes = e.target.value)) }));
  }

  // One schema group as rows of inputs.
  function group(it, g, title) {
    const flagged = (f) => problems.some((p) => p.item === it && p.field === f.path);
    const fields = M.fieldsOf(it.kind).filter((f) => f.group === g && f.type !== "sockets" && f.type !== "hardpoints" && M.applies(f, it.data) && (!f.runtime || P.settings.showRuntime || flagged(f)));
    const box = h("div", { class: "group" }, h("h4", null, title || g));
    for (const f of fields) box.append(fieldRow(it, f));
    if (!fields.length) return h("span");
    return box;
  }
  function fieldRow(it, f) {
    const v = M.get(it.data, f.path);
    const ps = problems.filter((p) => p.item === it && p.field === f.path);
    const lvl = ps.some((p) => p.level === "error") ? "err" : ps.some((p) => p.level === "warn") ? "warn" : "";
    const row = h("div", { class: `f${f.runtime ? " rt" : ""}${lvl ? " " + lvl : ""}`, "data-path": f.path });
    row.append(h("label", { title: `${f.path}${f.help ? "\n" + f.help : ""}${f.optional && v === undefined ? "\n(not in the file yet: the game uses this default)" : ""}` }, f.label, f.optional && v === undefined ? h("span", { class: "muted" }, " ·") : null));
    row.append(input(it, f, v));
    for (const p of ps) row.append(h("div", { class: "msg" }, p.msg, p.fix ? [" ", h("button", { class: "link", onclick: () => applyFix(p) }, p.fix.label)] : null));
    return row;
  }
  function setField(it, f, val) {
    edit(() => {
      M.set(it.data, f.path, val, it.kind);
      // Hidden runtime values follow their max.
      if (!P.settings.showRuntime) for (const r of M.fieldsOf(it.kind)) if (r.syncTo === f.path && M.get(it.data, r.path) !== undefined) M.set(it.data, r.path, val, it.kind);
      if (f.path === "Kind") M.ensureKindFields(it.kind, it.data);
    });
  }
  function rangeMsg(f, x) {
    if (typeof f.min === "number" && x < f.min) return `Below the minimum of ${f.min}`;
    if (typeof f.max === "number" && x > f.max) return `Above the maximum of ${f.max}`;
    return "";
  }
  // Shows float32 noise (0.05000000074505806) as 0.05; the stored value only changes when the number is edited.
  const shown = (x) => (typeof x !== "number" || Number.isInteger(x) ? x : +x.toPrecision(7));
  // f.unit (a length, speed or acceleration kept in cm): shown and typed in metres.
  function numInput(value, f, onset) {
    if (f.unit) {
      const k = U.CM, m = (x) => (typeof x === "number" ? x / k : x);
      return numInput(m(value), Object.assign({}, f, { unit: null, def: m(f.def), min: m(f.min), max: m(f.max) }), (n) => onset(+(n * k).toPrecision(12)));
    }
    const x = typeof value === "number" ? value : f.def;
    const bad = rangeMsg(f, x);
    return h("input", { type: "number", step: "any", value: x === undefined ? "" : String(shown(x)), class: bad ? "bad" : "", title: bad || (shown(x) !== x ? String(x) : ""),
      onchange: (e) => {
        let n = parseFloat(e.target.value);
        if (!Number.isFinite(n)) { e.target.value = String(shown(x)); return; }
        if (n === shown(x)) return;
        if (f.type === "int") n = Math.round(n);
        onset(n);
      } });
  }
  function input(it, f, v) {
    switch (f.type) {
      case "float": case "int": return numInput(v, f, (n) => setField(it, f, n));
      case "bool": return h("span", null, h("input", { type: "checkbox", checked: v === undefined ? !!f.def : !!v, onchange: (e) => setField(it, f, e.target.checked) }));
      case "string": return h("input", { type: "text", value: v ?? f.def ?? "", onchange: (e) => setField(it, f, e.target.value.trim()) });
      case "enum": {
        const vals = S.ENUMS[f.enum];
        const cv = v === undefined ? f.def : v;
        return h("select", { class: vals.includes(cv) ? "" : "bad", onchange: (e) => setField(it, f, e.target.value) },
          !vals.includes(cv) ? h("option", { value: cv, selected: true }, `${cv} (not valid)`) : null,
          vals.map((x) => h("option", { value: x, selected: x === cv }, x.replace(/_/g, " "))));
      }
      case "vec3": {
        const o = v || f.def;
        return h("div", { class: "vec" }, ["X", "Y", "Z"].map((c) => numInput(o[c], { type: "float", unit: f.unit }, (n) => setField(it, f, Object.assign({}, o, { [c]: n })))));
      }
      case "tags": return tagsInput(it, f, v || []);
      case "asset": return assetInput(it, f, v || "", (x) => setField(it, f, x));
      default: return h("span", { class: "muted" }, JSON.stringify(v));
    }
  }
  function tagsInput(it, f, tags) {
    const known = [...new Set(["Combat_Vessel", ...P.ships.flatMap((s) => s.data.Tags || [])])].filter((t) => !tags.includes(t));
    const listId = "tags-" + it.id;
    return h("div", { class: "chips" },
      tags.map((t, i) => h("span", { class: "chip" }, t, h("button", { title: "Remove", onclick: () => setField(it, f, tags.filter((_, j) => j !== i)) }, "×"))),
      h("input", { placeholder: "+ tag", list: listId, onchange: (e) => { const t = e.target.value.trim(); if (t && !tags.includes(t)) setField(it, f, [...tags, t]); } }),
      h("datalist", { id: listId }, known.map((t) => h("option", { value: t }))));
  }
  // An asset reference: weapons and projectiles from the project (plus any other file it names), AI classes and
  // meshes from the scan.
  function assetInput(it, f, v, onset) {
    if (f.ref === "weapon" || f.ref === "projectile") {
      const list = M.items(P, f.ref);
      const known = list.some((x) => x.file.toLowerCase() === v.toLowerCase());
      return h("select", { onchange: (e) => onset(e.target.value) },
        h("option", { value: "", selected: !v }, "(none)"),
        v && !known ? h("option", { value: v, selected: true }, v.split("/").pop() + " (not in project)") : null,
        list.map((x) => h("option", { value: x.file, selected: x.file.toLowerCase() === v.toLowerCase() }, x.name)));
    }
    if (f.ref === "ai") {
      const opts = [...new Set([...(scanData ? scanData.ai : []), v].filter(Boolean))];
      return h("select", { onchange: (e) => onset(e.target.value) }, h("option", { value: "" }, "(default AI)"), opts.map((x) => h("option", { value: x, selected: x === v }, x.split("/").pop().replace(/\.hbdata$/, ""))));
    }
    const listId = "meshes-" + f.path;
    return h("span", { class: "asset" }, h("input", { type: "text", value: v, list: listId, placeholder: "Name.mesh", onchange: (e) => onset(e.target.value.trim()) }),
      h("datalist", { id: listId }, (scanData ? scanData.meshes : []).map((m) => h("option", { value: m }))));
  }
  // ---------------------------------------------------------------- size
  // The model as shown when it's loaded (Unreal padded the bounds it recorded a few %), else the recorded mesh bounds.
  const shipSize = (it) => { const b = it.editor.model && modelInfo && modelInfo.bounds, e = (b && b.extent) || it.data.MeshBoundsExtent || {}; return ["X", "Y", "Z"].map((c) => 2 * Math.abs(e[c] || 0)); };
  // Uniform scale: any one of length, beam, height or the factor sets the rest. A ship from the Hull Blockout is scaled
  // there: its hull, model file and sockets come from it, and the next export would undo a scale made here.
  async function scaleShipDialog(it) {
    if (it.editor.blockout) return ask(`Scale ${it.name} in the Hull Blockout`, `<p>This ship comes from the Hull Blockout (hull <b>${esc(it.editor.blockout.hull || "")}</b>): its model and sockets are written from there. Use <b>Scale…</b> there and export again; the collision box, engine mesh and any sockets you added here are scaled with it.</p>`, ["OK"]);
    const D = shipSize(it), names = ["Length", "Beam", "Height"];
    if (!(D[0] > 0)) return toast("Set the mesh bounds first (Model tab, Recompute mesh bounds).", true);
    let f = 1;
    const ins = names.map((nm, i) => h("input", { type: "number", min: "0", step: "any", id: "ss" + i, oninput: (e) => { f = D[i] > 0 ? (+e.target.value * U.CM) / D[i] : 0; ref.value = ""; show(e.target); } }));
    const fac = h("input", { type: "number", min: "0", step: "any", id: "ssF", oninput: (e) => { f = +e.target.value; ref.value = ""; show(e.target); } });
    const ref = h("select", { onchange: (e) => { if (e.target.value) { f = (+e.target.value * U.CM) / D[0]; show(); } } }, h("option", { value: "" }, "A Star Citizen ship…"), U.SHIPS.map((r) => h("option", { value: String(r.length) }, `${r.name} (${r.length} × ${r.beam} × ${r.height} m)`)));
    const show = (skip) => { ins.forEach((el, i) => { if (el !== skip) el.value = String(+(D[i] * f / U.CM).toFixed(2)); }); if (fac !== skip) fac.value = String(+f.toPrecision(6)); };
    show();
    const row = (l, el) => h("div", { class: "f" }, h("label", null, l), el);
    const body = h("div", null, h("p", { class: "muted" }, "Every direction by the same factor: type any one and the others follow."),
      names.map((nm, i) => row(nm + " (m)", ins[i])), row("Factor (×)", fac), row("As long as", ref),
      h("p", { class: "hint" }, "Scales the model as shown here, the sockets, collision box, mesh bounds and engine mesh. The model file itself isn't changed, and the game shows it at the file's own size: scale it by the same factor in Blender too."));
    const r = await ask(`Scale ${it.name}`, body, ["Scale", "Cancel"]);
    if (r !== "Scale" || !(f > 0) || !Number.isFinite(f) || Math.abs(f - 1) < 1e-9) return;
    edit(() => M.scaleShip(it, f));
    if (viewer) viewer.frame();
    toast(`Scaled ${it.name} × ${+f.toPrecision(4)}.`);
  }
  function applyFix(p) { edit(() => M.set(p.item.data, p.fix.set, p.fix.value, p.item.kind)); }

  // ---------------------------------------------------------------- derived
  function drow(label, value, title) { return h("div", { class: "r", title: title || "" }, h("span", null, label), h("b", null, value)); }
  function shipDerivedBox(it) {
    const d = M.shipDerived(P, it);
    const types = Object.entries(d.dpsByType).sort((a, b) => b[1] - a[1]).map(([t, v]) => `${t.replace(/_/g, " ")} ${fmt(v)}`).join(", ");
    return h("div", { class: "derived" }, h("h4", null, "Derived (not exported)"),
      drow("Firepower", `${fmt(d.dps)} DPS`, "Sum over the hardpoints' default weapons"),
      types ? h("div", { class: "note" }, types) : null,
      drow("Effective HP", `${fmt(d.ehp)}  (armor threshold ${fmt(d.armorThreshold)})`, "Hull + armor"),
      drow("Capacitor", `−${fmt(d.capDrain)} / +${fmt(d.capRegen)} per s`, "Weapons' drain while all fire, against regen"),
      drow("Sustained fire", d.sustain === Infinity ? "indefinite" : fmtT(d.sustain), "Seconds until the capacitor is empty with every weapon firing"),
      drow("Running cost", `${fmt(d.operationCost)} cr/month · upkeep ${fmt(d.upkeep)}`),
      h("h4", { class: "sub" }, "Speed: engine thrust against mass"),
      drow("Top speed", d.topSpeed === Infinity ? "no limit" : `${fmt(d.topSpeed / U.CM)} m/s`, "What the ship reaches in the game: thrust / drag, never above Max speed"),
      drow("Thrust alone would give", d.thrustSpeed === Infinity ? "no limit (no drag)" : `${fmt(d.thrustSpeed / U.CM)} m/s`, "Engine thrust / drag"),
      drow("Drag", fmt(d.drag), "Base drag + mass × drag per mass"),
      drow("Acceleration", `${fmt(d.thrustToMass / U.CM)} m/s²`, "Engine thrust / mass, at full throttle from rest"),
      drow("Time to 95% of top speed", d.topSpeed > 0 ? "≈ " + fmtT(d.topSpeedTime) : "—", "From rest, with the throttle's ramp up and drag"),
      drow("Turn rate", `${fmt(d.turnRate)} °/s`, "Rotation thrust / drag, never above Max turn"),
      d.thrustForMax === null ? null : drow("Thrust needed for Max speed", fmt(d.thrustForMax), "Max speed × drag: with less engine thrust the ship never gets to Max speed"),
      h("div", { class: "note" }, d.topSpeed <= 0 ? "No engine thrust: the ship can't move." : d.speedCapped ? "Limited by Max speed: the engines could go faster." : d.thrustForMax === null ? "Max speed is 0, so the game sets no cap." : "Limited by thrust against mass: it never gets to Max speed."),
      d.crewFactor < 1 ? h("div", { class: "note" }, `The crew is below the skeleton crew: the engines give ${fmt(d.crewFactor * 100)}% of their thrust.`) : null);
  }
  function weaponDerivedBox(it) {
    const d = M.weaponDerived(P, it);
    return h("div", { class: "derived" }, h("h4", null, "Derived (not exported)"),
      drow("DPS", fmt(d.dps)),
      drow(d.beam ? "Damage per tick" : "Shots", d.beam ? `${fmt(d.shotDamage)} × ${P.settings.beamTicksPerSecond} ticks/s` : `${fmt(d.shotsPerSec)} /s  (every ${fmt(d.shotsPerSec ? 1 / d.shotsPerSec : 0)} s)`),
      drow("Capacitor", `${fmt(d.capPerSec)} /s`),
      drow("Ammo lasts", fmtT(d.ammoSeconds)),
      d.beam ? h("div", { class: "note" }, "A beam deals its damage every tick it touches (the game's tickBeam), so its DPS follows the tick rate; capacitor and ammo are per second. Tick rate is set in Warnings › Settings.") : h("div", { class: "note" }, "Fire rate is shots a minute: the game fires every 60 / rate seconds."));
  }
  function usedByBox(it) {
    const refs = M.usedBy(P, it);
    return h("div", { class: "group usedby" }, h("h4", null, `Used by (${refs.length})`),
      refs.length ? refs.map((r) => h("div", null, h("button", { class: "link", onclick: () => { view = r.item.kind; sel[view] = r.item.id; if (r.hardpoint) { tab.ship = "hardpoints"; selSocket = r.hardpoint.SocketName; } render(); } }, r.item.name), r.hardpoint ? h("span", { class: "muted" }, ` · ${r.hardpoint.SocketName} (${short(r.hardpoint.HardpointType)}, max ${short(r.hardpoint.MaxWeaponSize)})`) : null))
        : h("div", { class: "muted" }, it.kind === "weapon" ? "No ship carries it." : "No weapon fires it."));
  }

  // ---------------------------------------------------------------- sockets and hardpoints
  const R0 = () => ({ Pitch: 0, Yaw: 0, Roll: 0 });
  function socketsEditor(it) {
    const socks = it.data.Sockets || (it.data.Sockets = []);
    const engine = it.kind === "ship" ? M.get(it.data, "Pawn.EngineSocketName") : null;
    const mounted = new Set((it.data.WeaponHardpoints || []).map((m) => String(m.SocketName).toLowerCase()));
    const sockErr = (s) => problems.some((p) => p.item === it && p.field === "Sockets" && p.level === "error" && p.msg.includes(s.Name));
    const tbl = h("table", { class: "tbl" }, h("tr", null, ["Name", "X (m)", "Y (m)", "Z (m)", "Pitch", "Yaw", "Roll", ""].map((t) => h("th", null, t))));
    socks.forEach((s, i) => {
      const upd = (fn) => edit(() => fn(s));
      const num = (o, k) => h("td", { class: "n" }, numInput(s[o][k], { type: "float", unit: o === "Location" ? "m" : null }, (n) => upd((x) => (x[o][k] = n))));
      tbl.append(h("tr", { class: (s.Name === selSocket ? "on" : "") + (sockErr(s) ? " err" : ""), onclick: (e) => { if (e.target.tagName !== "INPUT" && e.target.tagName !== "BUTTON") selectSocket(s.Name); } },
        h("td", { class: "nm" }, h("input", { value: s.Name, onfocus: () => selectSocket(s.Name, true), onchange: (e) => renameSocket(it, s, e.target.value.trim()) })),
        num("Location", "X"), num("Location", "Y"), num("Location", "Z"), num("Rotation", "Pitch"), num("Rotation", "Yaw"), num("Rotation", "Roll"),
        h("td", null, h("button", { class: "mini danger", title: "Delete socket", onclick: () => edit(() => { socks.splice(i, 1); if (selSocket === s.Name) selSocket = null; }) }, "×"))));
    });
    const tags = (s) => [s.Name.toLowerCase() === String(engine || "").toLowerCase() ? "engine" : null, mounted.has(s.Name.toLowerCase()) ? "hardpoint" : null].filter(Boolean).join(", ");
    return h("div", { class: "group" },
      h("h4", null, "Sockets", h("span", { class: "row" },
        h("button", { class: "mini" + (placing ? " on" : ""), title: "Click the hull in the viewer to drop a socket on its surface", onclick: () => { placing = !placing; renderViewer(); render(); } }, placing ? "Click the model… (Esc)" : "Place on model"),
        h("button", { class: "mini", onclick: () => addSocket(it, { X: 0, Y: 0, Z: 0 }) }, "+ Socket"))),
      tbl,
      socks.length ? h("div", { class: "hint" }, socks.map((s) => tags(s) ? `${s.Name}: ${tags(s)}` : null).filter(Boolean).join(" · ")) : null,
      h("p", { class: "hint" }, "Metres, relative to the ", it.kind === "ship" ? "hull: X forward, Y right, Z up." : "turret: X is the barrel's direction.", " Select a socket to move it with the gizmo (W move, E rotate), or type exact values."));
  }
  function addSocket(it, loc) {
    const base = it.kind === "weapon" ? "Barrel" : "Hardpoint";
    const names = new Set((it.data.Sockets || []).map((s) => s.Name.toLowerCase()));
    let name = base; for (let i = 1; names.has(name.toLowerCase()); i++) name = base + String(i).padStart(2, "0");
    edit(() => { (it.data.Sockets = it.data.Sockets || []).push({ Name: name, Location: { X: M.tidy(loc.X, 1), Y: M.tidy(loc.Y, 1), Z: M.tidy(loc.Z, 1) }, Rotation: R0() }); selSocket = name; });
  }
  function renameSocket(it, s, name) {
    if (!name || name === s.Name) return render();
    if ((it.data.Sockets || []).some((x) => x !== s && x.Name.toLowerCase() === name.toLowerCase())) { toast(`There's already a socket named ${name}.`, true); return render(); }
    edit(() => {
      const old = s.Name.toLowerCase();
      for (const m of it.data.WeaponHardpoints || []) if (String(m.SocketName).toLowerCase() === old) m.SocketName = name;
      if (it.kind === "ship" && String(M.get(it.data, "Pawn.EngineSocketName")).toLowerCase() === old) M.set(it.data, "Pawn.EngineSocketName", name, "ship");
      if (it.kind === "weapon") for (const k of ["Weapon.ProjectileSpawnSocketName", "Weapon.TraceEmitterSocketName"]) if (String(M.get(it.data, k) || "").toLowerCase() === old) M.set(it.data, k, name, "weapon");
      s.Name = name; selSocket = name;
    });
  }
  function selectSocket(name, quiet) {
    selSocket = name;
    if (viewer) viewer.select(name);
    if (!quiet) render(); else document.querySelectorAll(".tbl tr").forEach((tr) => tr.classList.toggle("on", tr.querySelector("input")?.value === name));
  }
  function hardpointsEditor(it) {
    const hardpoints = it.data.WeaponHardpoints || (it.data.WeaponHardpoints = []);
    const socks = it.data.Sockets || [];
    const box = h("div", { class: "group" }, h("h4", null, `Weapon hardpoints (${hardpoints.length})`, h("button", { class: "mini", onclick: () => addHardpoint(it) }, "+ Hardpoint")));
    hardpoints.forEach((m, i) => {
      const ps = problems.filter((p) => p.item === it && p.field === `WeaponHardpoints.${i}`);
      const lvl = ps.some((p) => p.level === "error") ? " err" : ps.length ? " warn" : "";
      const set = (k, v) => edit(() => (m[k] = v));
      const w = M.byFile(P, "weapon", m.DefaultWeaponClass);
      const accepts = S.HARDPOINT_ACCEPTS[m.HardpointType] || [], rank = S.ENUMS.WeaponSize.indexOf(m.MaxWeaponSize);
      const fits = (x) => accepts.includes(M.get(x.data, "WeaponStats.Weapon_Type")) && S.ENUMS.WeaponSize.indexOf(M.get(x.data, "WeaponStats.Weapon_Size")) <= rank;
      const weapons = [...P.weapons].sort((a, b) => fits(b) - fits(a) || a.name.localeCompare(b.name));
      const known = !m.DefaultWeaponClass || !!w;
      box.append(h("div", { class: "card" + lvl, "data-path": `WeaponHardpoints.${i}`, onclick: (e) => { if (e.target.tagName === "DIV" && m.SocketName) selectSocket(m.SocketName); } },
        h("div", { class: "ch" }, h("span", null, `Hardpoint ${i + 1}`, m.HardpointName ? h("span", { class: "muted" }, " · " + m.HardpointName) : null),
          h("span", { class: "row" }, h("button", { class: "mini", title: "Move up", disabled: i === 0, onclick: () => edit(() => hardpoints.splice(i - 1, 0, hardpoints.splice(i, 1)[0])) }, "↑"),
            h("button", { class: "mini danger", onclick: () => edit(() => hardpoints.splice(i, 1)) }, "Remove"))),
        h("div", { class: "f" }, h("label", null, "Socket"), h("select", { onchange: (e) => set("SocketName", e.target.value) },
          !socks.some((s) => s.Name === m.SocketName) ? h("option", { value: m.SocketName, selected: true }, `${m.SocketName || "(none)"}${m.SocketName ? " (missing)" : ""}`) : null,
          socks.map((s) => h("option", { value: s.Name, selected: s.Name === m.SocketName }, s.Name)))),
        h("div", { class: "f" }, h("label", null, "Hardpoint type"), h("select", { onchange: (e) => set("HardpointType", e.target.value) }, S.ENUMS.WeaponHardpointType.map((x) => h("option", { value: x, selected: x === m.HardpointType }, `${x.replace(/_/g, " ")} (${S.HARDPOINT_ACCEPTS[x].join(", ")})`)))),
        h("div", { class: "f" }, h("label", null, "Max weapon size"), h("select", { onchange: (e) => set("MaxWeaponSize", e.target.value) }, S.ENUMS.WeaponSize.map((x) => h("option", { value: x, selected: x === m.MaxWeaponSize }, x.replace(/_/g, " "))))),
        h("div", { class: "f" }, h("label", null, "Default weapon"), h("select", { onchange: (e) => set("DefaultWeaponClass", e.target.value) },
          h("option", { value: "", selected: !m.DefaultWeaponClass }, "(empty hardpoint)"),
          !known ? h("option", { value: m.DefaultWeaponClass, selected: true }, m.DefaultWeaponClass.split("/").pop() + " (not in project)") : null,
          weapons.map((x) => h("option", { value: x.file, selected: w === x }, `${fits(x) ? "" : "✕ "}${x.name} · ${M.get(x.data, "WeaponStats.Weapon_Type")} ${short(M.get(x.data, "WeaponStats.Weapon_Size"))}`)))),
        h("div", { class: "f" }, h("label", null, "Hardpoint name"), h("input", { type: "text", value: m.HardpointName || "", placeholder: "(optional)", onchange: (e) => set("HardpointName", e.target.value.trim()) })),
        ps.map((p) => h("div", { class: "msg" }, p.msg)),
        w ? h("div", { class: "hint" }, `${fmt(M.weaponDerived(P, w).dps)} DPS · `, h("button", { class: "link", onclick: () => { view = "weapon"; sel.weapon = w.id; render(); } }, "open " + w.name), w.editor.model ? " · turret shown on the socket" : " · no turret model to preview") : null));
    });
    const free = socks.filter((s) => !hardpoints.some((m) => m.SocketName === s.Name) && s.Name !== M.get(it.data, "Pawn.EngineSocketName"));
    if (free.length) box.append(h("div", { class: "hint" }, "Sockets without a hardpoint: ", free.map((s, i) => [i ? ", " : "", h("button", { class: "link", onclick: () => addHardpoint(it, s.Name) }, "+ " + s.Name)])));
    box.append(h("p", { class: "hint" }, "A hardpoint takes weapons its type accepts (Hybrid: Ballistic or Energy; Composite: Ballistic or Missile) up to its max size; ✕ marks weapons that won't fit."));
    return box;
  }
  function addHardpoint(it, socket) {
    const socks = it.data.Sockets || [];
    const used = new Set((it.data.WeaponHardpoints || []).map((m) => m.SocketName));
    const s = socket || (socks.find((x) => !used.has(x.Name) && x.Name !== M.get(it.data, "Pawn.EngineSocketName")) || {}).Name || "";
    edit(() => (it.data.WeaponHardpoints = it.data.WeaponHardpoints || []).push({ HardpointName: "", SocketName: s, HardpointType: "Ballistic_Hardpoint", MaxWeaponSize: "Small_Weapon", DefaultWeaponClass: "" }));
  }

  // ---------------------------------------------------------------- source model
  function modelEditor(it) {
    const x = it.editor.model;
    const box = h("div", { class: "group" }, h("h4", null, "Source model (for this viewer and the editor's import)"));
    if (!x) {
      box.append(h("p", { class: "hint" }, it.data.Mesh ? `The game uses ${it.data.Mesh}. The viewer can't read .mesh files: choose its source model (GLB, glTF, FBX or OBJ) to see it here.` : "Choose a GLB, glTF, FBX or OBJ. Export copies it to Content/assets/Meshes/Ship_Meshes/<Name>/ for the Hyperborea editor to import."),
        h("button", { class: "primary", onclick: () => pickModel(it) }, "Choose model…"));
      if (it.kind === "ship") box.append(h("p", { class: "hint" }, "Without a model the viewer shows the mesh bounds (cyan), collision box (red) and sockets."));
      return box;
    }
    const setX = (fn) => edit(() => { fn(it.editor.model); });
    const name = x.path.split(/[\\/]/).pop();
    box.append(h("div", { class: "row" }, h("code", { title: x.path }, name), h("button", { class: "mini", onclick: () => pickModel(it) }, "Change…"), h("button", { class: "mini danger", onclick: () => edit(() => (it.editor.model = null)) }, "Clear")));
    box.append(h("div", { class: "f" }, h("label", { title: "What one unit of the file is, in metres: 1 for a file in metres (glTF), 0.01 for one in cm" }, "File unit (m)"), numInput(x.scale, { type: "float", min: 0, unit: "m" }, (n) => setX((m) => (m.scale = n)))));
    box.append(h("div", { class: "f" }, h("label", { title: "Turns the model about game X, then Y, then Z" }, "Rotate X / Y / Z (°)"), h("div", { class: "vec" }, [0, 1, 2].map((i) => numInput(x.rot[i], { type: "float" }, (n) => setX((m) => (m.rot[i] = n)))))));
    box.append(h("div", { class: "f" }, h("label", null, "Offset X / Y / Z (m)"), h("div", { class: "vec" }, [0, 1, 2].map((i) => numInput((x.offset || [0, 0, 0])[i], { type: "float", unit: "m" }, (n) => setX((m) => { m.offset = m.offset || [0, 0, 0]; m.offset[i] = n; }))))));
    box.append(h("div", { class: "f" }, h("label", { title: "Flips left and right (some exporters mirror Y)" }, "Mirror left / right"), h("span", null, h("input", { type: "checkbox", checked: !!x.mirror, onchange: (e) => setX((m) => (m.mirror = e.target.checked)) }))));
    const mb = it.kind === "ship" ? { origin: it.data.MeshBoundsOrigin, extent: it.data.MeshBoundsExtent } : null;
    const info = h("div", { id: "modelInfo", class: "hint" }, modelInfoText(it));
    const btns = h("div", { class: "row" });
    if (mb) {
      btns.append(h("button", { class: "mini", title: "Try the 24 right-angle rotations and common unit scales; keep the one whose bounds best match the recorded mesh bounds", onclick: () => {
        const r = viewer && viewer.autoOrient(mb, x);
        if (!r) return toast("Load the model first.", true);
        setX((m) => { m.rot = r.rot; m.scale = M.tidy(r.scale, 4); });
        toast(`Rotated ${r.rot.join("° / ")}°, file unit ${U.toM(r.scale)} m.`);
      } }, "Auto-orient to mesh bounds"));
      btns.append(h("button", { class: "mini", title: "Set MeshBoundsOrigin / Extent from the model as shown", onclick: () => {
        const b = viewer && viewer.modelBounds(); if (!b) return toast("Load the model first.", true);
        edit(() => { it.data.MeshBoundsOrigin = tidyV(b.origin); it.data.MeshBoundsExtent = tidyV(b.extent); });
      } }, "Recompute mesh bounds"));
      btns.append(h("button", { class: "mini", title: "Collision box = the model's bounds", onclick: () => {
        const b = viewer && viewer.modelBounds(); if (!b) return toast("Load the model first.", true);
        edit(() => { it.data.MovementCollisionCenter = tidyV(b.origin, 0); it.data.MovementCollisionExtent = tidyV(b.extent, 0); });
      } }, "Fit collision box to model"));
    }
    box.append(info, btns);
    box.append(h("p", { class: "hint" }, "The game names the model by ", h("code", null, it.data.Mesh || "(Mesh empty: export sets " + name.replace(/\.[^.]+$/, "") + ".mesh)"), ". Export copies the source to Ship_Meshes/", it.name, "/; import it in the Hyperborea editor to build the .mesh."));
    return box;
  }
  const tidyV = (v, dp = 3) => ({ X: M.tidy(v.X, dp), Y: M.tidy(v.Y, dp), Z: M.tidy(v.Z, dp) });
  function modelInfoText(it) {
    if (!it.editor.model) return "";
    if (!modelInfo) return "Loading…";
    if (modelInfo.error) return "Can't load the model: " + modelInfo.error;
    const b = modelInfo.bounds; if (!b) return "";
    const e2 = [b.extent.X, b.extent.Y, b.extent.Z].map((x) => 2 * Math.abs(x));
    let s = `Length × beam × height: ${U.sizeText(e2)} · centre ${U.text(b.origin.X)}, ${U.text(b.origin.Y)}, ${U.text(b.origin.Z)} m`;
    if (it.kind === "ship" && it.data.MeshBoundsExtent) {
      const e = it.data.MeshBoundsExtent, o = it.data.MeshBoundsOrigin || { X: 0, Y: 0, Z: 0 };
      const size = Math.max(Math.abs(e.X), Math.abs(e.Y), Math.abs(e.Z), 1);
      const off = Math.max(...["X", "Y", "Z"].map((c) => Math.max(Math.abs(b.extent[c] - Math.abs(e[c])), Math.abs(b.origin[c] - o[c])))) / size;
      s += off < 0.02 ? " · matches the recorded mesh bounds ✓" : off < 0.1 ? ` · within ${Math.ceil(off * 100)}% of the recorded mesh bounds ✓` : ` · ${Math.round(off * 100)}% off the recorded mesh bounds: try Auto-orient`;
    }
    return s;
  }
  async function pickModel(it) {
    const p = await native.pickModel();
    if (!p) return;
    edit(() => {
      it.editor.model = Object.assign(M.defaultModelXform(p), { autoOrient: true });
      if (!it.data.Mesh) it.data.Mesh = p.split(/[\\/]/).pop().replace(/\.[^.]+$/, "") + ".mesh";
    });
  }

  // ---------------------------------------------------------------- viewer
  function viewerState() {
    const it = cur();
    if (!it) return null;
    const d = it.data;
    const st = { model: it.editor.model, sockets: [], selected: selSocket, turrets: [], showBoxes: showOutlines, dims: showDims, compare: it.kind === "ship" ? compare : "" };
    if (it.kind === "ship") {
      const eng = M.get(d, "Pawn.EngineSocketName");
      st.sockets = (d.Sockets || []).map((s) => Object.assign({}, s, { engine: String(s.Name).toLowerCase() === String(eng || "").toLowerCase() }));
      st.collision = { center: d.MovementCollisionCenter || { X: 0, Y: 0, Z: 0 }, extent: d.MovementCollisionExtent || { X: 50, Y: 50, Z: 50 } };
      st.bounds = { origin: d.MeshBoundsOrigin || { X: 0, Y: 0, Z: 0 }, extent: d.MeshBoundsExtent || { X: 50, Y: 50, Z: 50 } };
      st.engine = { socket: eng, scale: d.EngineMeshScale };
      for (const m of d.WeaponHardpoints || []) { const w = M.byFile(P, "weapon", m.DefaultWeaponClass); if (w && w.editor.model) st.turrets.push({ socket: m.SocketName, model: w.editor.model }); }
    } else if (it.kind === "weapon") st.sockets = (d.Sockets || []).map((s) => Object.assign({}, s));
    return st;
  }
  let lastModelPath = null;
  function renderViewer() {
    const V = $("#view"), it = cur();
    V.classList.toggle("off", view === "warnings");
    if (!viewer || view === "warnings") return;
    const st = viewerState();
    const path = it && it.editor.model ? it.editor.model.path : null;
    if (path !== lastModelPath) { modelInfo = null; lastModelPath = path; }
    viewer.setPlacing(placing); viewer.setMode(gizmoMode); viewer.setWire(wire);
    if (!st) { viewer.set({ model: null, sockets: [] }); renderVTools(null); return; }
    const first = viewer.itemId !== it.id; viewer.itemId = it.id;
    viewer.set(st).then(() => { if (first && !st.model) viewer.frame(); });
    renderVTools(it);
    const msg = $("#vmsg");
    msg.classList.toggle("hidden", !placing);
    if (placing) msg.textContent = st.model ? "Click the model to drop a socket there. Esc to stop." : "Choose a source model (Model tab) to place sockets on its surface, or use + Socket.";
  }
  function renderVTools(it) {
    const T = $("#vtools"); T.innerHTML = "";
    if (!it) return;
    T.append(...[
      h("div", { class: "seg" }, h("button", { class: gizmoMode === "translate" ? "on" : "", title: "Move the selected socket (W)", onclick: () => { gizmoMode = "translate"; renderViewer(); } }, "Move"),
        h("button", { class: gizmoMode === "rotate" ? "on" : "", title: "Rotate the selected socket (E)", onclick: () => { gizmoMode = "rotate"; renderViewer(); } }, "Rotate")),
      h("button", { title: "Frame the model (F)", onclick: () => viewer.frame() }, "Frame"),
      h("label", null, h("input", { type: "checkbox", checked: wire, onchange: (e) => { wire = e.target.checked; renderViewer(); } }), "Wireframe"),
      it.kind === "ship" ? h("label", null, h("input", { type: "checkbox", checked: showOutlines, onchange: (e) => { showOutlines = e.target.checked; renderViewer(); } }), "Bounds & collision") : null,
      h("label", { title: "Length, beam and height beside the model, in metres" }, h("input", { type: "checkbox", id: "dimsBox", checked: showDims, onchange: (e) => { showDims = e.target.checked; renderViewer(); } }), "Dimensions"),
      it.kind === "ship" ? h("label", { title: "A Star Citizen ship's length × beam × height as a box beside this one" }, "Compare ", h("select", { id: "cmpSel", onchange: (e) => { compare = e.target.value; renderViewer(); viewer.frame(); } }, h("option", { value: "" }, "Nothing"), U.SHIPS.map((x) => h("option", { value: x.name, selected: x.name === compare }, `${x.name} · ${x.length} m`)))) : null,
      h("span", { class: "legend", html: `<i style="background:#e5605f"></i>X fwd<i style="background:#2fae74"></i>Y right<i style="background:#5aa2ff"></i>Z up${it.kind === "ship" ? `<i style="background:#4fc3c9"></i>mesh bounds<i style="background:#e5605f;opacity:.6"></i>collision<i style="background:#e58a3a"></i>engine` : ""}` })].filter(Boolean));
  }
  function initViewer() {
    if (viewer || !window.Viewer || !P) return;
    viewer = new window.Viewer($("#vhost"), {
      onSelect: (name) => { selSocket = name; render(); },
      onSocketMoved: (name, v) => {
        const it = cur(); const s = it && (it.data.Sockets || []).find((x) => x.Name === name); if (!s) return;
        s.Location = tidyV(v.Location, 2); s.Rotation = { Pitch: M.tidy(v.Rotation.Pitch, 2), Yaw: M.tidy(v.Rotation.Yaw, 2), Roll: M.tidy(v.Rotation.Roll, 2) };
        // Live numbers in the table without a full re-render (that would fight the drag).
        const row = [...document.querySelectorAll(".tbl tr")].find((tr) => tr.querySelector("input")?.value === name);
        if (row) { const ins = row.querySelectorAll("input[type=number]"); [U.toM(s.Location.X), U.toM(s.Location.Y), U.toM(s.Location.Z), s.Rotation.Pitch, s.Rotation.Yaw, s.Rotation.Roll].forEach((x, i) => ins[i] && (ins[i].value = x)); }
      },
      onSocketCommit: () => { commit(); render(); },
      onPlace: (loc) => { const it = cur(); if (it) addSocket(it, loc); },
      onPlaceMiss: () => toast("Missed the model: click on its surface."),
      onModel: (info) => {
        modelInfo = info;
        const it = cur();
        // A model fresh from Import from game (or just chosen) for a ship with recorded mesh bounds: line it up.
        if (info && info.ok && it && it.editor.model && it.editor.model.autoOrient) {
          const x = it.editor.model; delete x.autoOrient;
          const r = it.kind === "ship" && it.data.MeshBoundsExtent ? viewer.autoOrient({ origin: it.data.MeshBoundsOrigin || { X: 0, Y: 0, Z: 0 }, extent: it.data.MeshBoundsExtent }, x) : null;
          if (r && r.error < 0.05) { x.rot = r.rot; x.scale = M.tidy(r.scale, 4); }
          snap = M.save(P); // part of the import, not an undo step
          render(); return;
        }
        const sz = $("#shipSize"); if (sz && it && it.kind === "ship") sz.textContent = U.sizeText(shipSize(it));
        const el = $("#modelInfo"); if (el && it) el.textContent = modelInfoText(it);
      },
    });
    renderViewer();
  }
  window.addEventListener("viewer-ready", initViewer);

  // ---------------------------------------------------------------- warnings view
  function renderWarnings(E) {
    const wrap = h("div", null);
    const c = counts(problems);
    const sec = h("div", { class: "wsec" }, h("h3", null, `Warnings · ${c.e} error${c.e === 1 ? "" : "s"}, ${c.w} warning${c.w === 1 ? "" : "s"}`),
      h("p", { class: "hint" }, "Errors block Export to Game unless you export anyway; warnings and budget breaks don't. Click one to go to the field."));
    const order = { error: 0, warn: 1, info: 2 };
    const list = [...problems].sort((a, b) => order[a.level] - order[b.level] || a.item.name.localeCompare(b.item.name));
    for (const p of list) sec.append(h("div", { class: "prob", onclick: () => jump(p) },
      h("span", { class: "lv " + p.level }, p.level === "error" ? "✕" : p.level === "warn" ? "!" : "·"),
      h("span", { class: "who" }, p.item.name, h("span", { class: "muted" }, " " + p.item.kind)),
      h("span", { class: "tx" }, p.msg),
      p.fix ? h("button", { class: "mini", onclick: (e) => { e.stopPropagation(); applyFix(p); } }, p.fix.label) : null));
    if (!list.length) sec.append(h("p", { class: "muted" }, "Nothing to fix."));
    wrap.append(sec, budgetsEditor(), settingsEditor());
    E.append(wrap);
  }
  function jump(p) {
    view = p.item.kind; sel[view] = p.item.id; tab[view] = tabOf(p.item, p.field);
    if (p.field && /^WeaponHardpoints\.\d+$/.test(p.field)) { const m = M.get(p.item.data, p.field); if (m) selSocket = m.SocketName; }
    pendingFlash = p.field; render();
  }
  function flash(path) {
    if (!path) return;
    const el = document.querySelector(`[data-path="${CSS.escape(path)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center" }); el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
    const inp = el.querySelector("input,select"); if (inp) inp.focus({ preventScroll: true });
  }
  function budgetsEditor() {
    const t = h("table", { class: "tbl btbl" }, h("tr", null, h("th", null, "Budget (blank = no limit)"), S.ENUMS.HullSize.map((z) => h("th", null, short(z)))));
    for (const r of M.BUDGETS) t.append(h("tr", null, h("td", null, r.label), S.ENUMS.HullSize.map((z) => {
      const v = P.budgets[z][r.key];
      return h("td", null, h("input", { type: "number", step: "any", value: v ?? "", placeholder: "—", onchange: (e) => edit(() => { const n = parseFloat(e.target.value); if (Number.isFinite(n)) P.budgets[z][r.key] = n; else delete P.budgets[z][r.key]; }) }));
    })));
    const shipsBy = (z) => P.ships.filter((s) => M.get(s.data, "Ship_Stats.HullSize") === z).length;
    return h("div", { class: "wsec" }, h("h3", null, "Hull size budgets"),
      h("p", { class: "hint" }, "Limits each hull size should stay within; a ship over one gets a warning naming the limit and how far over it is. Ships per size: ", S.ENUMS.HullSize.map((z) => `${short(z)} ${shipsBy(z)}`).join(", "), "."), t);
  }
  function settingsEditor() {
    return h("div", { class: "wsec" }, h("h3", null, "Settings"),
      h("div", { class: "f", style: "max-width:520px" }, h("label", { title: "A beam deals its damage once per tick; DPS uses this rate" }, "Beam ticks per second (for DPS)"), numInput(P.settings.beamTicksPerSecond, { type: "float", min: 1 }, (n) => edit(() => (P.settings.beamTicksPerSecond = n)))),
      h("div", { class: "f", style: "max-width:520px" }, h("label", null, "Show runtime fields"), h("span", null, h("input", { type: "checkbox", checked: P.settings.showRuntime, onchange: (e) => edit(() => (P.settings.showRuntime = e.target.checked)) }))),
      h("div", { class: "f", style: "max-width:820px" }, h("label", null, "Hyperborea project"), h("span", { class: "row" }, h("code", null, P.gameProject || "(found at export)"), h("button", { class: "mini", onclick: async () => { const r = await native.hbPick(); if (!r) return; if (r.error) return toast(r.error, true); edit(() => (P.gameProject = r)); rescan(); } }, "Change…"))));
  }

  function renderStatus() {
    const c = counts(problems), it = cur();
    const s = $("#status"); s.innerHTML = "";
    s.append(h("span", { class: c.e ? "e" : "" }, `✕ ${c.e} error${c.e === 1 ? "" : "s"}`), h("span", { class: c.w ? "w" : "" }, `! ${c.w} warning${c.w === 1 ? "" : "s"}`));
    if (it) { const ps = counts(probsOf(it)); s.append(h("span", null, `${it.name}: ${ps.e} errors, ${ps.w} warnings`)); }
    s.append(h("span", { class: "sep" }), h("span", null, scanData ? `Game: ${scanData.project} (${scanData.meshes.length} meshes)` : "Game project not found: export will ask for it"));
    s.onclick = (e) => { if (e.target === s || e.target.parentNode === s) setView("warnings"); };
  }

  // ---------------------------------------------------------------- help and keys
  function help() {
    ask("Ship Designer", `
      <p><b>Ships, Weapons, Projectiles</b>: pick one in the list; edit it on the right. Every field is the game's own (Ship_Stats, WeaponStats…), in metres, seconds and degrees (the files keep the game's cm; 1 m = 100). Ships face +X with +Z up.</p>
      <p><b>Sockets</b> (Hardpoints tab, or a weapon's Model tab): <i>Place on model</i> then click the hull, or <i>+ Socket</i>. Select one to move it with the gizmo or type values. <b>Hardpoints</b> point at a socket, take weapons by type and size, and name a default weapon whose turret model shows on the socket.</p>
      <p><b>Source models</b>: the viewer reads GLB, glTF, FBX and OBJ (not .mesh). <i>Auto-orient</i> matches the model to the recorded mesh bounds. Export copies the model for the Hyperborea editor to import.</p>
      <p><b>Warnings</b> check every edit: data errors block export; budget breaks only warn. Set each hull size's limits there.</p>
      <p><b>Export to Game</b> writes one .hbdata per ship, weapon and projectile into Content/assets/data/Ships. It never overwrites a file it didn't import or write, and asks before overwriting one changed since.</p>
      <p><kbd>Ctrl+S</kbd> save · <kbd>Ctrl+O</kbd> open · <kbd>Ctrl+Z</kbd>/<kbd>Ctrl+Y</kbd> undo/redo · <kbd>Ctrl+E</kbd> export · <kbd>Ctrl+D</kbd> duplicate · <kbd>W</kbd>/<kbd>E</kbd> move/rotate gizmo · <kbd>F</kbd> frame · <kbd>Del</kbd> delete the selected socket · <kbd>Esc</kbd> stop placing</p>`, ["OK"]);
  }
  const typing = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
  document.addEventListener("keydown", (e) => {
    if (!$("#modalBack").classList.contains("hidden")) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === "s") { e.preventDefault(); saveDoc(e.shiftKey); return; }
    if (e.ctrlKey && k === "o") { e.preventDefault(); openDoc(); return; }
    if (e.ctrlKey && k === "r") { e.preventDefault(); reloadDoc("manual"); return; }
    if (e.ctrlKey && k === "e") { e.preventDefault(); exportGame(); return; }
    if (typing(e)) return;
    if (e.ctrlKey && k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (e.ctrlKey && k === "y") { e.preventDefault(); redo(); return; }
    if (e.ctrlKey && k === "d") { e.preventDefault(); dupItem(); return; }
    if (e.ctrlKey || e.altKey) return;
    if (k === "escape" && placing) { placing = false; render(); }
    else if (k === "w") { gizmoMode = "translate"; renderViewer(); }
    else if (k === "e") { gizmoMode = "rotate"; renderViewer(); }
    else if (k === "f" && viewer) viewer.frame();
    else if (k === "delete" && selSocket) { const it = cur(); if (it && it.data.Sockets) edit(() => { it.data.Sockets = it.data.Sockets.filter((s) => s.Name !== selSocket); selSocket = null; }); }
  });
  $("#top").addEventListener("click", (e) => {
    const a = e.target.closest("[data-act]"); if (!a) return;
    ({ new: newDoc, open: openDoc, save: () => saveDoc(false), saveas: () => saveDoc(true), reload: () => reloadDoc("manual"), undo, redo, import: importGame, export: exportGame, help })[a.dataset.act]();
  });

  // ---------------------------------------------------------------- start
  (async function start() {
    let loaded = false;
    const arg = await native.argFile();
    if (arg) { try { setProject(M.load(arg.text), arg.path, arg.text); loaded = true; } catch (e) { toast(e.message, true); } }
    if (!loaded) {
      try {
        const s = JSON.parse(localStorage.getItem("sd.session") || "null");
        if (s && s.text) {
          setProject(M.load(s.text), s.path, s.base !== undefined ? s.base : s.dirty ? null : s.text);
          if (s.dirty) { dirty = true; native.setDirty(true); renderTitle(); }
          loaded = true;
        }
      } catch (e) { /* fresh */ }
    }
    if (!loaded) setProject(M.newProject(), null);
    // The session is a copy: if another tool wrote the project while this window was closed, bring that in.
    if (docPath) await reloadDoc("startup");
    await rescan();
    initViewer();
  })();
  window.SD = { get P() { return P; }, render, M, setView, sel, tab, problems: () => problems, viewer: () => viewer, exportGame, importGame, reloadDoc, get dirty() { return dirty; } }; // for tests
})();
