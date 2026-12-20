import type { Page } from "@playwright/test";
import {
  annotated,
  annotationCount,
  annotations,
  createRoom,
  drag,
  drawRect,
  expect,
  inkPixels,
  openOverlay,
  overlayReady,
  rectOf,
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
  const leftEdge = (page: Page, x: number) => inkPixels(page, x - 3, target.top + 35, x + 3, target.bottom - 35);
  expect(await leftEdge(alice, target.left + 70), "the edge follows Alice's pointer").toBeGreaterThan(20);

  // Meanwhile Bob drags it 200px down.
  const bobTarget = await rectOf(bob, "#target");
  await bob.keyboard.press("v");
  await drag(bob, bobTarget.left + 30, bobTarget.top + 60, bobTarget.left + 30, bobTarget.top + 260);
  await sleep(1500);
  expect(await leftEdge(alice, target.left + 70), "Bob's move didn't take the drawing from Alice").toBeGreaterThan(20);
  expect(
    await inkPixels(alice, target.left + 27, target.top + 225, target.left + 33, target.bottom + 165),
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
      .poll(() => inkPixels(page, target.left + 87, target.top + 35, target.left + 93, target.bottom - 35), {
        message: "both show it where Alice dropped it",
      })
      .toBeGreaterThan(20);
    expect(await annotated(page, "#target")).toBe(true);
  }
});
