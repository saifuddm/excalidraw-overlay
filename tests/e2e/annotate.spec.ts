import {
  annotated,
  annotationCount,
  annotations,
  clickToolbar,
  drag,
  inkRow,
  drawRect,
  expect,
  openOverlay,
  overlayReady,
  rectOf,
  sleep,
  storedPage,
  switchMode,
  test,
  type Box,
} from "./fixtures";
import type { Page } from "@playwright/test";

/** Pushes #target down by inserting a 150px banner above it. */
const insertBanner = (page: Page) =>
  page.evaluate(() => {
    const banner = document.createElement("div");
    banner.style.cssText = "height:150px;background:#fecaca";
    banner.textContent = "Inserted banner";
    document.getElementById("slot")!.appendChild(banner);
  });

test("draws on the page, follows its scrolling and reflow, and shows in Browse", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await page.mouse.click(900, 650);
  expect(page.frames(), "overlay is off until toggled").toHaveLength(1);

  await openOverlay(page);
  const box = await rectOf(page, "#target");
  const draw = { x1: box.left + 30, y1: box.top + 25, x2: box.right - 30, y2: box.bottom - 25 };
  await drawRect(page, draw.x1, draw.y1, draw.x2, draw.y2);
  expect(await inkRow(page, draw.x1 + 40, draw.x2 - 40, draw.y1), "drawn on the transparent editor").toBeGreaterThan(20);

  // Wheel over the editor scrolls the page, and the canvas follows.
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, 40);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(40);
  await expect
    .poll(
      async () =>
        (await inkRow(page, draw.x1 + 20, draw.x1 + 60, draw.y1 - 40)) > 20 &&
        (await inkRow(page, draw.x1 + 20, draw.x1 + 60, draw.y1)) === 0,
      { message: "rectangle moves with the page" },
    )
    .toBe(true);

  // Browse draws it in the extension's own layer, 25px into #target.
  const onTarget = async (t: Box) =>
    (await inkRow(page, t.left + 50, t.left + 90, t.top + 25)) > 20 &&
    (await inkRow(page, t.left + 50, t.left + 90, t.top + 50)) === 0;
  await switchMode(page, "browse");
  await expect.poll(() => annotated(page, "#target")).toBe(true);
  expect(await onTarget(await rectOf(page, "#target")), "at the same offset on #target").toBe(true);
  const [unit] = await annotations(page);
  // The layer pads each annotation by 8px on every side.
  expect(Math.abs(unit.right - unit.left - (draw.x2 - draw.x1 + 16)), "drawn at full size").toBeLessThanOrEqual(6);
  expect(
    await page.evaluate(() => {
      const t = document.getElementById("target")!.getBoundingClientRect();
      return document.elementFromPoint(t.left + 150, t.top + 60)?.id;
    }),
    "page is clickable through the overlay",
  ).toBe("target");

  // Content inserted above moves the annotation with #target.
  await insertBanner(page);
  await expect.poll(async () => onTarget(await rectOf(page, "#target")), { message: "follows reflow" }).toBe(true);
  const moved = await rectOf(page, "#target");
  expect(await inkRow(page, moved.left + 50, moved.left + 90, moved.top - 150 + 25)).toBe(0);

  // Back in Annotate, the editor has moved the rectangle to the new spot.
  await page.evaluate(() => window.scrollTo(0, 0));
  await switchMode(page, "annotate");
  const target = await rectOf(page, "#target");
  expect(await inkRow(page, draw.x1 + 20, draw.x1 + 60, target.top + 25), "editor follows the anchor").toBeGreaterThan(20);
  expect(await inkRow(page, draw.x1 + 20, draw.x1 + 60, draw.y1)).toBe(0);
});

test("undo skips the moves that followed the page", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  const box = await rectOf(page, "#target");
  await drawRect(page, box.left + 30, box.top + 25, box.right - 30, box.bottom - 25);

  // Reflow while browsing, so the editor moves the rectangle on return.
  await switchMode(page, "browse");
  await insertBanner(page);
  await sleep(400);
  await switchMode(page, "annotate");
  const target = await rectOf(page, "#target");
  const msg = await rectOf(page, "#chat > div:nth-of-type(3)");
  await drawRect(page, msg.left + 120, msg.top - 6, msg.right - 20, msg.bottom + 6);
  const second = () => inkRow(page, msg.left + 140, msg.right - 40, msg.top - 6);
  const first = () => inkRow(page, box.left + 70, box.right - 70, target.top + 25);
  expect(await second()).toBeGreaterThan(20);

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(second, { message: "undo removes the last drawing" }).toBe(0);
  expect(await first(), "the moved rectangle stays where it followed the page").toBeGreaterThan(20);

  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(second, { message: "redo restores it" }).toBeGreaterThan(20);
});

test("the toolbar picks tools and colors, undoes, works over Capture, and remembers the color", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  const box = await rectOf(page, "#target");
  const edge = () => inkRow(page, box.left + 50, box.right - 50, box.top + 25, "blue");
  await clickToolbar(page, "Blue");
  await clickToolbar(page, "Rectangle (R)");
  await drag(page, box.left + 30, box.top + 25, box.right - 30, box.bottom - 25);
  await sleep(600);
  expect(await edge(), "drawn in blue").toBeGreaterThan(20);
  expect(await inkRow(page, box.left + 50, box.right - 50, box.top + 25), "not the default red").toBe(0);

  // The capture layer used to cover the toolbar and swallow this click.
  await page.keyboard.press("Alt+C");
  await sleep(300);
  await clickToolbar(page, "Browse");
  await expect.poll(() => annotationCount(page), { message: "switched to Browse" }).toBe(1);

  await switchMode(page, "annotate");
  await clickToolbar(page, "Undo");
  await expect.poll(edge, { message: "undo removes the rectangle" }).toBe(0);

  await page.reload();
  await overlayReady(page);
  await openOverlay(page);
  await page.keyboard.press("r");
  await drag(page, box.left + 30, box.top + 25, box.right - 30, box.bottom - 25);
  await sleep(600);
  expect(await edge(), "a new page starts with the last color").toBeGreaterThan(20);
});

test("Escape in the editor switches to Browse", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await drawRect(page, 400, 200, 560, 260);
  await page.mouse.click(1000, 650);
  // The first Escape clears the selection.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect.poll(() => annotationCount(page)).toBe(1);
});

test("the eraser cuts the touched part of a stroke, and the stroke eraser removes it all", async ({ context, page, origin }) => {
  const url = `${origin}/page.html`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  const y = 670;
  await clickToolbar(page, "Draw (P)");
  await drag(page, 380, y, 820, y);
  await sleep(800);
  await clickToolbar(page, "Rectangle (R)");
  await drag(page, 1000, 620, 1150, 700);
  await sleep(800);

  // Across the stroke's middle and the rectangle's left edge.
  await clickToolbar(page, "Eraser");
  await drag(page, 600, y - 40, 600, y + 40);
  await drag(page, 1000, 600, 1000, 710);
  await sleep(800);
  expect(await inkRow(page, 400, 560, y), "left of the cut stays").toBeGreaterThan(20);
  expect(await inkRow(page, 592, 608, y), "the cut is gone").toBe(0);
  expect(await inkRow(page, 640, 800, y), "right of the cut stays").toBeGreaterThan(20);
  expect(await inkRow(page, 1040, 1110, 620), "shapes aren't cut").toBeGreaterThan(20);
  await expect
    .poll(async () => (await storedPage(context, url))?.elements.length, { message: "saved in two pieces" })
    .toBe(3);

  // One undo puts back the whole cut.
  await clickToolbar(page, "Undo");
  await sleep(500);
  expect(await inkRow(page, 592, 608, y), "undo restores the cut").toBeGreaterThan(10);
  await expect.poll(async () => (await storedPage(context, url))?.elements.length).toBe(2);

  // The stroke eraser still takes the whole stroke.
  await clickToolbar(page, "Stroke eraser (E)");
  await drag(page, 600, y - 40, 600, y + 40);
  await sleep(800);
  expect(await inkRow(page, 380, 820, y), "the whole stroke is gone").toBe(0);
  await expect.poll(async () => (await storedPage(context, url))?.elements.length).toBe(1);
});

test("a pen draws with its pressure and erases", async ({ context, page, origin }) => {
  const url = `${origin}/page.html`;
  await page.goto(url);
  await overlayReady(page);
  await openOverlay(page);
  await clickToolbar(page, "Draw (P)");
  // A pen or Apple Pencil (through Sidecar) reaches the page as pointerType "pen".
  const cdp = await context.newCDPSession(page);
  const pen = async (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, force: number) =>
    cdp.send("Input.dispatchMouseEvent", {
      type,
      x,
      y: 670,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: 1,
      pointerType: "pen",
      force,
    });
  const stroke = async () => {
    await pen("mousePressed", 400, 0.2);
    for (let x = 410; x <= 800; x += 10) await pen("mouseMoved", x, 0.2 + ((x - 400) / 400) * 0.7);
    await pen("mouseReleased", 800, 0);
  };
  await stroke();
  await sleep(800);
  expect(await inkRow(page, 420, 780, 670), "the pen draws").toBeGreaterThan(20);
  await expect.poll(async () => (await storedPage(context, url))?.elements.length).toBe(1);
  const [element] = (await storedPage(context, url))!.elements as unknown as {
    simulatePressure: boolean;
    pressures: number[];
  }[];
  expect(element.simulatePressure, "uses the pen's pressure").toBe(false);
  expect(Math.max(...element.pressures) - Math.min(...element.pressures)).toBeGreaterThan(0.5);

  await clickToolbar(page, "Eraser");
  await stroke();
  await sleep(800);
  expect(await inkRow(page, 380, 820, 670), "the pen erases along its path").toBe(0);
});
