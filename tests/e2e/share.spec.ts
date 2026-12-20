import type { Frame, Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  annotated,
  annotationCount,
  createRoom,
  drawRect,
  expect,
  openOverlay,
  overlayReady,
  panelFrame,
  rectOf,
  ROOM_SERVER,
  roomEntry,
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
  const link = `${ROOM_SERVER}/r/${room}#v=1&k=${"k".repeat(43)}&u=${encodeURIComponent(url)}`;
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
});
