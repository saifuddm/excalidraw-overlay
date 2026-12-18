import { PNG } from "pngjs";
import {
  annotationCount,
  drawRect,
  editorShown,
  expect,
  openOverlay,
  overlayReady,
  sleep,
  switchMode,
  test,
} from "./fixtures";

test("a page can't connect to the editor or open one for itself", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  const editor = await openOverlay(page);
  const forged = await page.evaluate(async (editorUrl) => {
    let received = 0;
    const channel = new MessageChannel();
    channel.port1.onmessage = () => received++;
    for (let i = 0; i < window.frames.length; i++) {
      window.frames[i].postMessage({ type: "excalidraw-annotate:connect", token: "guess" }, "*", [channel.port2]);
    }
    const own = document.createElement("iframe");
    own.src = editorUrl;
    document.body.appendChild(own);
    await new Promise((resolve) => (own.onload = resolve));
    const second = new MessageChannel();
    second.port1.onmessage = () => received++;
    own.contentWindow!.postMessage({ type: "excalidraw-annotate:connect", token: "guess" }, "*", [second.port2]);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    own.remove();
    return { frames: window.frames.length, received };
  }, editor.url());
  expect(forged, "no messages, and the editor isn't in window.frames").toEqual({ frames: 0, received: 0 });
});

test("an editor frame the page navigates is replaced and keeps the drawings", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  const editor = await openOverlay(page);
  await drawRect(page, 400, 200, 560, 260);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page)).toBe(1);

  await editor.goto("about:blank").catch(() => {});
  await sleep(2500);
  await page.keyboard.press("Alt+A");
  const fresh = await editorShown(page);
  expect(fresh).not.toBe(editor);
  expect(fresh.url()).toContain("editor.html");
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page), { message: "the replacement has the saved drawing" }).toBe(1);
});

test("the editor stays transparent on a dark page", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html?dark`);
  await overlayReady(page);
  await openOverlay(page);
  const png = PNG.sync.read(await page.screenshot({ clip: { x: 1000, y: 600, width: 1, height: 1 } }));
  // The page's dark background shows through, not Excalidraw's white.
  expect([...png.data.subarray(0, 3)].every((channel) => channel < 60), `rgb=${[...png.data.subarray(0, 3)]}`).toBe(true);
});

test("the overlay comes back when the page removes it", async ({ page, origin }) => {
  await page.goto(`${origin}/page.html`);
  await overlayReady(page);
  await openOverlay(page);
  await drawRect(page, 400, 200, 560, 260);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page)).toBe(1);

  // A page that re-renders its whole document.
  await page.evaluate(() => document.documentElement.replaceChildren(document.head, document.body));
  await sleep(2500);
  await page.keyboard.press("Alt+A");
  await editorShown(page);
  await drawRect(page, 400, 320, 560, 380);
  await switchMode(page, "browse");
  await expect.poll(() => annotationCount(page), { message: "the saved drawing and the new one" }).toBe(2);
});
