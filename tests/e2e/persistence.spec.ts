import {
  annotated,
  annotationCount,
  inkPixels,
  inkRow,
  drag,
  drawRect,
  editorFrame,
  expect,
  openOverlay,
  overlayReady,
  rectOf,
  sleep,
  storedPage,
  switchMode,
  test,
} from "./fixtures";

test("drawings autosave per page and come back on reload and SPA navigation", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  const box = await rectOf(page, "#target");
  await drawRect(page, box.left + 30, box.top + 25, box.right - 30, box.bottom - 25);
  const msg = await rectOf(page, "#chat > div:nth-of-type(3)");
  await drawRect(page, msg.left + 120, msg.top - 6, msg.right - 20, msg.bottom + 6);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page)).toBe(2);

  await page.reload();
  await expect.poll(() => annotationCount(page), { message: "reopens in Browse with both" }).toBe(2);
  expect(await annotated(page, "#target")).toBe(true);
  const target = await rectOf(page, "#target");
  expect(await inkRow(page, target.left + 50, target.left + 90, target.top + 25)).toBeGreaterThan(20);

  await page.evaluate(() => history.pushState(null, "", "/page.html?spa=1"));
  await expect.poll(() => annotationCount(page), { message: "a new URL has none" }).toBe(0);
  await page.evaluate(() => history.pushState(null, "", "/page.html"));
  await expect.poll(() => annotationCount(page), { message: "going back restores them" }).toBe(2);
});

test("capture adds an image annotation and leaves the page's markup alone", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await page.keyboard.press("Alt+C");
  await sleep(300);
  await drag(page, 700, 200, 900, 320);
  await sleep(1500);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page)).toBe(1);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll("[data-doodlepin]")].map((e) => e.parentElement === document.documentElement),
    ),
    "only the overlay host and the Browse layer, both under <html>",
  ).toEqual([true, true]);
});

test("another tab shows new drawings as they're saved, and can't undo or overwrite them", async ({ context, page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await drawRect(page, 400, 200, 560, 260);
  await switchMode(page, "browse");

  // A second tab opens the page while it has one drawing.
  const other = await context.newPage();
  await other.goto(`${origin}/page.html`);
  await expect.poll(() => annotationCount(other)).toBe(1);

  await page.bringToFront();
  await switchMode(page, "annotate");
  await drawRect(page, 700, 420, 860, 500);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(other), { message: "the other tab shows it without reloading" }).toBe(2);

  // The other tab passes through Annotate, where undo has nothing of its
  // own to take back, then closes.
  await other.bringToFront();
  await other.mouse.click(1000, 650);
  await switchMode(other, "annotate");
  await other.keyboard.press("ControlOrMeta+z");
  await switchMode(other, "browse");
  expect(await annotationCount(other), "undo didn't take back the other tab's drawing").toBe(2);
  await other.close({ runBeforeUnload: true });
  await sleep(800);

  expect((await storedPage(context, `${origin}/page.html`))?.count, "the other tab didn't remove anything").toBe(2);

  await page.bringToFront();
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(2);
});

test("moving a drawing and closing the tab at once keeps the move", async ({ context, page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await page.evaluate(() => window.scrollTo(0, 600));
  await sleep(300);
  const deep = await rectOf(page, "#deep");
  await drawRect(page, deep.left + 30, deep.top + 25, deep.right - 30, deep.bottom - 25);

  await page.keyboard.press("v");
  await drag(page, deep.left + 30, deep.top + 60, deep.left + 430, deep.top + 60);
  await page.close({ runBeforeUnload: true });
  const next = await context.newPage();
  await next.goto(`${origin}/page.html`);
  await overlayReady(next);
  await expect.poll(() => annotationCount(next)).toBe(1);
  await next.evaluate(() => window.scrollTo(0, 600));
  await sleep(600);
  const now = await rectOf(next, "#deep");
  expect(await inkRow(next, now.left + 450, now.left + 490, now.top + 25), "at the new position").toBeGreaterThan(20);
  expect(await inkRow(next, now.left + 50, now.left + 90, now.top + 25), "not the old one").toBe(0);
});

test("images reach other tabs, and outlive one tab deleting them while another copies them", async ({ context, page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await drawRect(page, 400, 200, 560, 260);
  await switchMode(page, "browse");
  // Opens in Browse, since the page has a drawing.
  const other = await context.newPage();
  await other.goto(`${origin}/page.html`);
  await expect.poll(() => annotationCount(other)).toBe(1);

  // Only this tab's page is green, so green in the other tab is the image.
  await page.bringToFront();
  await page.evaluate(() => (document.body.style.background = "#22dd33"));
  await switchMode(page, "annotate");
  await page.keyboard.press("Alt+C");
  await sleep(300);
  await drag(page, 700, 300, 900, 420);
  await sleep(1500);
  await switchMode(page, "browse");
  await other.bringToFront();
  await expect
    .poll(() => inkPixels(other, 760, 340, 840, 380, "green"), { message: "the other tab shows the image, not a placeholder" })
    .toBeGreaterThan(2000);

  // Both tabs select the image, then one deletes it as the other copies it.
  for (const tab of [other, page]) {
    await tab.bringToFront();
    await tab.mouse.click(5, 700);
    await switchMode(tab, "annotate");
    await tab.keyboard.press("v");
    await tab.mouse.click(800, 360);
  }
  // The delete reaches the other tab only after its copy, so the two edits
  // are concurrent. Its save also lets this tab clean up the image's file.
  const editor = await editorFrame(page);
  await editor.evaluate(() => {
    const send = BroadcastChannel.prototype.postMessage;
    const held: [BroadcastChannel, unknown][] = [];
    BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, message: unknown) {
      held.push([this, message]);
    };
    (window as unknown as { release: () => void }).release = () => {
      BroadcastChannel.prototype.postMessage = send;
      for (const [channel, message] of held) channel.postMessage(message);
    };
  });
  await page.keyboard.press("Backspace");
  await sleep(800);
  await other.keyboard.press("ControlOrMeta+d");
  await sleep(800);
  await editor.evaluate(() => (window as unknown as { release: () => void }).release());
  await sleep(800);
  await other.close({ runBeforeUnload: true });
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(2);
  // The copy sits 10px down and right.
  expect(await inkPixels(page, 770, 350, 850, 390, "green"), "the copy kept its image").toBeGreaterThan(2000);
});

test("a tab deleting its last drawing doesn't hide one it hasn't heard of", async ({ context, page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await drawRect(page, 400, 200, 560, 260);
  await switchMode(page, "browse");
  const other = await context.newPage();
  await other.goto(`${origin}/page.html`);
  await expect.poll(() => annotationCount(other)).toBe(1);

  // The first tab draws a second rectangle the other never hears of.
  await page.bringToFront();
  await switchMode(page, "annotate");
  await (await editorFrame(page)).evaluate(() => (BroadcastChannel.prototype.postMessage = () => {}));
  await drawRect(page, 700, 420, 860, 500);
  await switchMode(page, "browse");
  // The other deletes the first, its last as far as it knows, and closes at once.
  await other.bringToFront();
  await other.mouse.click(5, 700);
  await switchMode(other, "annotate");
  await other.keyboard.press("v");
  await other.mouse.click(400, 230);
  await other.keyboard.press("Delete");
  await other.close({ runBeforeUnload: true });

  const next = await context.newPage();
  await next.goto(`${origin}/page.html`);
  await expect.poll(() => annotationCount(next), { message: "a new tab shows the second rectangle" }).toBe(1);
});

test("a tab doesn't store another tab's change whose save failed", async ({ context, page, origin }) => {
  const url = `${origin}/page.html`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  await page.keyboard.press("Alt+C");
  await sleep(300);
  await drag(page, 700, 300, 900, 420);
  await sleep(1500);
  await switchMode(page, "browse");
  const other = await context.newPage();
  await other.goto(url);
  await expect.poll(() => annotationCount(other)).toBe(1);

  // The first tab's next capture reaches the other tab, but not storage.
  await page.bringToFront();
  await switchMode(page, "annotate");
  await (await editorFrame(page)).evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof transaction>) {
      if (args[1] === "readwrite") throw new DOMException("Quota exceeded", "QuotaExceededError");
      return transaction.apply(this, args);
    };
  });
  await page.keyboard.press("Alt+C");
  await sleep(300);
  await drag(page, 710, 490, 910, 610);
  await sleep(1500);
  await expect.poll(() => annotationCount(other)).toBe(2);

  // Deleting the first capture makes the other tab fold storage.
  await other.bringToFront();
  await other.mouse.click(5, 700);
  await switchMode(other, "annotate");
  await other.keyboard.press("v");
  await other.mouse.click(800, 360);
  await other.keyboard.press("Delete");
  await switchMode(other, "browse");
  await sleep(500);
  const stored = (await storedPage(context, url))!;
  expect(stored.elements, "nothing stored without its image").toEqual([]);
  expect(stored.count).toBe(0);
});

test("a failed autosave warns until a later save succeeds", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  const editor = await openOverlay(page);
  // Writes fail, as on a full disk.
  await editor.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    const flags = window as unknown as { failWrites: boolean; failed: number };
    flags.failWrites = true;
    flags.failed = 0;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof transaction>) {
      if (args[1] === "readwrite" && flags.failWrites) {
        flags.failed++;
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return transaction.apply(this, args);
    };
  });
  await drawRect(page, 400, 200, 560, 260);
  const toast = editor.locator(".Toast");
  await expect(toast, "warns that the drawing isn't saved").toContainText("Couldn't save");
  const failed = () => editor.evaluate(() => (window as unknown as { failed: number }).failed);
  const tries = await failed();
  await sleep(1000);
  expect(await failed(), "waits for the next change to try again").toBe(tries);

  await editor.evaluate(() => ((window as unknown as { failWrites: boolean }).failWrites = false));
  await drawRect(page, 400, 320, 560, 380);
  await expect(toast, "the next save clears the warning").toHaveCount(0);
  await page.reload();
  await expect.poll(() => annotationCount(page), { message: "both drawings were saved" }).toBe(2);
});
