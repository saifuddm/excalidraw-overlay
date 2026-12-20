import type { Page } from "@playwright/test";
import { PNG } from "pngjs";
import * as Y from "yjs";
import { ClientMessage, ServerMessage } from "../../server/src/protocol";
import {
  annotated,
  annotationCount,
  annotations,
  clickToolbar,
  createRoom,
  drag,
  drawRect,
  expect,
  inkPixels,
  inkRow,
  openOverlay,
  overlayReady,
  panelFrame,
  rectOf,
  ROOM_SERVER,
  shareIn,
  sleep,
  storedPage,
  switchMode,
  test,
} from "./fixtures";

// #target is centred, so it sits elsewhere at each width.
const PAGE = "/page.html?center";

/** Opens the page in a fresh profile and puts it in the room. */
async function join(person: (name: string, width: number) => Promise<Page>, name: string, width: number, url: string, room: string) {
  const page = await person(name, width);
  await page.goto(url);
  await overlayReady(page);
  await shareIn(page, room);
  return page;
}

/** Turns on Annotate from Browse or off, after focusing the page. */
async function annotate(page: Page) {
  await page.mouse.click(5, 700);
  await switchMode(page, "annotate");
}

/**
 * Joins a room as a bare editor, with no browser: the updates the room
 * replays, and a way to send more.
 */
async function bareEditor(room: string) {
  const ws = new WebSocket(`${ROOM_SERVER.replace(/^http/, "ws")}/api/rooms/${room}/ws`);
  ws.binaryType = "arraybuffer";
  const replayed: Uint8Array[] = [];
  await new Promise<void>((resolve, reject) => {
    ws.onmessage = ({ data }) => {
      const bytes = new Uint8Array(data as ArrayBuffer);
      if (bytes[0] === ServerMessage.Update) replayed.push(bytes.slice(5));
      if (bytes[0] === ServerMessage.Synced) resolve();
    };
    ws.onclose = ({ code }) => reject(new Error(`room closed: ${code}`));
  });
  return {
    replayed,
    send: (update: Uint8Array) => ws.send(new Uint8Array([ClientMessage.Update, ...update])),
    close: () => ws.close(),
  };
}

/** What a new editor would get from the room: how many updates, and the document they make. */
async function replay(room: string) {
  const editor = await bareEditor(room);
  editor.close();
  const doc = new Y.Doc();
  for (const update of editor.replayed) Y.applyUpdate(doc, update);
  return { updates: editor.replayed.length, elements: doc.getMap("elements").size, noise: doc.getMap("noise").size };
}

/** Green pixels in the largest Browse-layer annotation's box. */
async function greenInAnnotations(page: Page) {
  let most = 0;
  for (const box of await annotations(page)) {
    if (box.visible) most = Math.max(most, await inkPixels(page, box.left, box.top, box.right, box.bottom, "green"));
  }
  return most;
}

test("two people at different widths see each other's drawings on the same elements", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await join(person, "alice", 1280, url, room);
  const bob = await join(person, "bob", 1000, url, room);
  expect((await rectOf(alice, "#target")).left).not.toBe((await rectOf(bob, "#target")).left);

  // Bob has the overlay off; Alice's first drawing turns it on for him.
  await openOverlay(alice);
  const target = await rectOf(alice, "#target");
  await drawRect(alice, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  await switchMode(alice, "browse");
  await expect.poll(() => annotationCount(bob), { message: "Bob sees Alice's drawing" }).toBe(1);
  expect(await annotated(bob, "#target"), "on the same element").toBe(true);
  const bobTarget = await rectOf(bob, "#target");
  expect(await inkPixels(bob, bobTarget.left + 20, bobTarget.top + 15, bobTarget.left + 40, bobTarget.bottom - 15)).toBeGreaterThan(20);

  await annotate(bob);
  const kid = await rectOf(bob, "#flexkid");
  await drawRect(bob, kid.left + 20, kid.top + 10, kid.right - 20, kid.bottom - 10);
  await switchMode(bob, "browse");
  await expect.poll(() => annotationCount(alice), { message: "Alice sees Bob's drawing" }).toBe(2);
  expect(await annotated(alice, "#flexkid")).toBe(true);

  // Each stores the other's drawing too, not only its own.
  for (const page of [alice, bob]) {
    await expect.poll(async () => (await storedPage(page.context(), url))?.count).toBe(2);
  }
});

test("images reach the other side and a late joiner, and a reload keeps everything", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await join(person, "alice", 1280, url, room);
  const bob = await join(person, "bob", 1000, url, room);

  await openOverlay(alice);
  const target = await rectOf(alice, "#target");
  await drawRect(alice, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  // Only Alice's page is green, so green elsewhere is her captured image.
  await alice.evaluate(() => (document.body.style.background = "#22dd33"));
  await alice.keyboard.press("Alt+C");
  await sleep(300);
  await drag(alice, 700, 300, 900, 420);
  await sleep(1500);
  await switchMode(alice, "browse");

  await expect.poll(() => annotationCount(bob)).toBe(2);
  await expect.poll(() => greenInAnnotations(bob), { message: "Bob sees the image" }).toBeGreaterThan(2000);

  const carol = await join(person, "carol", 900, url, room);
  await expect.poll(() => annotationCount(carol), { message: "Carol gets everything" }).toBe(2);
  expect(await annotated(carol, "#target")).toBe(true);
  await expect.poll(() => greenInAnnotations(carol), { message: "Carol sees the image" }).toBeGreaterThan(2000);
  // The image is stored with the drawing that uses it.
  await expect.poll(async () => (await storedPage(carol.context(), url))?.files.length).toBe(1);

  await bob.reload();
  await overlayReady(bob);
  await expect.poll(() => annotationCount(bob)).toBe(2);
  expect(await annotated(bob, "#target")).toBe(true);
  await expect.poll(() => greenInAnnotations(bob)).toBeGreaterThan(2000);
});

test("a change from the room doesn't break a drag in progress", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await join(person, "alice", 1280, url, room);
  const bob = await join(person, "bob", 1000, url, room);

  await openOverlay(alice);
  let target = await rectOf(alice, "#target");
  await drawRect(alice, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  await expect.poll(() => annotationCount(bob)).toBe(1);
  await annotate(bob);

  // Alice grabs the rectangle's left edge and drags it 40px right, holding on.
  await alice.keyboard.press("v");
  const y = target.top + 60;
  await alice.mouse.move(target.left + 30, y);
  await alice.mouse.down();
  await alice.mouse.move(target.left + 50, y, { steps: 5 });
  await alice.mouse.move(target.left + 70, y, { steps: 5 });
  // The hand-drawn edge wobbles a few pixels either way.
  const leftEdge = (page: Page, x: number) => inkPixels(page, x - 8, target.top + 35, x + 8, target.bottom - 35);
  await expect.poll(() => leftEdge(alice, target.left + 70), { message: "the edge follows Alice's pointer" }).toBeGreaterThan(20);

  // Meanwhile Bob drags it 200px down.
  const bobTarget = await rectOf(bob, "#target");
  await bob.keyboard.press("v");
  await drag(bob, bobTarget.left + 30, bobTarget.top + 60, bobTarget.left + 30, bobTarget.top + 260);
  await sleep(1500);
  expect(await leftEdge(alice, target.left + 70), "Bob's move didn't take the drawing from Alice").toBeGreaterThan(20);
  expect(
    await inkPixels(alice, target.left + 22, target.top + 225, target.left + 38, target.bottom + 165),
    "nor show it where Bob put it",
  ).toBe(0);

  // Alice drops it 60px right of where it started. Hers is the later edit.
  await alice.mouse.move(target.left + 90, y, { steps: 5 });
  await alice.mouse.up();
  await sleep(1000);
  await switchMode(alice, "browse");
  await bob.mouse.click(5, 700);
  await switchMode(bob, "browse");
  for (const page of [alice, bob]) {
    target = await rectOf(page, "#target");
    await expect
      .poll(() => inkPixels(page, target.left + 82, target.top + 35, target.left + 98, target.bottom - 35), {
        message: "both show it where Alice dropped it",
      })
      .toBeGreaterThan(20);
    expect(await annotated(page, "#target")).toBe(true);
  }
});

test("compacting the room never drops an update, and leaves it small", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await join(person, "alice", 1280, url, room);
  await openOverlay(alice);
  const target = await rectOf(alice, "#target");
  await drawRect(alice, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  await expect.poll(async () => (await replay(room)).elements).toBe(1);

  // Someone else sends more updates than it takes to compact, while Alice,
  // whose drawing the room stored before them, is connected.
  const other = await bareEditor(room);
  const doc = new Y.Doc();
  doc.on("update", (update: Uint8Array) => other.send(update));
  for (let i = 0; i < 70; i++) doc.getMap("noise").set(String(i), i);
  await expect.poll(async () => (await replay(room)).noise).toBe(70);
  other.close();
  await sleep(1000);
  expect(await replay(room), "Alice's drawing is still in the room").toMatchObject({ elements: 1, noise: 70 });

  // Rejoining replays over 64 updates, so Alice compacts them.
  await alice.reload();
  await overlayReady(alice);
  await expect.poll(async () => (await replay(room)).updates, { message: "the room compacted" }).toBeLessThan(5);
  expect(await replay(room)).toMatchObject({ elements: 1, noise: 70 });
  await expect.poll(() => annotationCount(alice)).toBe(1);
});

test("an image deleted and restored in the room is stored again on the other side", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await join(person, "alice", 1280, url, room);
  const bob = await join(person, "bob", 1000, url, room);
  const stored = async () => {
    const page = await storedPage(bob.context(), url);
    return [page?.count, page?.files.length];
  };

  await openOverlay(alice);
  await alice.evaluate(() => (document.body.style.background = "#22dd33"));
  await alice.keyboard.press("Alt+C");
  await sleep(300);
  await drag(alice, 700, 300, 900, 420);
  await sleep(1500);
  await expect.poll(stored).toEqual([1, 1]);

  // The capture is still selected. Deleting it lets Bob's storage drop the image.
  await alice.keyboard.press("Delete");
  await expect.poll(stored).toEqual([0, 0]);
  await alice.keyboard.press("ControlOrMeta+z");
  await expect.poll(stored, { message: "Bob stores the image again with the drawing" }).toEqual([1, 1]);

  await bob.reload();
  await overlayReady(bob);
  await expect.poll(() => greenInAnnotations(bob)).toBeGreaterThan(2000);
});

test("a page too big to share stops sharing, and sends nothing after", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await person("alice", 1280);
  await alice.goto(url);
  await overlayReady(alice);
  // Stored before sharing: a document over the room's 4 MiB limit.
  const doc = new Y.Doc();
  doc.getMap("noise").set("big", "x".repeat(5 * 1024 * 1024));
  const worker = alice.context().serviceWorkers()[0] ?? (await alice.context().waitForEvent("serviceworker"));
  await worker.evaluate(
    ({ url, update }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("doodlepin-v1");
        open.onsuccess = () => {
          const tx = open.result.transaction("updates", "readwrite");
          tx.objectStore("updates").put({ url, id: crypto.randomUUID(), update: Uint8Array.from(update) });
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { url, update: Array.from(Y.encodeStateAsUpdate(doc)) },
  );
  await shareIn(alice, room);

  // The notice opens the toolbar, whose room panel says why it stopped.
  const panel = await panelFrame(alice);
  await expect(panel.locator(".popover"), "says it stopped").toContainText("too big to share");
  await alice.mouse.click(5, 700);
  await switchMode(alice, "annotate");
  const target = await rectOf(alice, "#target");
  await drawRect(alice, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  await sleep(1500);
  expect(await replay(room), "the room got nothing, not even the new drawing").toMatchObject({ updates: 0 });
});

test("after a reconnect, the catch-up goes out before anything queued for the old socket", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await join(person, "alice", 1280, url, room);
  const editor = await openOverlay(alice);
  // Records the socket, holds the first image upload, and can keep the
  // editor offline.
  await editor.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, data) {
      w.socket = this;
      return send.call(this, data);
    };
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (init?.method !== "PUT" || w.release) return fetch(input, init);
      return new Promise((resolve) => (w.release = () => resolve(fetch(input, init))));
    };
    const Socket = WebSocket;
    window.WebSocket = class extends Socket {
      constructor(url: string | URL) {
        super(w.offline ? "ws://127.0.0.1:9/" : url);
      }
    };
  });
  const target = await rectOf(alice, "#target");
  await drawRect(alice, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  await expect.poll(async () => (await replay(room)).elements).toBe(1);

  // A capture waits on its upload when the connection drops.
  await alice.keyboard.press("Alt+C");
  await sleep(300);
  await drag(alice, 700, 300, 900, 420);
  await sleep(1500);
  await editor.evaluate(() => {
    const w = window as unknown as { offline: boolean; socket: WebSocket };
    w.offline = true;
    w.socket.close();
  });
  // An edit while offline.
  await drawRect(alice, 400, 560, 520, 620);
  await editor.evaluate(() => ((window as unknown as { offline: boolean }).offline = false));
  // Reconnected and caught up, its own image upload not held.
  await expect.poll(async () => (await replay(room)).elements, { timeout: 15_000 }).toBe(4);
  await editor.evaluate(() => (window as unknown as { release: () => void }).release());
  await sleep(1500);

  const { replayed } = await bareEditor(room);
  expect(replayed.length, "the first drawing, then one catch-up").toBe(2);
  const doc = new Y.Doc();
  for (const update of replayed) Y.applyUpdate(doc, update);
  expect(doc.getMap("elements").size).toBe(4);
  expect(doc.store.pendingStructs, "nothing waits on a missing update").toBeNull();
});

test("an .ico image from the room syncs", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  // Another editor adds an image element whose file is an icon.
  const png = new PNG({ width: 16, height: 16 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([34, 221, 51, 255], i);
  const image = PNG.sync.write(png);
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(16, 6);
  header.writeUInt8(16, 7);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(image.length, 14);
  header.writeUInt32LE(22, 18);
  const dataURL = `data:image/x-icon;base64,${Buffer.concat([header, image]).toString("base64")}`;
  const put = await fetch(`${ROOM_SERVER}/api/rooms/${room}/images/icon`, { method: "PUT", body: dataURL });
  expect(put.status).toBe(201);
  const other = await bareEditor(room);
  const doc = new Y.Doc();
  doc.on("update", (update: Uint8Array) => other.send(update));
  doc.transact(() => {
    doc.getMap("annotations").set("icon-unit", { anchor: null, x: 600, y: 300 });
    doc.getMap("elements").set("icon-element", {
      annotation: "icon-unit",
      id: "icon-element",
      type: "image",
      fileId: "icon",
      status: "saved",
      x: 0,
      y: 0,
      width: 64,
      height: 64,
      angle: 0,
      index: "a0",
    });
  });
  await expect.poll(async () => (await replay(room)).elements).toBe(1);
  other.close();

  const bob = await join(person, "bob", 1000, url, room);
  await expect.poll(() => annotationCount(bob), { message: "Bob gets it" }).toBe(1);
  await expect.poll(async () => (await storedPage(bob.context(), url))?.files).toEqual(["icon"]);
  await expect.poll(() => greenInAnnotations(bob)).toBeGreaterThan(500);
});

test("undoing an erase doesn't take back a drawing that arrived during it", async ({ person, origin }) => {
  const room = await createRoom();
  const url = `${origin}${PAGE}`;
  const alice = await join(person, "alice", 1280, url, room);
  const bob = await join(person, "bob", 1000, url, room);
  const rectangles = async () => {
    const editor = await bareEditor(room);
    editor.close();
    const doc = new Y.Doc();
    for (const update of editor.replayed) Y.applyUpdate(doc, update);
    return [...doc.getMap<{ type: string }>("elements").values()].map((element) => element.type).sort();
  };

  const editor = await openOverlay(alice);
  const y = 670;
  await alice.keyboard.press("p");
  await drag(alice, 380, y, 820, y);
  await sleep(800);
  await expect.poll(rectangles).toEqual(["freedraw"]);
  await annotate(bob);

  // Alice holds an erase across the stroke while Bob draws.
  await clickToolbar(alice, "Eraser");
  await expect.poll(() => editor.evaluate(() => document.body.classList.contains("partial-eraser"))).toBe(true);
  await alice.mouse.move(600, y - 40);
  await alice.mouse.down();
  await alice.mouse.move(600, y + 40, { steps: 5 });
  await drawRect(bob, 100, 150, 250, 220);
  // The cut may be saved before the erase ends, once it has anchors.
  await expect.poll(rectangles).toContain("rectangle");
  await sleep(1000);
  await alice.mouse.up();
  await expect.poll(rectangles, { message: "the cut and Bob's rectangle" }).toEqual(["freedraw", "freedraw", "rectangle"]);
  expect(await inkRow(alice, 120, 230, 150), "Alice sees Bob's rectangle").toBeGreaterThan(20);

  await clickToolbar(alice, "Undo");
  await sleep(1000);
  expect(await inkRow(alice, 592, 608, y), "undo restores the cut").toBeGreaterThan(10);
  expect(await inkRow(alice, 120, 230, 150), "and leaves Bob's rectangle").toBeGreaterThan(20);
  await expect.poll(rectangles).toEqual(["freedraw", "rectangle"]);
});
