import type { Page } from "@playwright/test";
import { PNG } from "pngjs";
import { type Box, inkPixels, drawRect, expect, openOverlay, overlayReady, rectOf, setStorage, sleep, switchMode, test } from "./fixtures";

async function open(page: Page, origin: string, mode: string) {
  // The toolbar waits at the bottom, clear of the drawings these tests count.
  await setStorage(page.context(), { "doodlepin-bar-position": { x: 0, y: 10_000 } });
  await page.goto(`${origin}/edge.html?m=${mode}`);
  await overlayReady(page);
  return openOverlay(page, { x: 1270, y: 700 });
}

/** Draws from the bottom right to the top left, then clears the selection. */
async function drawBackwards(page: Page, x1: number, y1: number, x2: number, y2: number) {
  await drawRect(page, x2, y2, x1, y1);
  await page.keyboard.press("Escape");
  await sleep(200);
}

for (const mode of ["zoom", "scaled"]) {
  test(`${mode}: a drawing stays on its element in Browse`, async ({ page, origin }) => {
    await open(page, origin, mode);
    const t = await rectOf(page, "#target");
    await drawBackwards(page, t.left + 20, t.top + 20, t.right - 20, t.bottom - 20);
    expect(await inkPixels(page, t.left + 40, t.top + 16, t.left + 80, t.top + 24), "drawn where the pointer went").toBeGreaterThan(15);

    await switchMode(page, "browse");
    await page.mouse.wheel(0, 20);
    await sleep(600);
    const t2 = await rectOf(page, "#target");
    expect(t2.top).toBeLessThan(t.top);
    expect(await inkPixels(page, t2.left + 40, t2.top + 16, t2.left + 80, t2.top + 24), "on #target after scrolling").toBeGreaterThan(15);
    expect(await inkPixels(page, t2.left + 40, t2.top + 30, t2.left + 80, t2.top + 50)).toBe(0);
  });
}

test("a note on a text-free chart bar keeps its spot after the chart re-renders", async ({ page, origin }) => {
  await open(page, origin, "chart");
  const bar = await page.evaluate(() => {
    const r = document.querySelectorAll("#chart rect")[2].getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  });
  await drawBackwards(page, bar.left - 6, bar.top - 6, bar.right + 6, bar.top + 30);
  await switchMode(page, "browse");
  // Reflow the chart down and redraw its bars in another order, so the third
  // <rect> is now a short bar.
  await page.evaluate(() => {
    document.getElementById("wrap")!.insertAdjacentHTML("afterbegin", '<p id="ins">Inserted line</p>');
    (window as unknown as { renderChart: (values: number[]) => void }).renderChart([130, 60, 40, 90]);
  });
  await sleep(800);
  const chart = await rectOf(page, "#chart");
  const ins = await rectOf(page, "#ins");
  const shifted = ins.bottom - ins.top;
  const x = chart.left + 10 + 2 * 70; // the third slot
  // At its spot moved down with the chart, not down on the short bar now
  // in that slot.
  const at = (y: number) => inkPixels(page, x + 10, y - 4, x + 40, y + 4);
  const kept = Math.max(await at(bar.top - 6 + shifted + 16), await at(chart.bottom - 130 - 6));
  expect(kept, `chart moved ${shifted.toFixed(0)}px`).toBeGreaterThan(10);
});

test("a note on a text-free photo follows it when the gallery reorders", async ({ page, origin }) => {
  const photo = new PNG({ width: 1, height: 1 });
  photo.data.set([191, 219, 254, 255]);
  await page.route("**/photo/*.png", (route) =>
    route.fulfill({ contentType: "image/png", body: PNG.sync.write(photo) }),
  );
  await page.goto(`${origin}/edge.html`);
  await overlayReady(page);
  await page.evaluate(() => document.getElementById("photos")!.scrollIntoView());
  await openOverlay(page, { x: 1270, y: 700 });
  const second = '#gallery img[src="photo/2.png"]';
  const before = await rectOf(page, second);
  await drawBackwards(page, before.left + 10, before.top + 10, before.right - 10, before.bottom - 10);
  await switchMode(page, "browse");
  await page.evaluate(() => {
    const gallery = document.getElementById("gallery")!;
    gallery.append(gallery.firstElementChild!);
  });
  await sleep(800);
  const after = await rectOf(page, second);
  expect(after.left, "the photo moved to the first slot").toBeLessThan(before.left);
  const edge = (r: Box) => inkPixels(page, r.left + 25, r.top + 6, r.right - 25, r.top + 14);
  expect(await edge(after), "on the photo").toBeGreaterThan(15);
  expect(await edge(before), "not on the photo now in its old slot").toBe(0);
});

test("a drawing hanging out of a pane shows in full, and is cut once its row crosses the pane's top", async ({ page, origin }) => {
  await open(page, origin, "pane");
  const row = await rectOf(page, "#pane > div:nth-of-type(2)");
  const pane = await rectOf(page, "#pane");
  await drawBackwards(page, row.left + 80, row.top + 5, pane.right + 120, row.bottom - 5);
  await switchMode(page, "browse");
  await expect
    .poll(() => inkPixels(page, pane.right + 40, row.top + 1, pane.right + 100, row.top + 9), { message: "overhang shown" })
    .toBeGreaterThan(15);

  await page.evaluate(() => (document.getElementById("pane")!.scrollTop = 75));
  await sleep(600);
  const p2 = await rectOf(page, "#pane");
  const r2 = await rectOf(page, "#pane > div:nth-of-type(2)");
  expect(r2.top).toBeLessThan(p2.top);
  expect(await inkPixels(page, pane.right + 40, p2.top - 14, pane.right + 100, p2.top - 1), "nothing above the pane").toBe(0);
  expect(await inkPixels(page, pane.right + 112, p2.top + 2, pane.right + 128, r2.bottom - 8), "the rest still shows").toBeGreaterThan(5);
});

test("the editor shows only the tools it needs, and moves the style panel off a drawing", async ({ page, origin }) => {
  const editor = await open(page, origin, "chrome");
  await page.keyboard.press("r");
  await sleep(300);
  const shown = await editor.evaluate(() => {
    const visible = (s: string) => [...document.querySelectorAll(s)].some((e) => e.getClientRects().length > 0);
    return {
      panel: visible(".App-menu__left"),
      zoom: visible(".zoom-actions"),
      menu: visible(".main-menu-trigger"),
      help: visible(".help-icon"),
      hint: visible(".HintViewer"),
      undo: visible(".undo-redo-buttons"),
      toolbar: visible(".App-toolbar"),
    };
  });
  expect(shown, "none of Excalidraw's controls while picking a tool; the extension's toolbar has them").toEqual({
    panel: false,
    zoom: false,
    menu: false,
    help: false,
    hint: false,
    undo: false,
    toolbar: false,
  });

  await page.mouse.move(80, 420);
  await page.mouse.down();
  await page.mouse.move(120, 450, { steps: 4 });
  const midDrag = await editor.evaluate(() => getComputedStyle(document.querySelector(".layer-ui__wrapper")!).opacity);
  await page.mouse.move(160, 480, { steps: 4 });
  await page.mouse.up();
  await sleep(400);
  expect(midDrag, "controls fade out mid-drag").toBe("0");
  expect(await inkPixels(page, 85, 416, 155, 424), "drawable at the page's left edge").toBeGreaterThan(15);
  const panel = await editor.evaluate(() => {
    const element = document.querySelector(".App-menu__left")!;
    return { shown: element.getClientRects().length > 0, left: element.getBoundingClientRect().left };
  });
  expect(panel.shown, "style panel shows for the selection").toBe(true);
  expect(panel.left, "and sits on the right, off the drawing").toBeGreaterThan(900);
});
