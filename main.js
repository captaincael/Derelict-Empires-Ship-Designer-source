// Electron main process: Derelict Empires Ship Designer
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const hb = require("./hyperborea");

let win, dirty = false;
// Tests run with their own profile (session, settings) so they never touch the user's.
if (process.env.SD_USER_DATA) app.setPath("userData", process.env.SD_USER_DATA);
// A .deships passed on the command line (the Hyperborea editor launches "${install}/... .exe" "${file}").
const argFile = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => /\.deships$/i.test(a) && fs.existsSync(a)) || null;

// One window: a second launch (the Hull Blockout's "open in the Ship Designer", the Hyperborea editor) hands its
// .deships to the running one instead, which refreshes it or offers to open it.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on("second-instance", (_e, argv) => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  const f = argv.slice(1).find((a) => /\.deships$/i.test(a) && fs.existsSync(a));
  if (f) win.webContents.send("openArg", { path: f });
});

// Watching files other tools write: the open project (docChanged, with its text) and the models it shows
// (modelChanged). Changes settle for 300 ms first (a writer may still be writing); the designer's own saves are
// recognised by their text and not reported.
const watched = new Map(); // path -> { kind, listener, timer }
const lastWritten = new Map(); // path -> text this process wrote
function watchPath(p, kind) {
  if (watched.has(p)) return;
  const w = { kind, timer: null };
  w.listener = (cur, prev) => {
    if (cur.mtimeMs === prev.mtimeMs && cur.size === prev.size) return;
    clearTimeout(w.timer);
    w.timer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      if (kind === "model") return win.webContents.send("modelChanged", { path: p });
      let text; try { text = fs.readFileSync(p, "utf8"); } catch (e) { return; }
      if (text === lastWritten.get(p)) return;
      win.webContents.send("docChanged", { path: p, text });
    }, 300);
  };
  fs.watchFile(p, { interval: 600 }, w.listener);
  watched.set(p, w);
}
ipcMain.on("watch", (_e, o) => {
  const want = new Map();
  if (o.doc) want.set(o.doc, "doc");
  for (const m of o.models || []) if (m && !want.has(m)) want.set(m, "model");
  for (const [p, w] of watched) if (want.get(p) !== w.kind) { fs.unwatchFile(p, w.listener); clearTimeout(w.timer); watched.delete(p); }
  for (const [p, k] of want) watchPath(p, k);
});
ipcMain.handle("readDoc", (_e, p) => { try { return p && fs.existsSync(p) ? { path: p, text: fs.readFileSync(p, "utf8") } : null; } catch (err) { return { error: err.message }; } });

function create() {
  win = new BrowserWindow({
    width: 1680, height: 980, minWidth: 1100, minHeight: 680,
    backgroundColor: "#141414", title: "Derelict Empires Ship Designer",
    icon: path.join(__dirname, "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "Window", submenu: [{ role: "reload", accelerator: "F5" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "quit" }] },
  ]));
  win.loadFile(path.join(__dirname, "app", "index.html"));
  win.on("close", (e) => {
    if (!dirty) return;
    const r = dialog.showMessageBoxSync(win, { type: "question", buttons: ["Quit without saving", "Cancel"], defaultId: 1, cancelId: 1, title: "Unsaved changes", message: "You have unsaved changes. Quit anyway?" });
    if (r === 1) e.preventDefault();
  });
  win.webContents.on("will-prevent-unload", (e) => e.preventDefault());
}
function refocus() { if (win && !win.isDestroyed()) { win.focus(); win.webContents.focus(); } }
const guard = (fn) => async (_e, ...a) => { try { return await fn(...a); } catch (err) { return { error: err.message }; } };
const MODEL_FILTER = [{ name: "3D model", extensions: ["glb", "gltf", "fbx", "obj"] }];

ipcMain.handle("argFile", () => (argFile ? { path: argFile, name: path.basename(argFile), text: fs.readFileSync(argFile, "utf8") } : null));
ipcMain.handle("saveFile", guard(async (o) => {
  let p = o.path;
  if (!p) {
    const r = await dialog.showSaveDialog(win, { defaultPath: o.defaultName, filters: o.filters || [] });
    refocus();
    if (r.canceled || !r.filePath) return null;
    p = r.filePath;
  }
  lastWritten.set(p, o.data);
  fs.writeFileSync(p, o.data, "utf8");
  return p;
}));
// Autosave: a backup beside the project (<name>.deships.bak), never the project itself.
ipcMain.handle("writeBackup", guard((p, data) => { if (p) fs.writeFileSync(p + ".bak", data, "utf8"); return true; }));
ipcMain.handle("openFile", guard(async (o) => {
  const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: o.filters || [] });
  refocus();
  if (r.canceled || !r.filePaths.length) return null;
  const p = r.filePaths[0];
  return { path: p, name: path.basename(p), text: fs.readFileSync(p, "utf8") };
}));
ipcMain.handle("pickModel", async () => {
  const r = await dialog.showOpenDialog(win, { title: "3D model (GLB, glTF, FBX or OBJ)", properties: ["openFile"], filters: MODEL_FILTER });
  refocus();
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});
ipcMain.handle("readModel", guard((p) => hb.readModel(p)));
// Installed by the Tool Manager the designer isn't near the game, but it's started in the Derelict Empires folder.
ipcMain.handle("hbGuess", () => hb.guessProject(__dirname) || hb.guessProject(process.cwd()));
ipcMain.handle("hbPick", async () => {
  const r = await dialog.showOpenDialog(win, { title: "Hyperborea project folder (with the .hbproject file)", properties: ["openDirectory"] });
  refocus();
  if (r.canceled || !r.filePaths.length) return null;
  return hb.resolveProject(r.filePaths[0]) || { error: "No Hyperborea project there (a folder with a .hbproject file and a Content folder)." };
});
ipcMain.handle("hbScan", guard((dir, opts) => hb.scan(dir, opts)));
ipcMain.handle("hbExport", guard((o) => hb.exportAll(o)));
ipcMain.on("showItem", (_e, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); });
ipcMain.on("setDirty", (_e, d) => { dirty = !!d; });
ipcMain.on("setTitle", (_e, t) => { if (win) win.setTitle(t); });
if (gotLock) app.whenReady().then(create);
app.on("window-all-closed", () => app.quit());
