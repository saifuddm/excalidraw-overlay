import { annotated, darkPixels, darkRow, drawRect, expect, openOverlay, overlayReady, rectOf, switchMode, test } from "./fixtures";

const MESSAGE = "#chat > div:nth-of-type(3)";

test("a drawing in a scrolling pane scrolls with it and is cut at its edge", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  const msg = await rectOf(page, MESSAGE);
  await drawRect(page, msg.left + 120, msg.top - 6, msg.right - 20, msg.bottom + 6);
  await switchMode(page, "browse");
  await expect.poll(() => annotated(page, MESSAGE), { message: "shown over the message" }).toBe(true);

  await page.evaluate(() => (document.getElementById("chat")!.scrollTop = 100));
  const after = { ...msg, top: msg.top - 100 };
  await expect
    .poll(
      async () =>
        (await darkRow(page, after.left + 140, after.left + 200, after.top - 6)) > 20 &&
        (await darkRow(page, after.left + 140, after.left + 200, msg.top - 6)) === 0,
      { message: "scrolls with the pane" },
    )
    .toBe(true);
  expect((await rectOf(page, MESSAGE)).top).toBeCloseTo(after.top, 0);

  // The message now starts above the pane's top edge: the part outside is hidden.
  await page.evaluate(() => (document.getElementById("chat")!.scrollTop = 190));
  const pane = await rectOf(page, "#chat");
  const clipped = await rectOf(page, MESSAGE);
  expect(clipped.top).toBeLessThan(pane.top);
  await expect
    .poll(() => darkRow(page, clipped.left + 140, clipped.left + 200, pane.top - 4), { message: "nothing above the pane" })
    .toBe(0);
  expect(
    await darkPixels(page, clipped.right - 22, pane.top + 2, clipped.right - 16, clipped.bottom),
    "the right edge inside the pane is still shown",
  ).toBeGreaterThan(5);
});
