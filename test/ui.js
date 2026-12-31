// Drives the real app with Playwright: import from game, every view, the viewer with the source models.
// npm i --no-save playwright (or use another tool's), then: node test/ui.js [out dir for screenshots]
// Never exports: it doesn't write to the project.
const path = require("path"), fs = require("fs"), os = require("os");
let pw; try { pw = require("playwright"); } catch (e) { pw = require(path.join(__dirname, "../../Derelict-Empires-Research-Designer-source/node_modules/playwright")); }
const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "sd-ui-"));
fs.mkdirSync(out, { recursive: true });
(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "sd-profile-"));
  const app = await pw._electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, "..")], env: Object.assign({}, process.env, { SD_USER_DATA: profile }) });
  const page = await app.firstWindow();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.type() + ": " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  await page.setViewportSize({ width: 1680, height: 960 });
  await page.waitForFunction(() => window.SD && window.SD.viewer());
  const shot = async (n) => { await page.waitForTimeout(900); await page.screenshot({ path: path.join(out, n + ".png") }); console.log("shot", n); };
  await shot("01-empty");
  await page.click('[data-act="import"]');
  await page.click('#modal button:has-text("Import")');
  await page.waitForFunction(() => window.SD.P.ships.length > 0);
  await shot("02-ship-stats");
  await page.click('.tabs button:has-text("Hardpoints")');
  await page.waitForTimeout(2500);
  await shot("03-ship-hardpoints");
  // Place a socket: click the hull where LMountBeam01's label sits (the label is offset 8px; aim at the marker).
  await page.click('button:has-text("Place on model")');
  const lab = await page.evaluate(() => { const l = [...document.querySelectorAll(".vlabel")].find((x) => x.textContent === "LMountBeam01"); const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(l.style.transform); const r = document.querySelector("#vhost").getBoundingClientRect(); return { x: r.left + +m[1] - 8, y: r.top + +m[2] + 8 }; });
  await page.mouse.click(lab.x + 25, lab.y);
  await page.waitForTimeout(300);
  const placed = await page.evaluate(() => window.SD.P.ships[0].data.Sockets.find((s) => s.Name === "Hardpoint"));
  console.log("placed socket:", JSON.stringify(placed));
  if (!placed) throw new Error("clicking the hull placed no socket");
  await page.keyboard.press("Escape");
  // A gizmo drag: live moves, then one undo step on release.
  const undoBefore = await page.evaluate(() => { const v = window.SD.viewer(); v.select("Hardpoint"); const m = v.markers.get("Hardpoint"); m.position.x += 40; v.cb.onSocketMoved("Hardpoint", v.socketValue("Hardpoint")); v.cb.onSocketCommit("Hardpoint"); return window.SD.P.ships[0].data.Sockets.find((s) => s.Name === "Hardpoint").Location.X; });
  await page.keyboard.press("Control+z");
  const undoAfter = await page.evaluate(() => window.SD.P.ships[0].data.Sockets.find((s) => s.Name === "Hardpoint").Location.X);
  console.log(`gizmo move: X ${placed.Location.X} -> ${undoBefore}, undo -> ${undoAfter}`);
  if (Math.abs(undoAfter - placed.Location.X) > 0.01) throw new Error("undo of a gizmo move failed");
  await shot("03b-placed");
  await page.click('.tabs button:has-text("Model")');
  await page.waitForTimeout(1500);
  await shot("04-ship-model");
  const info = await page.textContent("#modelInfo");
  console.log("model info:", info);
  await page.click('button:has-text("Auto-orient to mesh bounds")');
  await page.waitForTimeout(1500);
  console.log("after auto-orient:", await page.textContent("#modelInfo"), "| toast:", await page.textContent("#toast"));
  await shot("05-ship-auto-orient");
  await page.click('#side button:has-text("Weapons")');
  await page.waitForTimeout(1500);
  await shot("06-weapon");
  await page.click('.tabs button:has-text("Model")');
  await page.waitForTimeout(1500);
  await shot("07-weapon-model");
  await page.click('#side button:has-text("Projectiles")');
  await shot("08-projectile");
  await page.click('#side button:has-text("Warnings")');
  await shot("09-warnings");
  // Jump from a warning to its field.
  await page.click('.prob:has-text("Ammo current")');
  await shot("10-jump");
  // Undo / redo of an edit.
  const before = await page.evaluate(() => window.SD.P.weapons.find((w) => w.name === "LargeMissileLauncher").data.WeaponStats.Current_Ammo_Charges);
  await page.click('.f .msg button.link');
  const fixed = await page.evaluate(() => window.SD.P.weapons.find((w) => w.name === "LargeMissileLauncher").data.WeaponStats.Current_Ammo_Charges);
  await page.keyboard.press("Control+z");
  const undone = await page.evaluate(() => window.SD.P.weapons.find((w) => w.name === "LargeMissileLauncher").data.WeaponStats.Current_Ammo_Charges);
  console.log(`fix: ${before} -> ${fixed}, undo -> ${undone}`);
  console.log(errors.length ? "console:\n  " + errors.join("\n  ") : "no console errors");
  await app.close();
  fs.rmSync(profile, { recursive: true, force: true });
  console.log("screenshots:", out);
})().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
