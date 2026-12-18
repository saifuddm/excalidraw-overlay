import {
  annotated,
  annotationCount,
  darkPixels,
  darkRow,
  drag,
  drawRect,
  expect,
  openOverlay,
  overlayReady,
  rectOf,
  sleep,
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
  expect(await darkPixels(page, now.left + 60, now.top + 11, now.left + 120, now.top + 19), "where it was drawn").toBeGreaterThan(20);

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
  expect(await darkRow(page, deepNow.left + 50, deepNow.left + 90, deepNow.top + 25), "below the fold").toBeGreaterThan(20);

  await page.evaluate(() => window.scrollTo(0, 900));
  const barNow = await rectOf(page, "#fixedbar");
  await expect
    .poll(() => darkRow(page, barNow.left + 40, barNow.left + 80, barNow.top + 12), { message: "stays on the fixed bar" })
    .toBeGreaterThan(10);
});
