// Live sites change without notice, so these run only by hand:
// npm run test:sites. They aren't part of CI.
import type { Locator, Page } from "@playwright/test";
import { annotations, drawRect, expect, openOverlay, overlayReady, sleep, switchMode, test } from "../e2e/fixtures";

const SITES = [
  { name: "cloudflare", url: "https://developers.cloudflare.com/workers/get-started/guide/", target: "main h2" },
  { name: "supabase", url: "https://supabase.com/docs/guides/database/overview", target: "article h2, main h2" },
  { name: "github", url: "https://github.com/excalidraw/excalidraw", target: "article h1, article h2, #readme h1" },
  { name: "wikipedia", url: "https://en.wikipedia.org/wiki/Diagram", target: "#mw-content-text .mw-heading2 h2" },
  { name: "hackernews", url: "https://news.ycombinator.com/", target: ".titleline" },
  { name: "react", url: "https://react.dev/learn", target: "article h2" },
];

async function visit(page: Page, url: string) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await overlayReady(page);
  await sleep(2000);
}

/** Collects errors from the extension, ignoring the site's own. */
function extensionErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && /chrome-extension|excalidraw|annotate/i.test(m.text() + m.location().url)) errors.push(m.text());
  });
  page.on("pageerror", (e) => {
    if (/chrome-extension|excalidraw|annotate/i.test(`${e.message}${e.stack}`)) errors.push(e.message);
  });
  return errors;
}

/** The annotation nearest a target's top, relative to the target. */
async function offsetFrom(page: Page, target: Locator) {
  const t = (await target.boundingBox())!;
  const boxes = (await annotations(page)).filter((b) => b.visible);
  const near = boxes.reduce((a, b) => (Math.abs(b.top - t.y) < Math.abs(a.top - t.y) ? b : a));
  return { x: near.left - t.x, y: near.top - t.y, target: t };
}

for (const site of SITES) {
  test(`${site.name}: a note stays on its element, leaves the page usable, and comes back`, async ({ page }) => {
    const errors = extensionErrors(page);
    await visit(page, site.url);
    for (const name of ["Accept", "Accept all", "Allow all", "Got it", "I agree"]) {
      await page.getByRole("button", { name, exact: true }).first().click({ timeout: 1000 }).catch(() => {});
    }
    const target = page.locator(site.target).first();
    await target.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -150));
    await sleep(600);
    const before = (await target.boundingBox())!;

    await openOverlay(page, { x: 5, y: 400 });
    // From the right, since the style panel can cover the left edge.
    await drawRect(page, before.x + Math.min(before.width, 360) + 12, before.y + before.height + 8, before.x - 12, before.y - 8);
    await page.keyboard.press("Escape");
    await switchMode(page, "browse");
    await sleep(700);
    const count = (await annotations(page)).length;
    expect(count).toBeGreaterThan(0);

    const start = await offsetFrom(page, target);
    await page.mouse.wheel(0, 400);
    await sleep(900);
    const end = await offsetFrom(page, target);
    expect(end.target.y, "the page scrolled").toBeLessThan(start.target.y);
    expect(Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)), "drift in px").toBeLessThanOrEqual(2);

    expect(
      await page.evaluate(() => [...document.querySelectorAll("[data-excalidraw-annotate]")].every((e) => e.parentElement === document.documentElement)),
      "everything the extension added sits under <html>",
    ).toBe(true);
    expect(
      await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest("[data-excalidraw-annotate]"), {
        x: end.target.x + 5,
        y: Math.max(5, Math.min(715, end.target.y + 5)),
      }),
      "the page is clickable through the note",
    ).toBe(true);

    await page.reload({ waitUntil: "domcontentloaded" });
    await overlayReady(page);
    await expect.poll(async () => (await annotations(page)).length, { timeout: 10_000 }).toBe(count);
    expect(errors).toEqual([]);
  });
}

test("react.dev: client-side navigation swaps drawings, and Back restores them", async ({ page }) => {
  await visit(page, "https://react.dev/learn");
  await openOverlay(page, { x: 1270, y: 710 });
  const h = (await page.locator("article h1").first().boundingBox())!;
  await drawRect(page, h.x + 300, h.y + h.height + 6, h.x - 10, h.y - 6);
  await switchMode(page, "browse");
  await expect.poll(async () => (await annotations(page)).length).toBe(1);

  await page.locator('nav a[href="/learn/thinking-in-react"]').first().click();
  await page.waitForURL(/thinking-in-react/);
  expect(await page.evaluate(() => !!document.getElementById("excalidraw-annotate-root")), "same content script").toBe(true);
  await expect.poll(async () => (await annotations(page)).length, { message: "the new page starts empty" }).toBe(0);
  await page.goBack();
  await expect.poll(async () => (await annotations(page)).length, { message: "Back restores it" }).toBe(1);
});

test("cloudflare docs: a note on a sidebar link follows the sidebar's own scroll", async ({ page }) => {
  await visit(page, "https://developers.cloudflare.com/workers/get-started/guide/");
  const sidebar = await page.evaluateHandle(() => {
    for (const el of document.querySelectorAll("nav, aside, div")) {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 100 && el.getBoundingClientRect().left < 300) return el;
    }
    return null;
  });
  expect(await sidebar.evaluate((e) => !!e), "found the scrolling sidebar").toBe(true);
  const index = await sidebar.evaluate((sc) =>
    [...document.querySelectorAll("a")].findIndex((a) => {
      const r = a.getBoundingClientRect();
      return sc!.contains(a) && r.top > 300 && r.top < 500 && r.width > 50;
    }),
  );
  expect(index).toBeGreaterThanOrEqual(0);
  const anchor = page.locator("a").nth(index);
  const lb = (await anchor.boundingBox())!;

  await openOverlay(page, { x: 1270, y: 710 });
  await drawRect(page, lb.x + lb.width + 8, lb.y + lb.height + 4, lb.x + 60, lb.y - 4);
  await switchMode(page, "browse");
  const [b0] = await annotations(page);
  await sidebar.evaluate((e) => e!.scrollBy(0, 120));
  await sleep(700);
  const lb1 = (await anchor.boundingBox())!;
  const [b1] = await annotations(page);
  expect(lb.y - lb1.y, "the link moved with the sidebar").toBeCloseTo(120, 0);
  expect(Math.abs(b0.top - lb.y - (b1.top - lb1.y)), "the note moved with it").toBeLessThan(1.5);

  await sidebar.evaluate((e) => e!.scrollBy(0, 2000));
  await sleep(700);
  const [b2] = await annotations(page);
  expect(!b2.visible || b2.clipped, "hidden once scrolled out of the sidebar").toBe(true);
});
