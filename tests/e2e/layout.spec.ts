import {
  annotated,
  annotationCount,
  inkPixels,
  inkRow,
  drag,
  drawRect,
  expect,
  openOverlay,
  overlayReady,
  rectOf,
  sleep,
  storedPage,
  switchMode,
  test,
} from "./fixtures";

test("a drawing in a flex-end row stays put, and arrows join shapes into one annotation", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  const kid = await rectOf(page, "#flexkid");
  await drawRect(page, kid.left + 20, kid.top + 15, kid.right - 20, kid.bottom - 15);
  await switchMode(page, "browse");
  await expect.poll(() => annotated(page, "#flexkid")).toBe(true);
  const now = await rectOf(page, "#flexkid");
  expect(await inkPixels(page, now.left + 60, now.top + 11, now.left + 120, now.top + 19), "where it was drawn").toBeGreaterThan(20);

  await switchMode(page, "annotate");
  await drawRect(page, 400, now.top + 10, 500, now.bottom - 10);
  await page.keyboard.press("a");
  await drag(page, now.left + 21, now.top + 30, 499, now.top + 30);
  await sleep(600);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page)).toBe(1);
});

test("drawings show below the fold and on a fixed bar when <body> clips the viewport", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html?bodyclip`);
  await overlayReady(page);
  await openOverlay(page, { x: 5, y: 700 });
  await page.evaluate(() => window.scrollTo(0, 600));
  await sleep(400);
  const deep = await rectOf(page, "#deep");
  const scrollY = await page.evaluate(() => window.scrollY);
  expect(deep.top + scrollY, "#deep starts below the first screen").toBeGreaterThan(720);
  // Drawn from the bottom right, so the shape's origin isn't its top left.
  await drawRect(page, deep.right - 30, deep.bottom - 25, deep.left + 30, deep.top + 25);
  const bar = await rectOf(page, "#fixedbar");
  await drawRect(page, bar.right - 20, bar.bottom - 12, bar.left + 20, bar.top + 12);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page)).toBe(2);
  const deepNow = await rectOf(page, "#deep");
  expect(await inkRow(page, deepNow.left + 50, deepNow.left + 90, deepNow.top + 25), "below the fold").toBeGreaterThan(20);

  await page.evaluate(() => window.scrollTo(0, 900));
  const barNow = await rectOf(page, "#fixedbar");
  await expect
    .poll(() => inkRow(page, barNow.left + 40, barNow.left + 80, barNow.top + 12), { message: "stays on the fixed bar" })
    .toBeGreaterThan(10);
});

test("a drawing stays on its element at another window width, and showing it there saves nothing", async ({ context, page, origin }) => {
  const url = `${origin}/page.html?center`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  const box = await rectOf(page, "#target");
  const stored = async () => Object.values((await storedPage(context, url))?.annotations ?? {})[0];
  // Holding still mid-gesture lets the anchor arrive before the gesture ends.
  await page.keyboard.press("r");
  await drag(page, box.left + 30, box.top + 25, box.right - 95, box.bottom - 25, 500);
  await expect.poll(async () => (await stored())?.anchor, { message: "a new drawing gets an anchor" }).toMatchObject({ dx: 30, dy: 25 });
  await page.keyboard.press("v");
  await drag(page, box.left + 30, box.top + 60, box.left + 95, box.top + 60, 500);
  await switchMode(page, "browse");
  await expect.poll(async () => (await stored())?.anchor, { message: "anchored 95px into #target" }).toMatchObject({ dx: 95, dy: 25 });
  for (const element of Object.values((await stored()).elements)) {
    expect(Math.abs(element.x) + Math.abs(element.y), "stored relative to the anchor, not the page").toBeLessThan(1);
  }
  const before = (await storedPage(context, url))!;

  await page.setViewportSize({ width: 900, height: 720 });
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(1);
  const narrow = await rectOf(page, "#target");
  expect(narrow.left, "#target moved with the width").toBeLessThan(box.left - 100);
  const onTarget = async () =>
    (await inkRow(page, narrow.left + 120, narrow.left + 160, narrow.top + 25)) > 20 &&
    (await inkRow(page, box.right - 90, box.right - 50, box.top + 25)) === 0;
  expect(await onTarget(), "on #target in Browse").toBe(true);
  // Annotate moves the drawing in the scene, then leaving it saves.
  await page.mouse.click(5, 700);
  await switchMode(page, "annotate");
  expect(await onTarget(), "on #target in Annotate").toBe(true);
  await switchMode(page, "browse");

  const after = (await storedPage(context, url))!;
  expect(after.updated, "nothing was saved").toBe(before.updated);
  expect(after.annotations).toEqual(before.annotations);
});
