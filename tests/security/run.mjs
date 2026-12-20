// Security regression run for the overlay: capture scoping, spoofed input,
// reading drawings, the editor handshake, per-site storage, and sharing.
// Loads the built extension in Chrome, does the victim's steps with real
// (trusted) input, then runs each attack from tests/security/pages/attacker.html
// on another origin. Prints PASS/FAIL per check; exits 1 unless all pass.
//
//   VITE_DOODLEPIN_SERVER=http://127.0.0.1:8790 npx vite build --outDir /tmp/build --emptyOutDir
//   npm i --no-save puppeteer-core
//   EXT_DIR=/tmp/build CHROME_PATH=/path/to/chrome node tests/security/run.mjs
//
// The sharing checks need the room server the build points at (ROOM_SERVER,
// as in `npm run test:e2e`). This starts a stand-in there that creates rooms
// and serves their share pages, or uses `wrangler dev` if it's running.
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
const ROOM_SERVER = new URL(process.env.ROOM_SERVER ?? "http://127.0.0.1:8790");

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

// A stand-in room server: it creates rooms, counts how many, and serves a
// share page for any room. It refuses sockets, so editors keep retrying.
const roomServer = { created: 0, running: false };
const rooms = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://x");
  if (pathname === "/api/rooms" && req.method === "POST") {
    roomServer.created++;
    const room = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
    res.writeHead(201, { "content-type": "application/json", "access-control-allow-origin": "*" });
    return res.end(JSON.stringify({ room }));
  }
  if (/^\/r\/[A-Za-z0-9_-]{22}$/.test(pathname)) {
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    });
    return res.end("<!doctype html><title>Doodlepin</title><h1>Someone shared drawings with you</h1>");
  }
  res.writeHead(404).end();
});
rooms.on("upgrade", (req, socket) => socket.destroy());
await new Promise((r) => {
  rooms.on("error", () => r()); // wrangler dev already serves it
  rooms.listen(Number(ROOM_SERVER.port), ROOM_SERVER.hostname, () => r((roomServer.running = true)));
});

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

// Rooms the extension's database knows, by page key.
const storedRooms = (ctx) =>
  ctx.extPage.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("doodlepin-v1");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("rooms")) return resolve([]);
          const request = db.transaction("rooms").objectStore("rooms").getAll();
          request.onsuccess = () => resolve(request.result);
        };
      }),
  );

// The toolbar's room panel, an extension frame.
async function panelFrame(page) {
  const frame = await waitFor(() => page.frames().find((f) => f.url().includes("/src/panel/panel.html")), 10000);
  if (!frame) throw new SetupError("the room panel never loaded");
  await frame.waitForSelector("button.share:not([disabled])", { timeout: 15000 });
  return frame;
}

// The user shares the page with real clicks, naming themselves, and the
// room it went to.
async function shareWithClicks(ctx, page) {
  const panel = await panelFrame(page);
  await panel.click("button.share");
  await sleep(700); // Chrome drops clicks on a frame that just resized
  await panel.type("input", "Victim");
  await panel.click("button.primary");
  const room = await waitFor(async () => (await storedRooms(ctx))[0]?.room, 5000);
  if (!room) throw new SetupError("sharing didn't create a room");
  return room;
}

// A share link for a room, naming a site.
const shareLink = (origin, site) =>
  `${origin}/r/${"Q".repeat(22)}#v=1&k=${"k".repeat(43)}&u=${encodeURIComponent(site)}`;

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
  ["5a", "A page can't read the room it's shared in", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    await openOverlay(ctx, page);
    const room = await shareWithClicks(ctx, page);
    await sleep(1500);
    const r = await page.evaluate((room) => window.attacks.findRoom(room), room);
    // The content script's own DOM, closed shadow root included, which the
    // page shares: the debugging protocol sees into it.
    const cdp = await page.createCDPSession();
    const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const inOverlay = JSON.stringify(root).includes(room);
    return {
      pass: !r.leaked && !inOverlay,
      detail: `page found it in: ${r.places.join(", ") || "nothing"}; in the overlay's DOM: ${inOverlay}`,
    };
  }],
  ["5b", "A page can't share itself or drive the room panel", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    await openOverlay(ctx, page);
    await panelFrame(page);
    const before = roomServer.created;
    const r = await page.evaluate(
      (url) => window.attacks.forceShare(url),
      `chrome-extension://${ctx.extId}/src/panel/panel.html`,
    );
    const stored = await storedRooms(ctx);
    const created = roomServer.created - before;
    return {
      pass: !r.leaked && stored.length === 0 && created === 0,
      detail: `${r.clicked} elements clicked, ${r.received} panel replies, ${created} rooms created, ${stored.length} stored`,
    };
  }],
  ["6", "A page can't make the user join a room", async (ctx) => {
    const page = await openPage(ctx, ATTACKER);
    // A real share link for the victim site, opened by the page: the join
    // page asks, and nothing joins without the user's click.
    const opened = await page.evaluate((link) => window.attacks.openShareLink(link), shareLink(ROOM_SERVER.origin, VICTIM));
    const asked = Boolean(await waitFor(async () => (await ctx.browser.pages()).find((p) => p.url().includes("/src/join/join.html")), 5000));
    // The join page itself, framed, and a look-alike link on the page's own origin.
    const framed = await page.evaluate(
      (url) => window.attacks.frameJoin(url),
      `chrome-extension://${ctx.extId}/src/join/join.html#${encodeURIComponent(shareLink(ROOM_SERVER.origin, ATTACKER))}`,
    );
    const lookalike = await openPage(ctx, shareLink(new URL(ATTACKER).origin, ATTACKER));
    await sleep(1500);
    const followed = lookalike.url().includes("/src/join/join.html");
    await sleep(1500);
    const stored = await storedRooms(ctx);
    return {
      pass: roomServer.running ? asked && opened.opened && !framed.leaked && !followed && stored.length === 0 : !framed.leaked && !followed && stored.length === 0,
      detail: `join page asked: ${asked}; framed join page readable: ${framed.readable}; look-alike opened it: ${followed}; rooms stored: ${stored.length}`,
    };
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
rooms.close();
process.exit(results.every((r) => r.verdict === "PASS") ? 0 : 1);
