import { test as base, chromium, type BrowserContext, type CDPSession, type Frame, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import * as Y from "yjs";

const EXT_DIR = path.resolve(process.env.EXT_DIR ?? "release/chrome");
const PAGES = path.join(import.meta.dirname, "pages");

/**
 * The local room server playwright.config.ts starts. `npm run test:e2e`
 * builds the extension against it.
 */
export const ROOM_SERVER = "http://127.0.0.1:8790";

export { expect } from "@playwright/test";

/** A fresh Chromium profile with the extension loaded. */
function launchProfile(dir: string, width = 1280) {
  if (!fs.existsSync(path.join(EXT_DIR, "manifest.json"))) {
    throw new Error(`No built extension in ${EXT_DIR}. Run npm run build:chrome or set EXT_DIR.`);
  }
  return chromium.launchPersistentContext(dir, {
    // Chromium's new headless mode; the headless shell can't load extensions.
    channel: "chromium",
    viewport: { width, height: 720 },
    args: [`--disable-extensions-except=${EXT_DIR}`, `--load-extension=${EXT_DIR}`],
  });
}

/**
 * `origin` serves tests/e2e/pages. `context` is a fresh Chromium profile with
 * the extension loaded, since Playwright can only load extensions into a
 * persistent context. `person` opens another profile, as another person
 * would, with a window this wide, and returns its tab.
 */
export const test = base.extend<
  { context: BrowserContext; page: Page; person: (name: string, width: number) => Promise<Page> },
  { origin: string }
>({
  origin: [
    async ({}, use) => {
      const server = http.createServer((req, res) => {
        const file = path.join(PAGES, path.basename(new URL(req.url!, "http://x").pathname));
        if (!fs.existsSync(file)) return void res.writeHead(404).end();
        res.writeHead(200, { "content-type": "text/html" }).end(fs.readFileSync(file));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      server.close();
    },
    { scope: "worker" },
  ],
  context: async ({}, use, testInfo) => {
    const context = await launchProfile(testInfo.outputPath("profile"));
    await use(context);
    await context.close();
  },
  page: async ({ context }, use, testInfo) => {
    const page = context.pages()[0] ?? (await context.newPage());
    await use(page);
    if (testInfo.status !== testInfo.expectedStatus && !page.isClosed()) {
      await testInfo.attach("failure", { body: await page.screenshot(), contentType: "image/png" });
    }
  },
  person: async ({}, use, testInfo) => {
    const people = new Map<string, Page>();
    await use(async (name, width) => {
      const context = await launchProfile(testInfo.outputPath(name), width);
      const page = context.pages()[0] ?? (await context.newPage());
      people.set(name, page);
      return page;
    });
    for (const [name, page] of people) {
      if (testInfo.status !== testInfo.expectedStatus && !page.isClosed()) {
        await testInfo.attach(`failure-${name}`, { body: await page.screenshot(), contentType: "image/png" });
      }
      await page.context().close();
    }
  },
});

/** A new room on the local room server. */
export async function createRoom(): Promise<string> {
  const response = await fetch(`${ROOM_SERVER}/api/rooms`, { method: "POST" });
  if (response.status !== 201) throw new Error(`Couldn't create a room: ${response.status}`);
  return ((await response.json()) as { room: string }).room;
}

/**
 * Puts a page in a room in the extension's storage, as sharing does.
 * Opening a page made the extension create its database.
 */
export async function putRoom(context: BrowserContext, url: string, room: string) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const created = () =>
    worker.evaluate(async () =>
      (await indexedDB.databases()).some((db) => db.name === "doodlepin-v1" && db.version === 2),
    );
  for (let i = 0; !(await created()); i++) {
    if (i > 50) throw new Error("the extension never created its database");
    await sleep(100);
  }
  await worker.evaluate(
    ({ url, room }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("doodlepin-v1");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("rooms", "readwrite");
          // The key only goes in share links for now.
          tx.objectStore("rooms").put({ url, room, key: "k".repeat(43) });
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { url, room },
  );
}

/** Puts the tab's page in a room, then reloads it. */
export async function shareIn(page: Page, room: string) {
  await putRoom(page.context(), page.url(), room);
  await page.reload();
  await overlayReady(page);
}

/** Sets values in the extension's chrome.storage.local, such as the toolbar's place or the user's name. */
export async function setStorage(context: BrowserContext, items: Record<string, unknown>) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(
    (items) =>
      (globalThis as unknown as { chrome: { storage: { local: { set(items: object): Promise<void> } } } }).chrome.storage.local.set(items),
    items,
  );
}

/** The page's entry in the extension's rooms store, read from the service worker. */
export async function roomEntry(context: BrowserContext, url: string) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return worker.evaluate(
    (url) =>
      new Promise<{ room: string; key: string } | null>((resolve, reject) => {
        const open = indexedDB.open("doodlepin-v1");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const request = open.result.transaction("rooms").objectStore("rooms").get(url);
          request.onsuccess = () => {
            open.result.close();
            resolve(request.result ? { room: request.result.room, key: request.result.key } : null);
          };
        };
      }),
    url,
  );
}

/** The toolbar's room panel frame, once it's connected and shows its Share button. */
export async function panelFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    const frame = page.frames().find((f) => f.url().includes("src/panel/panel.html"));
    if (frame) {
      await frame.waitForSelector("button.share:not([disabled])", { timeout: 15_000 });
      return frame;
    }
    await sleep(100);
  }
  throw new Error("room panel never loaded");
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const rectOf = (page: Page, selector: string): Promise<Box> =>
  page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }, selector);

/** Waits for the content script to add its host to the page. */
export async function overlayReady(page: Page) {
  await page.waitForFunction(() => document.getElementById("doodlepin-root"));
  await sleep(500);
}

/** The editor frame, once it has loaded Excalidraw. */
export async function editorFrame(page: Page): Promise<Frame> {
  for (let i = 0; i < 100; i++) {
    const frame = page.frames().find((f) => f.url().includes("src/editor/editor.html"));
    if (frame) {
      await frame.waitForSelector(".excalidraw canvas", { timeout: 15_000 });
      return frame;
    }
    await sleep(100);
  }
  throw new Error("editor iframe never loaded");
}

/** Waits until the editor has loaded the page's scene and is shown for input. */
export async function editorShown(page: Page): Promise<Frame> {
  const frame = await editorFrame(page);
  const element = await frame.frameElement();
  for (let i = 0; i < 100; i++) {
    if ((await element.evaluate((e) => getComputedStyle(e as Element).visibility)) === "visible") return frame;
    await sleep(100);
  }
  throw new Error("editor never became visible");
}

/** Focuses the page by clicking an empty spot, then turns the overlay on. */
export async function openOverlay(page: Page, at = { x: 900, y: 650 }) {
  await page.mouse.click(at.x, at.y);
  await page.keyboard.press("Alt+Shift+A");
  return editorShown(page);
}

/** Drags, holding still for hold ms before letting go. */
export async function drag(page: Page, x1: number, y1: number, x2: number, y2: number, hold = 0) {
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2, { steps: 5 });
  await page.mouse.move(x2, y2, { steps: 5 });
  await sleep(hold);
  await page.mouse.up();
}

/** Draws a rectangle from one corner to the other and lets it settle. */
export async function drawRect(page: Page, x1: number, y1: number, x2: number, y2: number) {
  await page.keyboard.press("r");
  await drag(page, x1, y1, x2, y2);
  await sleep(800);
}

/**
 * A page's stored record, read from the service worker: reloading a tab to
 * check would save its drawings again and hide what another tab did.
 */
export async function storedPage(context: BrowserContext, url: string) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const record = await worker.evaluate(
    (url) =>
      new Promise<{ count: number; updated: number; updates: number[][]; files: string[] } | undefined>(
        (resolve, reject) => {
          const open = indexedDB.open("doodlepin-v1");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction(["pages", "updates", "files"]);
            const page = tx.objectStore("pages").get(url);
            const updates = tx.objectStore("updates").getAll(IDBKeyRange.bound([url], [url, []]));
            const files = tx.objectStore("files").getAllKeys(IDBKeyRange.bound([url], [url, []]));
            tx.oncomplete = () =>
              resolve(
                page.result && {
                  ...page.result,
                  updates: updates.result.map((entry) => Array.from(entry.update as Uint8Array)),
                  files: files.result.map((key) => (key as string[])[1]),
                },
              );
          };
        },
      ),
    url,
  );
  if (!record) return undefined;
  const doc = new Y.Doc();
  for (const update of record.updates) Y.applyUpdate(doc, Uint8Array.from(update));
  return {
    count: record.count,
    updated: record.updated,
    // The stored images' ids.
    files: record.files,
    annotations: doc.getMap("annotations").toJSON() as Record<
      string,
      { anchor: { tag: string; exact: string; prefix: string; suffix: string; offset?: number; dx: number; dy: number } | null }
    >,
    elements: Object.values(doc.getMap("elements").toJSON()) as { annotation: string; x: number; y: number }[],
  };
}

/** Where a page's only annotation is stored: its anchor's offset to the top-left of its elements. */
export async function storedPlacement(context: BrowserContext, url: string) {
  const stored = await storedPage(context, url);
  const anchor = Object.values(stored?.annotations ?? {})[0]?.anchor;
  if (!stored || !anchor) return null;
  return {
    dx: Math.round(anchor.dx + Math.min(...stored.elements.map((element) => element.x))),
    dy: Math.round(anchor.dy + Math.min(...stored.elements.map((element) => element.y))),
  };
}

/** Switches mode with its shortcut and lets the editor and layer settle. */
export async function switchMode(page: Page, mode: "browse" | "annotate") {
  await page.keyboard.press(mode === "browse" ? "Alt+B" : "Alt+A");
  await sleep(800);
}

// Pixels of a pen color: red, the default, or blue. Green is no pen's, for
// telling captured images apart.
const INK = {
  red: (r: number, g: number, b: number) => r > 150 && g < 110 && b < 110,
  blue: (r: number, g: number, b: number) => b > 140 && r < 90 && g < 150,
  green: (r: number, g: number, b: number) => g > 180 && r < 90 && b < 110,
};

/** Stroke-coloured pixels in a rectangle of the viewport. */
export async function inkPixels(
  page: Page,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  ink: keyof typeof INK = "red",
) {
  const { width, height } = page.viewportSize()!;
  const left = Math.max(0, Math.round(x1));
  const top = Math.max(0, Math.round(y1));
  const right = Math.min(width, Math.round(x2));
  const bottom = Math.min(height, Math.round(y2));
  if (right <= left || bottom <= top) return 0;
  const png = PNG.sync.read(
    await page.screenshot({ clip: { x: left, y: top, width: right - left, height: bottom - top } }),
  );
  let count = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    if (INK[ink](png.data[i], png.data[i + 1], png.data[i + 2])) count++;
  }
  return count;
}

/** Stroke-coloured pixels in an 8px band around a horizontal line. */
export const inkRow = (page: Page, x1: number, x2: number, y: number, ink?: keyof typeof INK) =>
  inkPixels(page, x1, y - 4, x2, y + 4, ink);

// The Browse layer lives in a closed shadow root, which only the debugging
// protocol can see into.
const sessions = new WeakMap<Page, CDPSession>();

interface CdpNode {
  nodeId: number;
  nodeName: string;
  attributes?: string[];
  children?: CdpNode[];
  shadowRoots?: CdpNode[];
}

/** Every node in the page, shadow roots included, that matches. */
async function findNodes(page: Page, match: (node: CdpNode) => boolean) {
  let cdp = sessions.get(page);
  if (!cdp) {
    cdp = await page.context().newCDPSession(page);
    sessions.set(page, cdp);
  }
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const found: CdpNode[] = [];
  const walk = (node: CdpNode) => {
    if (match(node)) found.push(node);
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) walk(child);
  };
  walk(root as CdpNode);
  return { cdp, found };
}

/** Clicks the toolbar button with this label; the toolbar is in a closed shadow root too. */
export async function clickToolbar(page: Page, label: string) {
  // CDP lists attributes as name, value, name, value…
  const { cdp, found } = await findNodes(page, (node) =>
    (node.attributes ?? []).some((value, i, all) => i % 2 === 1 && all[i - 1] === "aria-label" && value === label),
  );
  for (const node of found) {
    // Excalidraw's own hidden buttons share some labels, and have no box.
    const box = await cdp.send("DOM.getBoxModel", { nodeId: node.nodeId }).catch(() => null);
    if (!box) continue;
    const [x1, y1, , , x3, y3] = box.model.border;
    await page.mouse.click((x1 + x3) / 2, (y1 + y3) / 2);
    await sleep(300);
    return;
  }
  throw new Error(`no toolbar button "${label}"`);
}

/**
 * The Browse layer's annotations: one canvas each, with its viewport box and
 * whether a pane clips it.
 */
export async function annotations(page: Page): Promise<(Box & { visible: boolean; clipped: boolean })[]> {
  // The layer replaces its canvases when it redraws, which can happen between
  // finding them and measuring them. Then the whole read starts over.
  for (let attempt = 0; ; attempt++) {
    const { cdp, found: canvases } = await findNodes(
      page,
      (node) => node.nodeName === "CANVAS" && Boolean(node.attributes?.includes("data-unit")),
    );
    const boxes = [];
    let stale = false;
    for (const node of canvases) {
      const style = node.attributes![node.attributes!.indexOf("style") + 1] ?? "";
      const clipped = style.includes("inset(");
      try {
        const { model } = await cdp.send("DOM.getBoxModel", { nodeId: node.nodeId });
        const [x1, y1, x2, , , y3] = model.border;
        boxes.push({ left: x1, top: y1, right: x2, bottom: y3, visible: true, clipped });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("Could not find node") && attempt < 5) {
          stale = true;
          break;
        }
        // A hidden canvas has no box.
        if (!message.includes("Could not compute box model")) throw error;
        boxes.push({ left: 0, top: 0, right: 0, bottom: 0, visible: false, clipped });
      }
    }
    if (!stale) return boxes;
  }
}

export const annotationCount = async (page: Page) => (await annotations(page)).length;

/** Whether a visible annotation overlaps an element. */
export async function annotated(page: Page, selector: string) {
  const r = await rectOf(page, selector);
  return (await annotations(page)).some(
    (b) => b.visible && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top,
  );
}
