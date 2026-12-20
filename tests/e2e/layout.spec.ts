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
  type Box,
} from "./fixtures";
import type { Page } from "@playwright/test";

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
  // The drawing sits below the label, so it's placed from the box's corner
  // rather than a character.
  await page.keyboard.press("r");
  await drag(page, box.left + 30, box.top + 78, box.right - 95, box.bottom - 8, 500);
  await expect
    .poll(() => storedPlacement(context, url), { message: "a new drawing gets an anchor" })
    .toEqual({ dx: 30, dy: 78 });
  await page.keyboard.press("v");
  await drag(page, box.left + 30, box.top + 95, box.left + 95, box.top + 95, 500);
  await switchMode(page, "browse");
  expect(await storedPlacement(context, url), "stored 95px into #target").toEqual({ dx: 95, dy: 78 });
  const before = (await storedPage(context, url))!;

  await page.setViewportSize({ width: 900, height: 720 });
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(1);
  const narrow = await rectOf(page, "#target");
  expect(narrow.left, "#target moved with the width").toBeLessThan(box.left - 100);
  const onTarget = async () =>
    (await inkRow(page, narrow.left + 120, narrow.left + 160, narrow.top + 78)) > 20 &&
    (await inkRow(page, box.right - 90, box.right - 50, box.top + 78)) === 0;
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

/** Where a word in the nth comment's text is. */
const wordIn = (page: Page, comment: number, word: string) =>
  page.evaluate(
    ([comment, word]) => {
      const p = document.querySelectorAll(".comment p")[comment as number];
      const node = [...p.childNodes].find((child) => child.textContent!.includes(word as string))!;
      const range = document.createRange();
      const start = node.textContent!.indexOf(word as string);
      range.setStart(node, start);
      range.setEnd(node, start + (word as string).length);
      const r = range.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    },
    [comment, word],
  );

test("drawings find their elements by text in another copy of the page, with a comment before them, other ids and rewrapped text", async ({ context, page, origin }) => {
  const url = `${origin}/thread.html`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  // Bob's comment is the second of three, each with an identical Reply button.
  const button = await rectOf(page, "li:nth-of-type(2) button");
  await drawRect(page, button.left - 6, button.top - 6, button.right + 6, button.bottom + 6);
  const text = await rectOf(page, "li:nth-of-type(2) p");
  const monday = await wordIn(page, 1, "Monday");
  await drawRect(page, monday.left - 4, monday.top - 3, monday.right + 4, monday.bottom + 3);
  // An underline 2px below "finance", off the word's own box.
  const finance = await wordIn(page, 1, "finance");
  await page.keyboard.press("l");
  await drag(page, finance.left, finance.bottom + 2, finance.right, finance.bottom + 2);
  await sleep(800);
  await switchMode(page, "browse");
  const anchors = async () =>
    Object.values((await storedPage(context, url))?.annotations ?? {}).map((annotation) => annotation.anchor);
  await expect.poll(async () => (await anchors()).filter(Boolean).length).toBe(3);
  expect(await anchors()).toContainEqual(
    expect.objectContaining({
      tag: "BUTTON",
      exact: "Reply",
      prefix: "nce sent over on Monday morning.",
      suffix: "Carol: Ship it once the chart is",
    }),
  );
  const onWords = (await anchors()).filter((anchor) => anchor?.tag === "P" && anchor.offset !== undefined);
  expect(onWords, "the box and the underline mark characters in Bob's comment").toHaveLength(2);
  expect(onWords[0]!.exact).toMatch(/^Bob: Looks fine to me\. /);

  // The other copy is narrower, starts with a pinned comment, and gives the
  // list another id, so Bob's comment is third and "Monday" wraps to its
  // second line.
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto(`${url}#changed`);
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(3);
  const moved = await rectOf(page, "li:nth-of-type(3) button");
  const wrapped = await rectOf(page, "li:nth-of-type(3) p");
  const mondayNow = await wordIn(page, 2, "Monday");
  expect(wrapped.bottom - wrapped.top, "Bob's comment wraps").toBeGreaterThan(text.bottom - text.top);
  expect(mondayNow.top, "Monday is on a later line").toBeGreaterThan(wrapped.top + 10);
  expect(moved.top, "Bob's Reply moved down").toBeGreaterThan(button.top + 100);
  expect(await inkRow(page, moved.left, moved.right, moved.top - 6), "on Bob's Reply").toBeGreaterThan(20);
  expect(await inkRow(page, mondayNow.left, mondayNow.right, mondayNow.top - 3), "around Monday").toBeGreaterThan(15);
  const financeNow = await wordIn(page, 2, "finance");
  expect(financeNow.left - wrapped.left, "finance moved along its line").not.toBeCloseTo(finance.left - text.left, -1);
  expect(await inkRow(page, financeNow.left + 4, financeNow.right - 4, financeNow.bottom + 2), "under finance").toBeGreaterThan(15);
  for (const other of [1, 2, 4]) {
    const reply = await rectOf(page, `li:nth-of-type(${other}) button`);
    expect(await inkRow(page, reply.left, reply.right, reply.top - 6), `not on comment ${other}'s Reply`).toBe(0);
  }
});

test("look-alike elements resolve by exact context, a sole visible twin, or not at all, and a quote can end at an emoji", async ({ context, page, origin }) => {
  const url = `${origin}/ties.html`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  const around = (r: Box) => drawRect(page, r.left - 6, r.top - 6, r.right + 6, r.bottom + 6);
  const edge = (r: Box) => inkRow(page, r.left, r.right, r.top - 6);
  // A hidden twin of the Search button comes first.
  const search = await rectOf(page, ".wide");
  await around(search);
  // Two More boxes with nothing to tell them apart.
  const more = await rectOf(page, ".more + .more");
  await around(more);
  // Bob's Reply ends the page; Alice's comment ends the same way.
  const reply = await rectOf(page, ".row:last-child button");
  await around(reply);
  const long = await rectOf(page, "#long");
  await drawRect(page, long.left + 20, long.top + 8, long.left + 200, long.bottom - 8);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page)).toBe(4);
  expect(await edge(search), "on the visible Search").toBeGreaterThan(20);
  expect(await edge(more), "on the second More").toBeGreaterThan(20);
  expect(await edge(reply), "on Bob's Reply").toBeGreaterThan(20);
  expect(await edge(await rectOf(page, ".row:nth-child(3) button")), "not on Alice's").toBe(0);
  await expect
    .poll(async () => Object.values((await storedPage(context, url))?.annotations ?? {}).filter((a) => a.anchor).length)
    .toBe(4);

  // Another copy of the page with everything 150px lower.
  await page.goto(`${url}#changed`);
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(4);
  const lower = (r: Box) => ({ ...r, top: r.top + 150, bottom: r.bottom + 150 });
  expect((await rectOf(page, ".wide")).top).toBeCloseTo(search.top + 150, 0);
  expect(await edge(lower(search)), "on the visible Search").toBeGreaterThan(20);
  expect(await edge(lower(reply)), "on Bob's Reply").toBeGreaterThan(20);
  expect(await inkRow(page, long.left + 40, long.left + 180, long.top + 158), "on the text cut before an emoji").toBeGreaterThan(20);
  expect(await edge(more), "the Mores can't be told apart, so it keeps its page position").toBeGreaterThan(20);

  // Resizing the window switches which Search button the page shows.
  await page.setViewportSize({ width: 900, height: 720 });
  const narrow = await rectOf(page, ".narrow");
  expect(narrow.left, "the narrow Search sits elsewhere").toBeGreaterThan(search.right + 100);
  await expect.poll(() => edge(narrow), { message: "on the narrow Search" }).toBeGreaterThan(20);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(() => edge(lower(search)), { message: "back on the wide Search" }).toBeGreaterThan(20);
  expect(await edge(narrow), "not where the narrow one was").toBe(0);
});
