import type { BrowserContext, Frame, Page } from "@playwright/test";
import { PNG } from "pngjs";
import * as Y from "yjs";
import { ServerMessage } from "../../server/src/protocol";
import {
  annotated,
  annotationCount,
  createRoom,
  drag,
  drawRect,
  editorFrame,
  expect,
  openOverlay,
  overlayReady,
  panelFrame,
  putRoom,
  rectOf,
  ROOM_SERVER,
  roomEntry,
  setStorage,
  shareIn,
  sleep,
  switchMode,
  test,
} from "./fixtures";

// #target is centred, so it sits elsewhere at each width.
const PAGE = "/page.html?center";

// Chrome drops clicks on a cross-origin frame for a moment after it moves or
// resizes, as the room panel does when its popover opens or changes.
const settle = () => sleep(600);

/** Shares the tab's page from the toolbar, naming the user, and returns the link the popover shows. */
async function share(page: Page, name: string) {
  const panel = await panelFrame(page);
  await panel.locator("button.share").click();
  await settle();
  await panel.getByPlaceholder("Shown next to your cursor").fill(name);
  await panel.getByRole("button", { name: "Create link" }).click();
  await expect(panel.locator(".link")).toHaveText(/^http/);
  await settle();
  return { panel, link: (await panel.locator(".link").textContent())! };
}

/** A share link for a room, as the toolbar makes them. */
const linkTo = (room: string, url: string) => `${ROOM_SERVER}/r/${room}#v=1&k=${"k".repeat(43)}&u=${encodeURIComponent(url)}`;

/** Saves a name, so Share shares at once. */
const named = (context: BrowserContext, name: string) =>
  setStorage(context, { "doodlepin-profile": { id: crypto.randomUUID(), name } });

interface Heard {
  id: string;
  name: string;
  cursor: { anchor: { exact: string } | null } | null;
}

/**
 * Listens in a room with a bare socket that sends nothing, and keeps the
 * presence frames it hears and the document its updates make.
 */
async function listen(room: string) {
  const ws = new WebSocket(`${ROOM_SERVER.replace(/^http/, "ws")}/api/rooms/${room}/ws`);
  ws.binaryType = "arraybuffer";
  const heard: Heard[] = [];
  const doc = new Y.Doc();
  await new Promise<void>((resolve, reject) => {
    ws.onmessage = ({ data }) => {
      const bytes = new Uint8Array(data as ArrayBuffer);
      if (bytes[0] === ServerMessage.Presence) heard.push(JSON.parse(new TextDecoder().decode(bytes.subarray(5))));
      if (bytes[0] === ServerMessage.Update) Y.applyUpdate(doc, bytes.slice(5));
      if (bytes[0] === ServerMessage.Synced) resolve();
    };
    ws.onclose = ({ code }) => reject(new Error(`room closed: ${code}`));
  });
  const quotes = () =>
    [...doc.getMap<{ anchor: { exact: string } | null }>("annotations").values()].map((frame) => frame.anchor?.exact);
  return { heard, elements: () => doc.getMap("elements").size, quotes, close: () => ws.close() };
}

/** The join page for a link, after the share page hands it over. */
async function openLink(page: Page, link: string) {
  await page.goto(link);
  await page.waitForURL(/src\/join\/join\.html/);
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText("");
}

/** A screenshot from the debugging protocol, which includes the out-of-process extension frames. */
async function capture(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  await cdp.detach();
  return Buffer.from(data, "base64");
}

/** Pixels within 40 of a color in a viewport rectangle. */
async function colorPixels(page: Page, color: string, box: { left: number; top: number; right: number; bottom: number }) {
  const [r, g, b] = color.match(/\d+/g)!.map(Number);
  const png = PNG.sync.read(await capture(page));
  let count = 0;
  for (let y = Math.max(0, Math.round(box.top)); y < Math.min(png.height, box.bottom); y++) {
    for (let x = Math.max(0, Math.round(box.left)); x < Math.min(png.width, box.right); x++) {
      const i = (y * png.width + x) * 4;
      if (Math.abs(png.data[i] - r) + Math.abs(png.data[i + 1] - g) + Math.abs(png.data[i + 2] - b) < 40) count++;
    }
  }
  return count;
}

/** The viewport box of the first character of #target's text. */
const firstChar = (page: Page) =>
  page.evaluate(() => {
    const range = document.createRange();
    const text = document.getElementById("target")!.firstChild!;
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const r = range.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  });

/** Someone's avatar color in a room panel. */
const avatarColor = (panel: Frame, name: string) =>
  panel.locator(`.avatar[title="${name}"]`).evaluate((element) => getComputedStyle(element).backgroundColor);

test("one person shares, another joins from the link at another width, and each sees the other's drawings and cursor", async ({
  person,
  origin,
}, testInfo) => {
  const url = `${origin}${PAGE}`;
  const alice = await person("alice", 1280);
  await alice.goto(url);
  await overlayReady(alice);
  await openOverlay(alice);
  await alice.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  const { panel: alicePanel, link } = await share(alice, "Alice");
  expect(link).toMatch(new RegExp(`^${ROOM_SERVER}/r/[A-Za-z0-9_-]{22}#v=1&k=[A-Za-z0-9_-]{43}&u=`));
  expect(new URL(link).hash, "the site is in the fragment, which the server never sees").toContain(encodeURIComponent(url));
  expect(await alice.evaluate(() => navigator.clipboard.readText()), "Share copies the link").toBe(link);
  await expect(alicePanel.getByRole("button", { name: "Copied" })).toBeVisible();
  await testInfo.attach("share-popover", { body: await capture(alice), contentType: "image/png" });

  const bob = await person("bob", 1000);
  await openLink(bob, link);
  await expect(bob.getByRole("heading", { level: 1 })).toHaveText("Join shared drawings?");
  await expect(bob.locator(".site strong"), "names the site").toHaveText(new URL(url).host);
  await bob.getByLabel("Your name").fill("Bob");
  await testInfo.attach("join-prompt", { body: await capture(bob), contentType: "image/png" });
  await bob.getByRole("button", { name: /^Join and open/ }).click();
  await bob.waitForURL(url);
  await overlayReady(bob);
  expect((await roomEntry(bob.context(), url))?.room).toBe(new URL(link).pathname.slice(3));

  // Alice sees Bob arrive.
  await expect(alicePanel.locator(".avatar[title='Bob']")).toBeVisible();

  // Both draw, each on an element that sits elsewhere at each width.
  const target = await rectOf(alice, "#target");
  await alice.mouse.click(target.left - 100, target.bottom + 200);
  await drawRect(alice, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  await expect.poll(() => annotationCount(bob), { message: "Bob sees Alice's drawing" }).toBe(1);
  expect(await annotated(bob, "#target"), "on the same element").toBe(true);
  await bob.mouse.click(5, 700);
  await switchMode(bob, "annotate");
  const kid = await rectOf(bob, "#flexkid");
  await drawRect(bob, kid.left + 20, kid.top + 10, kid.right - 20, kid.bottom - 10);
  await switchMode(alice, "browse");
  await expect.poll(() => annotationCount(alice), { message: "Alice sees Bob's drawing" }).toBe(2);
  expect(await annotated(alice, "#flexkid")).toBe(true);
  await switchMode(alice, "annotate");

  // Each points at the T of "Target box"; the other sees the cursor there in
  // their own layout, not at the same page coordinates. A click on blank
  // page first drops the selection, and its style panel.
  for (const page of [alice, bob]) await page.mouse.click(page.viewportSize()!.width - 60, 400);
  const bobPanel = await panelFrame(bob);
  for (const [from, to, name, toPanel] of [
    [alice, bob, "Alice", bobPanel],
    [bob, alice, "Bob", alicePanel],
  ] as const) {
    const color = await avatarColor(toPanel, name);
    const at = await firstChar(from);
    await from.mouse.move(at.left + 4, at.top + 4, { steps: 4 });
    const there = await firstChar(to);
    const near = { left: there.left - 4, top: there.top - 4, right: there.left + 90, bottom: there.top + 50 };
    await expect
      .poll(() => colorPixels(to, color, near), { message: `${name}'s cursor shows on the same character` })
      .toBeGreaterThan(150);
    const shift = at.left - there.left;
    expect(Math.abs(shift), "the windows lay #target out apart").toBeGreaterThan(100);
    expect(
      await colorPixels(to, color, { ...near, left: near.left + shift, right: near.right + shift }),
      "not at the page coordinates it has in the other window",
    ).toBeLessThan(20);
  }
  await testInfo.attach("cursors-alice", { body: await capture(alice), contentType: "image/png" });
  await testInfo.attach("cursors-bob", { body: await capture(bob), contentType: "image/png" });
});

test("joining asks first, says what it shares, and a no joins nothing", async ({ person, origin }) => {
  const url = `${origin}${PAGE}`;
  const room = await createRoom();
  const link = linkTo(room, url);
  const bob = await person("bob", 1000);
  await bob.goto(url);
  await overlayReady(bob);
  await openOverlay(bob);
  const target = await rectOf(bob, "#target");
  await drawRect(bob, target.left + 30, target.top + 25, target.right - 30, target.bottom - 25);
  await switchMode(bob, "browse");

  await openLink(bob, link);
  await expect(bob.locator(".warning"), "says Bob's drawing goes to the room").toContainText(
    "You have 1 drawing on this page",
  );
  await bob.getByRole("button", { name: "Don't join" }).click();
  await expect(bob.getByRole("heading", { level: 1 })).toHaveText("You didn't join");
  expect(await roomEntry(bob.context(), url), "nothing joined").toBeNull();

  // A page already in another room says that room's drawings come along.
  await bob.goto(url);
  await overlayReady(bob);
  await shareIn(bob, await createRoom());
  await openLink(bob, link);
  await expect(bob.locator(".warning").first()).toContainText("already shared in another room");
  await bob.getByLabel("Your name").fill("Bob");
  await bob.getByRole("button", { name: /^Join and open/ }).click();
  await bob.waitForURL(url);
  expect((await roomEntry(bob.context(), url))?.room).toBe(room);

  // Links Doodlepin can't use say why, and join nothing.
  for (const [href, heading] of [
    [`${ROOM_SERVER}/r/${"A".repeat(22)}#v=1&k=${"k".repeat(43)}&u=${encodeURIComponent(url)}`, "This link doesn't lead anywhere"],
    [`${ROOM_SERVER}/r/${room}#v=2&k=x`, "Update Doodlepin to open this link"],
    [`${ROOM_SERVER}/r/${room}#v=1&k=short&u=${encodeURIComponent(url)}`, "This link is incomplete"],
  ]) {
    await openLink(bob, href);
    await expect(bob.getByRole("heading", { level: 1 })).toHaveText(heading);
  }
});

test("stopping sharing leaves the room, and a room that's gone says so in every mode and is forgotten", async ({
  person,
  origin,
}) => {
  const url = `${origin}${PAGE}`;
  const alice = await person("alice", 1280);
  await alice.goto(url);
  await overlayReady(alice);
  await openOverlay(alice);
  const { panel } = await share(alice, "Alice");
  expect(await roomEntry(alice.context(), url)).not.toBeNull();
  await panel.getByRole("button", { name: "Stop sharing" }).click();
  await expect(panel.locator("button.share")).toHaveText("Share");
  await expect.poll(() => roomEntry(alice.context(), url), { message: "left on this browser" }).toBeNull();

  // A room the server doesn't have, with the overlay off.
  await alice.mouse.click(5, 700);
  await alice.keyboard.press("Alt+Shift+A");
  await shareIn(alice, "B".repeat(22));
  const notice = await panelFrame(alice);
  await expect(notice.locator(".popover"), "the toolbar opens to say so").toContainText("room is gone");
  await expect.poll(() => roomEntry(alice.context(), url), { message: "and forgets it" }).toBeNull();

  // Reopened, it still says why, and shares again only when asked, though
  // Alice has a name.
  await notice.locator("button.share").click();
  await expect(notice.locator(".popover")).toHaveCount(0);
  await settle();
  await notice.locator("button.share").click();
  await expect(notice.locator(".popover")).toContainText("room is gone");
  await expect(notice.getByRole("button", { name: "Create link" })).toBeVisible();
  await sleep(1000);
  expect(await roomEntry(alice.context(), url), "no new room").toBeNull();

  // With the toolbar minimized, it opens and says so too.
  await setStorage(alice.context(), { "doodlepin-toolbar-minimized": true });
  await shareIn(alice, "C".repeat(22));
  await expect((await panelFrame(alice)).locator(".popover")).toContainText("room is gone");
});

test("a join prompt that's out of date asks again before joining", async ({ person, origin }) => {
  const url = `${origin}${PAGE}`;
  const [first, second] = await Promise.all([createRoom(), createRoom()]);
  const bob = await person("bob", 1000);
  await bob.goto(url);
  await overlayReady(bob);
  const other = await bob.context().newPage();
  await openLink(bob, linkTo(first, url));
  await openLink(other, linkTo(second, url));
  await expect(other.locator(".warning"), "nothing to warn of yet").toHaveCount(0);

  await bob.getByLabel("Your name").fill("Bob");
  await bob.getByRole("button", { name: /^Join and open/ }).click();
  await bob.waitForURL(url);

  // The other prompt still says nothing of the first room until Bob confirms.
  await other.getByLabel("Your name").fill("Bob");
  await other.getByRole("button", { name: /^Join and open/ }).click();
  await expect(other.locator(".warning").first()).toContainText("changed on this browser");
  await expect(other.locator(".warning").nth(1)).toContainText("already shared in another room");
  expect((await roomEntry(bob.context(), url))?.room, "still in the first room").toBe(first);
  await other.getByRole("button", { name: /^Join and open/ }).click();
  await other.waitForURL(url);
  expect((await roomEntry(bob.context(), url))?.room).toBe(second);
});

for (const stopFirst of [false, true]) {
  test(`two tabs sharing a page at once end up in one room, and stopping closes it${stopFirst ? ", even before the slower share returns" : ""}`, async ({
    person,
    origin,
  }) => {
    const url = `${origin}${PAGE}`;
    const alice = await person("alice", 1280);
    await alice.goto(url);
    await overlayReady(alice);
    await named(alice.context(), "Alice");
    await openOverlay(alice);
    // Holds this tab's request for a room, and counts its sockets.
    const editor = await editorFrame(alice);
    await editor.evaluate(() => {
      const w = window as unknown as { sockets: WebSocket[]; held: boolean; release?: () => void };
      w.sockets = [];
      const Socket = WebSocket;
      window.WebSocket = class extends Socket {
        constructor(url: string | URL) {
          super(url);
          w.sockets.push(this);
        }
      };
      const fetch = window.fetch;
      window.fetch = (input, init) => {
        if (init?.method !== "POST" || w.held) return fetch(input, init);
        w.held = true;
        return new Promise((resolve) => (w.release = () => resolve(fetch(input, init))));
      };
    });
    const open = () =>
      editor.evaluate(
        () => (window as unknown as { sockets: WebSocket[] }).sockets.filter((ws) => ws.readyState <= WebSocket.OPEN).length,
      );
    const release = async () => {
      await editor.evaluate(() => (window as unknown as { release: () => void }).release());
      await sleep(1500);
    };
    const panel = await panelFrame(alice);
    await panel.locator("button.share").click();
    await expect.poll(() => editor.evaluate(() => !!(window as unknown as { release?: () => void }).release)).toBe(true);

    // Another tab shares the page meanwhile, and this one joins its room.
    const other = await alice.context().newPage();
    await other.goto(url);
    await overlayReady(other);
    await openOverlay(other);
    const otherPanel = await panelFrame(other);
    await otherPanel.locator("button.share").click();
    await expect(otherPanel.locator(".link")).toHaveText(/^http/);
    const room = (await roomEntry(alice.context(), url))!.room;
    await expect(panel.locator(".link")).toContainText(`/r/${room}#`);

    if (!stopFirst) {
      // This tab's room arrives late, and loses.
      await release();
      expect((await roomEntry(alice.context(), url))?.room).toBe(room);
      await expect(panel.locator(".link")).toContainText(`/r/${room}#`);
      expect(await open(), "one connection").toBe(1);
    }

    await settle();
    await panel.getByRole("button", { name: "Stop sharing" }).click();
    await expect.poll(() => roomEntry(alice.context(), url)).toBeNull();
    await expect.poll(open, { message: "and none after stopping" }).toBe(0);

    if (stopFirst) {
      // The room that arrives after Stop doesn't share the page again.
      await release();
      expect(await roomEntry(alice.context(), url), "still stopped").toBeNull();
      expect(await open(), "still no connection").toBe(0);
      await expect(panel.locator("button.share")).toHaveText("Share");
    }
  });
}

test("the room sees a cursor only while annotating, and never one from the page before", async ({ person, origin }) => {
  const url = `${origin}${PAGE}`;
  const next = `${url}&next`;
  const [room, nextRoom] = await Promise.all([createRoom(), createRoom()]);
  const alice = await person("alice", 1280);
  await alice.goto(url);
  await overlayReady(alice);
  await putRoom(alice.context(), next, nextRoom);
  await shareIn(alice, room);
  const listener = await listen(room);
  const cursors = () => listener.heard.filter((presence) => presence.cursor !== null);
  const pointAtTarget = async () => {
    const at = await firstChar(alice);
    await alice.mouse.move(at.left + 4, at.top + 4, { steps: 4 });
  };

  await openOverlay(alice);
  await pointAtTarget();
  await expect.poll(() => listener.heard.at(-1)?.cursor?.anchor?.exact, { message: "annotating sends it" }).toBe("Target box");

  await switchMode(alice, "browse");
  await expect.poll(() => listener.heard.at(-1)?.cursor, { message: "Browse takes it back" }).toBeNull();
  const sent = cursors().length;
  for (const y of [200, 300, 400, 500]) await alice.mouse.move(600, y, { steps: 3 });
  await pointAtTarget();
  await sleep(800);
  expect(cursors().length, "reading in Browse sends nothing").toBe(sent);

  // Pointing at the target, the page moves on without the pointer moving.
  await switchMode(alice, "annotate");
  await pointAtTarget();
  await expect.poll(() => listener.heard.at(-1)?.cursor?.anchor?.exact).toBe("Target box");
  const nextListener = await listen(nextRoom);
  await alice.evaluate((next) => {
    history.pushState({}, "", next);
    document.getElementById("target")!.textContent = "Another page";
  }, next);
  await expect.poll(() => nextListener.heard.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(nextListener.heard[0].cursor, "the next page's room starts with no cursor").toBeNull();
  expect(nextListener.heard.some((presence) => presence.cursor?.anchor?.exact === "Target box")).toBe(false);

  // Pointing or drawing at once after the page moves on to one that isn't
  // shared sends the room nothing of the new page.
  const before = listener.heard.length;
  await alice.mouse.move(5, 5);
  await alice.keyboard.press("r");
  const drawn = nextListener.elements();
  await alice.evaluate(() => {
    history.pushState({}, "", location.pathname + "?center&elsewhere");
    document.getElementById("target")!.textContent = "Other place";
  });
  await pointAtTarget();
  const box = await rectOf(alice, "#target");
  await drag(alice, box.left + 30, box.top + 25, box.right - 30, box.bottom - 25);
  await sleep(1500);
  expect(nextListener.elements(), "nothing drawn reaches the room of the page before").toBe(drawn);
  expect(nextListener.quotes()).not.toContain("Other place");
  expect(await roomEntry(alice.context(), `${origin}/page.html?center&elsewhere`), "the new page isn't shared").toBeNull();
  expect(
    listener.heard.slice(before).some((presence) => presence.cursor?.anchor?.exact === "Other place"),
    "the room of the page before never hears the new page's text",
  ).toBe(false);
  expect(
    nextListener.heard.some((presence) => presence.cursor?.anchor?.exact === "Other place"),
    "nor does the room of the page in between",
  ).toBe(false);
  listener.close();
  nextListener.close();
});

test("Share right after a single-page app moves on never shares the page before", async ({ person, origin }) => {
  const url = `${origin}${PAGE}`;
  const next = `${url}&next`;
  const alice = await person("alice", 1280);
  await alice.goto(url);
  await overlayReady(alice);
  await named(alice.context(), "Alice");
  await openOverlay(alice);
  const panel = await panelFrame(alice);
  await alice.evaluate((next) => history.pushState({}, "", next), next);
  await panel.locator("button.share").click();
  await sleep(2000);
  expect(await roomEntry(alice.context(), url), "the page before isn't shared").toBeNull();

  // Asked again, it shares the page the tab shows.
  if ((await roomEntry(alice.context(), next)) === null) {
    await panel.locator("button.share").click();
    await settle();
    await panel.locator("button.share").click();
  }
  await expect(panel.locator(".link")).toContainText(encodeURIComponent(next));
  expect(await roomEntry(alice.context(), next)).not.toBeNull();
  expect(await roomEntry(alice.context(), url)).toBeNull();
});

test("the popover opens above a toolbar near the bottom, with every button in the window", async ({ person, origin }, testInfo) => {
  const alice = await person("alice", 1280);
  await alice.goto(`${origin}${PAGE}`);
  await overlayReady(alice);
  await setStorage(alice.context(), { "doodlepin-bar-position": { x: 200, y: 640 } });
  await alice.reload();
  await overlayReady(alice);
  await openOverlay(alice, { x: 1000, y: 300 });
  const { panel } = await share(alice, "Alice");
  for (const name of ["Copy link", "Copied", "Stop sharing"]) {
    const button = panel.getByRole("button", { name, exact: true });
    if ((await button.count()) === 0) continue;
    const box = (await button.boundingBox())!;
    expect(box.y, `${name} is below the window's top`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${name} is above the window's bottom`).toBeLessThanOrEqual(720);
  }
  await testInfo.attach("popover-up", { body: await capture(alice), contentType: "image/png" });
});
