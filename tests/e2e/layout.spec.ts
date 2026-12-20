import {
  annotated,
  annotationCount,
  annotations,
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
  storedPlacement,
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
  // Holding still mid-gesture lets the anchor arrive before the gesture ends.
  await page.keyboard.press("r");
  await drag(page, box.left + 30, box.top + 25, box.right - 95, box.bottom - 25, 500);
  await expect
    .poll(() => storedPlacement(context, url), { message: "a new drawing gets an anchor" })
    .toEqual({ dx: 30, dy: 25 });
  await page.keyboard.press("v");
  await drag(page, box.left + 30, box.top + 60, box.left + 95, box.top + 60, 500);
  await switchMode(page, "browse");
  expect(await storedPlacement(context, url), "stored 95px into #target").toEqual({ dx: 95, dy: 25 });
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
  expect(after).toEqual(before);
});

test("a drawing moved in a wide tab stays on its element in a narrow one", async ({ context, page, origin }) => {
  const url = `${origin}/page.html?center`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  const box = await rectOf(page, "#target");
  await drawRect(page, box.left + 30, box.top + 25, box.right - 95, box.bottom - 25);
  await switchMode(page, "browse");
  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 900, height: 720 });
  await narrow.goto(url);
  await expect.poll(() => annotationCount(narrow)).toBe(1);
  const target = await rectOf(narrow, "#target");
  // The layer pads each annotation by 8px.
  const left = async () => (await annotations(narrow))[0].left - target.left + 8;
  await expect.poll(left).toBeCloseTo(30, 0);

  await page.bringToFront();
  await page.mouse.click(5, 700);
  await switchMode(page, "annotate");
  await page.keyboard.press("v");
  await drag(page, box.left + 30, box.top + 60, box.left + 50, box.top + 60);
  // The move shows at once, and the new anchor that follows changes nothing.
  for (let i = 0; i < 20; i++) {
    const now = await left();
    expect(now === 30 || Math.abs(now - 50) < 1, `30 or 50px into #target, not ${now}`).toBe(true);
    await sleep(25);
  }
  await expect.poll(left).toBeCloseTo(50, 0);
});

for (const delay of [0, 100]) {
  test(`a drawing moved onto blank page stays there when the tab closes ${delay}ms later`, async ({ context, page, origin }) => {
    const url = `${origin}/page.html?center`;
    await page.goto(url);
    await overlayReady(page);
    await openOverlay(page);
    const box = await rectOf(page, "#target");
    await drawRect(page, box.left + 30, box.top + 25, box.left + 130, box.top + 75);
    await switchMode(page, "browse");
    await expect.poll(() => storedPlacement(context, url), { message: "anchored to #target" }).toEqual({ dx: 30, dy: 25 });

    await page.mouse.click(5, 700);
    await switchMode(page, "annotate");
    await page.keyboard.press("v");
    // Off #target onto blank page, then gone before the page can anchor it again.
    await drag(page, box.left + 30, box.top + 50, box.left + 330, box.top + 200);
    await sleep(delay);
    await page.close({ runBeforeUnload: true });

    const narrow = await context.newPage();
    await narrow.setViewportSize({ width: 900, height: 720 });
    await narrow.goto(url);
    await expect.poll(() => annotationCount(narrow)).toBe(1);
    // The layer pads each annotation by 8px.
    const [unit] = await annotations(narrow);
    expect(unit.left + 8, "at the page position it was dropped at").toBeCloseTo(box.left + 330, 0);
  });
}

test("a drawing nudged on its element keeps its anchor when the tab closes 100ms later", async ({ context, page, origin }) => {
  const url = `${origin}/page.html?center`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  const box = await rectOf(page, "#target");
  await drawRect(page, box.left + 30, box.top + 25, box.left + 130, box.top + 75);
  await switchMode(page, "browse");
  await expect.poll(() => storedPlacement(context, url), { message: "anchored to #target" }).toEqual({ dx: 30, dy: 25 });

  await page.mouse.click(5, 700);
  await switchMode(page, "annotate");
  await page.keyboard.press("v");
  await drag(page, box.left + 30, box.top + 50, box.left + 30, box.top + 70);
  await sleep(100);
  await page.close({ runBeforeUnload: true });
  expect(await storedPlacement(context, url), "still on #target, 20px lower").toEqual({ dx: 30, dy: 45 });
});

test("drawings find their elements by text in another copy of the page, with a comment before them, other ids and rewrapped text", async ({ context, page, origin }) => {
  const url = `${origin}/thread.html`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  // Bob's comment is the second of three, each with an identical Reply button.
  const button = await rectOf(page, "li:nth-of-type(2) button");
  await drawRect(page, button.left - 6, button.top - 6, button.right + 6, button.bottom + 6);
  const text = await rectOf(page, "li:nth-of-type(2) p");
  await drawRect(page, text.left + 120, text.top + 2, text.left + 260, text.bottom - 2);
  await switchMode(page, "browse");
  const anchors = async () =>
    Object.values((await storedPage(context, url))?.annotations ?? {}).map((annotation) => annotation.anchor);
  await expect.poll(async () => (await anchors()).filter(Boolean).length).toBe(2);
  expect(await anchors()).toContainEqual(
    expect.objectContaining({
      tag: "BUTTON",
      exact: "Reply",
      prefix: "nce sent over on Monday morning.",
      suffix: "Carol: Ship it once the chart is",
    }),
  );
  expect(await anchors()).toContainEqual(
    expect.objectContaining({ tag: "P", exact: expect.stringMatching(/^Bob: Looks fine to me\. /) }),
  );

  // The other copy is narrower, starts with a pinned comment, and gives the
  // list another id, so Bob's comment is third and wraps onto more lines.
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto(`${url}#changed`);
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(2);
  const moved = await rectOf(page, "li:nth-of-type(3) button");
  const wrapped = await rectOf(page, "li:nth-of-type(3) p");
  expect(wrapped.bottom - wrapped.top, "Bob's comment wraps").toBeGreaterThan(text.bottom - text.top);
  expect(moved.top, "Bob's Reply moved down").toBeGreaterThan(button.top + 100);
  expect(await inkRow(page, moved.left, moved.right, moved.top - 6), "on Bob's Reply").toBeGreaterThan(20);
  expect(await inkRow(page, wrapped.left + 150, wrapped.left + 230, wrapped.top + 2), "on Bob's comment").toBeGreaterThan(20);
  for (const other of [1, 2, 4]) {
    const reply = await rectOf(page, `li:nth-of-type(${other}) button`);
    expect(await inkRow(page, reply.left, reply.right, reply.top - 6), `not on comment ${other}'s Reply`).toBe(0);
  }
});
