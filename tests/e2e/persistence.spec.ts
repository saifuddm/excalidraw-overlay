import {
  annotated,
  annotationCount,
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
  expect(await darkRow(page, target.left + 50, target.left + 90, target.top + 25)).toBeGreaterThan(20);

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
      [...document.querySelectorAll("[data-excalidraw-annotate]")].map((e) => e.parentElement === document.documentElement),
    ),
    "only the overlay host and the Browse layer, both under <html>",
  ).toEqual([true, true]);
});

test("closing a stale tab keeps newer drawings from another tab", async ({ context, page, origin }) => {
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

  // The stale tab passes through Annotate without editing, then closes.
  await other.bringToFront();
  await other.mouse.click(1000, 650);
  await switchMode(other, "annotate");
  await switchMode(other, "browse");
  await other.close({ runBeforeUnload: true });
  await sleep(800);

  // Read storage from the service worker: reloading the newer tab would
  // save its drawings again and hide an overwrite.
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const saved = await worker.evaluate(
    (url) =>
      new Promise<number | undefined>((resolve, reject) => {
        const open = indexedDB.open("excalidraw-annotate-pages");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("pages").objectStore("pages").get(url);
          get.onsuccess = () => resolve(get.result?.count);
        };
      }),
    `${origin}/page.html`,
  );
  expect(saved, "the stale tab didn't save its older scene").toBe(2);

  await page.bringToFront();
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(2);
});

test("moving a drawing and reloading at once keeps the move", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await page.evaluate(() => window.scrollTo(0, 600));
  await sleep(300);
  const deep = await rectOf(page, "#deep");
  await drawRect(page, deep.left + 30, deep.top + 25, deep.right - 30, deep.bottom - 25);

  await page.keyboard.press("v");
  await drag(page, deep.left + 30, deep.top + 60, deep.left + 430, deep.top + 60);
  await sleep(60);
  await page.reload();
  await overlayReady(page);
  await expect.poll(() => annotationCount(page)).toBe(1);
  await page.evaluate(() => window.scrollTo(0, 600));
  await sleep(600);
  const now = await rectOf(page, "#deep");
  expect(await darkRow(page, now.left + 450, now.left + 490, now.top + 25), "at the new position").toBeGreaterThan(20);
  expect(await darkRow(page, now.left + 50, now.left + 90, now.top + 25), "not the old one").toBe(0);
});

test("a failed autosave warns until a later save succeeds", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  const editor = await openOverlay(page);
  // Writes fail, as on a full disk.
  await editor.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    const flags = window as unknown as { failWrites: boolean };
    flags.failWrites = true;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof transaction>) {
      if (args[1] === "readwrite" && flags.failWrites) throw new DOMException("Quota exceeded", "QuotaExceededError");
      return transaction.apply(this, args);
    };
  });
  await drawRect(page, 400, 200, 560, 260);
  const toast = editor.locator(".Toast");
  await expect(toast, "warns that the drawing isn't saved").toContainText("Couldn't save");

  await editor.evaluate(() => ((window as unknown as { failWrites: boolean }).failWrites = false));
  await drawRect(page, 400, 320, 560, 380);
  await expect(toast, "the next save clears the warning").toHaveCount(0);
  await page.reload();
  await expect.poll(() => annotationCount(page), { message: "both drawings were saved" }).toBe(2);
});
