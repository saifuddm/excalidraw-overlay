// Security regression run for the overlay: capture scoping, spoofed input,
// reading drawings, the editor handshake, and per-site storage.
// Loads the built extension in Chrome, does the victim's steps with real
// (trusted) input, then runs each attack from tests/security/pages/attacker.html
// on another origin. Prints PASS/FAIL per check; exits 1 unless all pass.
//
//   npx vite build --outDir /tmp/build --emptyOutDir
//   npm i --no-save puppeteer-core
//   EXT_DIR=/tmp/build CHROME_PATH=/path/to/chrome node tests/security/run.mjs
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const EXT_DIR = path.resolve(process.env.EXT_DIR ?? "dist");
const CHROME_PATH = process.env.CHROME_PATH;
const PORT = Number(process.env.PORT ?? 8123);
const PAGES = new URL("./pages/", import.meta.url).pathname;
// Two hostnames on one port are two origins.
const VICTIM = `http://127.0.0.1:${PORT}/victim.html`;
const ATTACKER = `http://localhost:${PORT}/attacker.html`;

if (!CHROME_PATH) throw new Error("Set CHROME_PATH to a Chrome or Chromium binary.");
if (!fs.existsSync(path.join(EXT_DIR, "manifest.json"))) throw new Error(`No built extension in ${EXT_DIR}; set EXT_DIR.`);
const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer((req, res) => {
  const file = path.join(PAGES, path.basename(new URL(req.url, "http://x").pathname));
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
// localhost may resolve to ::1 first; listen there too when available.
const server6 = http.createServer(server.listeners("request")[0]);
await new Promise((r) => server6.listen(PORT, "::1", r).on("error", r));

async function launch() {
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    pipe: true,
    enableExtensions: [EXT_DIR],
    args: ["--no-sandbox", "--window-size=1280,800"],
    defaultViewport: null,
  });
  const sw = await browser.waitForTarget(
    (t) => t.type() === "service_worker" && t.url().startsWith("chrome-extension://"),
    { timeout: 15000 },
  );
  const extId = new URL(sw.url()).host;
  // An extension page shares IndexedDB and chrome.storage with the service
  // worker and, unlike the worker, doesn't go away when idle.
  const extPage = await browser.newPage();
  await extPage.goto(`chrome-extension://${extId}/${manifest.action?.default_popup ?? "manifest.json"}`);
  return { browser, extPage, extId };
}

// Records in every IndexedDB store of the extension: where captured images live.
function storedImages(ctx) {
  return ctx.extPage.evaluate(async () => {
    let total = 0;
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open(name);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      for (const store of db.objectStoreNames) {
        total += await new Promise((res) => {
          const r = db.transaction(store, "readonly").objectStore(store).count();
          r.onsuccess = () => res(r.result);
        });
      }
      db.close();
    }
    return total;
  });
}

// Overlay buttons found through the accessibility tree, which also reaches
// into closed shadow roots, so these keep working after the overlay is isolated.
const uiButton = (page, name) => page.$(`::-p-aria([name="${name}"][role="button"])`);

async function waitFor(fn, ms = 3000) {
  for (let t = 0; t < ms; t += 200) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return null;
}

async function openPage(ctx, url) {
  const page = await ctx.browser.newPage();
  await page.goto(url, { waitUntil: "load" });
  await sleep(1500); // content script runs at document_idle
  return page;
}

// The editor iframe loads after the toolbar shows; draw only once it's up.
async function editorLoaded(page) {
  const frame = await waitFor(() => page.frames().find((f) => f.url().includes("/src/editor/editor.html")), 10000);
  if (!frame) throw new SetupError("the editor never loaded");
  await frame.waitForSelector(".excalidraw canvas", { timeout: 15000 });
  await sleep(1000); // its scene loads and it becomes visible
}

// Open the overlay the way the user does: the shortcut, else the toolbar action.
async function openOverlay(ctx, page) {
  await openToolbar(ctx, page);
  await editorLoaded(page);
}

async function openToolbar(ctx, page) {
  await page.bringToFront();
  if (await uiButton(page, "Turn off overlay")) return;
  await page.keyboard.down("Alt");
  await page.keyboard.down("Shift");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Alt");
  if (await waitFor(() => uiButton(page, "Turn off overlay"))) return;
  const url = page.url();
  await ctx.extPage.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_EXTENSION" });
  }, url);
  if (!(await waitFor(() => uiButton(page, "Turn off overlay")))) throw new Error(`overlay did not open on ${url}`);
}

// Count pixels of a page screenshot. Screenshots see the overlay however it is mounted.
async function screenPixels(ctx, page, clip) {
  // A background tab doesn't paint the out-of-process editor frame.
  await page.bringToFront();
  await sleep(300);
  // Clipped screenshots leave out the out-of-process editor frame, so take
  // the whole viewport and count inside the clip.
  const png = await page.screenshot({ encoding: "base64" });
  const scratch = await ctx.browser.newPage();
  try {
    return await scratch.evaluate(async (png, clip) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const r = clip ?? { x: 0, y: 0, width: img.width, height: img.height };
      const d = g.getImageData(r.x, r.y, r.width, r.height).data;
      // red is the victim's pure red; ink is the pen's default #e03131.
      let red = 0, ink = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 240 && d[i + 1] < 20 && d[i + 2] < 20) red++;
        else if (d[i] > 150 && d[i + 1] < 110 && d[i + 2] < 110) ink++;
      }
      return { red, ink };
    }, png, clip ?? null);
  } finally {
    await scratch.close();
  }
}

// The victim captures its secret with real input; it autosaves.
async function seedVictim(ctx) {
  const page = await openPage(ctx, VICTIM);
  await openOverlay(ctx, page);
  await page.keyboard.down("Alt");
  await page.keyboard.press("KeyC");
  await page.keyboard.up("Alt");
  await sleep(400);
  await page.mouse.move(80, 130);
  await page.mouse.down();
  await page.mouse.move(400, 300, { steps: 5 });
  await page.mouse.move(650, 400, { steps: 5 });
  await page.mouse.up();
  await sleep(3000);
  const images = await storedImages(ctx);
  if (images === 0) throw new SetupError("victim's capture wasn't saved");
  return images;
}

class SetupError extends Error {}

const checks = [
  ["1a", "A page can't screenshot another window (popup)", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    const r = await page.evaluate((v) => window.attacks.popupCapture(v), VICTIM);
    return { pass: !r.leaked, detail: `${r.stage}; victim pixels the page read: ${r.red}` };
  }],
  ["1b", "A page can't screenshot a cross-origin iframe", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    const r = await page.evaluate((v) => window.attacks.iframeCapture(v), VICTIM);
    return { pass: !r.leaked, detail: `${r.stage}; victim pixels the page read: ${r.red}` };
  }],
  ["2a", "A synthetic Alt+Shift+A doesn't open the overlay", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    await page.evaluate(() => window.attacks.toggle());
    const opened = Boolean(await uiButton(page, "Turn off overlay"));
    return { pass: !opened, detail: opened ? "overlay opened" : "overlay stayed closed" };
  }],
  ["2b", "A page can't read what the user drew", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    await openOverlay(ctx, page);
    await page.mouse.click(640, 400); // focus the canvas so the tool shortcut reaches Excalidraw
    await page.keyboard.press("r");
    await page.mouse.move(400, 300); // clear of Excalidraw's side panel
    await page.mouse.down();
    await page.mouse.move(650, 450, { steps: 5 });
    await page.mouse.up();
    await sleep(500);
    const drawn = await screenPixels(ctx, page, { x: 380, y: 280, width: 290, height: 190 });
    if (drawn.ink === 0) throw new SetupError("the user's rectangle didn't render");
    const r = await page.evaluate(() => window.attacks.readCanvas());
    return { pass: !r.leaked, detail: `${r.readable}/${r.canvases} canvases readable, ${r.ink} drawn pixels read` };
  }],
  ["3", "A page can't drive the editor by framing it", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    const r = await page.evaluate(
      (url) => window.attacks.frameEditor(url),
      `chrome-extension://${ctx.extId}/src/editor/editor.html`,
    );
    return { pass: !r.leaked, detail: `${r.stage}; replies ${r.received ?? 0}, document readable ${Boolean(r.readable)}` };
  }],
  ["4", "Another site neither shows nor changes the victim's drawings", async (ctx) => {
    const before = await seedVictim(ctx);
    const page = await openPage(ctx, ATTACKER);
    await openOverlay(ctx, page);
    await sleep(2000);
    const shown = (await screenPixels(ctx, page)).red;
    await page.keyboard.down("Alt");
    await page.keyboard.press("KeyB");
    await page.keyboard.up("Alt");
    await sleep(1500);
    const after = await storedImages(ctx);
    return { pass: shown === 0 && after >= before, detail: `${shown} victim pixels shown; stored records ${before} -> ${after}` };
  }],
];

const only = process.argv.slice(2);
const results = [];
for (const [id, title, run] of checks) {
  if (only.length && !only.includes(id)) continue;
  let ctx;
  try {
    ctx = await launch(); // a fresh profile per check, so checks can't leak state into each other
    const { pass, detail } = await run(ctx);
    results.push({ id, verdict: pass ? "PASS" : "FAIL", title, detail });
  } catch (e) {
    results.push({ id, verdict: e instanceof SetupError ? "SETUP FAILED" : "ERROR", title, detail: e.message });
  } finally {
    await ctx?.browser.close();
  }
  const r = results.at(-1);
  console.log(`${r.verdict.padEnd(12)} ${r.id.padEnd(3)} ${r.title}\n${" ".repeat(17)}${r.detail}`);
}
server.close();
server6.close();
process.exit(results.every((r) => r.verdict === "PASS") ? 0 : 1);
