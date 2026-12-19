import {
  CaptureUpdateAction,
  Excalidraw,
  exportToCanvas,
  getCommonBounds,
  getSceneVersion,
  newElementWith,
  restore,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { NonDeletedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  ExcalidrawImperativeAPI,
  NormalizedZoomValue,
} from "@excalidraw/excalidraw/types";
import { createRoot } from "react-dom/client";
import { loadPage, savePage } from "../shared/pageStore";
import {
  CONNECT_MESSAGE,
  type Anchor,
  type Mode,
  type Point,
  type RenderedUnit,
  STROKE_COLORS,
  type ToEditor,
  type ToPage,
  type Tool,
  TOOLS,
  type UnitBounds,
} from "../shared/protocol";
import { buildCaptureGroupElements, createCaptureFileData } from "./captureUtils";

const RENDER_PAD = 8;
const ANCHOR_DELAY_MS = 200;

let api: ExcalidrawImperativeAPI | null = null;
let port: MessagePort | null = null;
let url: string | null = null;
let mode: Mode = "off";
let loaded = false;
let anchors: Record<string, Anchor | null> = {};
// The bounds of each annotation when it was last anchored or moved to its
// anchor. Bounds that differ mean the user edited it, so it needs a new anchor.
let known = new Map<string, UnitBounds>();
let pageScroll: Point = { x: 0, y: 0 };
let savedVersion = -1;
// Whether the scene changed since it was saved. A tab that only shows
// annotations must never overwrite what another tab saved later.
let dirty = false;
let loadId = 0;
let renderId = 0;
// Images already in storage for this page.
let savedFileIds = new Set<string>();
let saveTimer = 0;
let anchorTimer = 0;
// The pen color, kept across page loads, which reset Excalidraw's state.
let strokeColor = STROKE_COLORS[0].value;
// What the toolbar last heard, so it hears only changes.
let reportedStyle = "";

const post = (message: ToPage, transfer: Transferable[] = []) =>
  port?.postMessage(message, transfer);

/**
 * Groups live elements into annotations, which move together: a top-level
 * group, a shape and its text, or shapes joined by arrows.
 */
function getUnits() {
  const elements = api?.getSceneElements() ?? [];
  const byId = new Map(elements.map((element) => [element.id, element]));
  const baseKey = (element: NonDeletedExcalidrawElement) =>
    element.groupIds.at(-1) ??
    (("containerId" in element && element.containerId) || element.id);
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    const next = parent.get(key) ?? key;
    return next === key ? key : find(next);
  };
  for (const element of elements) {
    if (element.type !== "arrow") continue;
    for (const binding of [element.startBinding, element.endBinding]) {
      const bound = binding && byId.get(binding.elementId);
      if (!bound) continue;
      const [a, b] = [find(baseKey(element)), find(baseKey(bound))].sort();
      // The smaller key wins, so a unit keeps its key while arrows come and go.
      if (a !== b) parent.set(b, a);
    }
  }
  const units = new Map<string, NonDeletedExcalidrawElement[]>();
  for (const element of elements) {
    const key = find(baseKey(element));
    units.set(key, [...(units.get(key) ?? []), element]);
  }
  return units;
}

function boundsOf(key: string, elements: NonDeletedExcalidrawElement[]): UnitBounds {
  const [minX, minY, maxX, maxY] = getCommonBounds(elements);
  return { key, x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

const moved = (a: UnitBounds, b: UnitBounds) =>
  Math.abs(a.x - b.x) > 0.5 ||
  Math.abs(a.y - b.y) > 0.5 ||
  Math.abs(a.width - b.width) > 0.5 ||
  Math.abs(a.height - b.height) > 0.5;

function pinViewport() {
  const appState = api?.getAppState();
  if (!api || !appState) return;
  if (
    appState.scrollX === -pageScroll.x &&
    appState.scrollY === -pageScroll.y &&
    appState.zoom.value === 1
  ) {
    return;
  }
  api.updateScene({
    appState: {
      scrollX: -pageScroll.x,
      scrollY: -pageScroll.y,
      zoom: { value: 1 as NormalizedZoomValue },
    },
    captureUpdate: CaptureUpdateAction.NEVER,
  });
}

/** Moves each anchored annotation to where its anchor is now. */
function followAnchors(positions: Record<string, Point | null>) {
  if (!api) return;
  const appState = api.getAppState();
  // Moving elements mid-gesture would fight the user's drag.
  if (
    appState.selectedElementsAreBeingDragged ||
    appState.isResizing ||
    appState.isRotating ||
    appState.newElement
  ) {
    return;
  }
  const shifts = new Map<string, Point>();
  for (const [key, elements] of getUnits()) {
    const anchor = anchors[key];
    const position = positions[key];
    if (!anchor || !position) continue;
    const bounds = boundsOf(key, elements);
    // Edited since it was anchored: it's waiting for a new anchor.
    const previous = known.get(key);
    if (!previous || moved(previous, bounds)) continue;
    const dx = position.x + anchor.dx - bounds.x;
    const dy = position.y + anchor.dy - bounds.y;
    if (Math.abs(dx) <= 0.5 && Math.abs(dy) <= 0.5) continue;
    shifts.set(key, { x: dx, y: dy });
    known.set(key, { ...bounds, x: bounds.x + dx, y: bounds.y + dy });
  }
  if (shifts.size === 0) return;
  const keyOf = new Map<string, string>();
  for (const [key, elements] of getUnits()) {
    for (const element of elements) keyOf.set(element.id, key);
  }
  api.updateScene({
    elements: api.getSceneElementsIncludingDeleted().map((element) => {
      const shift = shifts.get(keyOf.get(element.id) ?? "");
      return shift
        ? newElementWith(element, { x: element.x + shift.x, y: element.y + shift.y })
        : element;
    }),
    // Following the page isn't an edit, so it stays out of undo history
    // and doesn't make the scene need saving.
    captureUpdate: CaptureUpdateAction.NEVER,
  });
  savedVersion = getSceneVersion(api.getSceneElementsIncludingDeleted());
}

/** Asks the page to anchor annotations the user created or moved. */
function anchorEditedUnits() {
  const edited: UnitBounds[] = [];
  const units = getUnits();
  for (const [key, elements] of units) {
    const bounds = boundsOf(key, elements);
    const previous = known.get(key);
    if (previous && !moved(previous, bounds)) continue;
    known.set(key, bounds);
    edited.push(bounds);
  }
  for (const key of known.keys()) {
    if (!units.has(key)) known.delete(key);
  }
  if (edited.length > 0) post({ type: "anchorRequest", units: edited });
}

// Saves run one at a time, so each sees which images the last one stored.
let saving: Promise<void> = Promise.resolve();
let saveFailed = false;

/**
 * Saves the scene, and warns until a save succeeds. A failed save leaves the
 * scene dirty, so the next change or tab switch tries again.
 */
function save() {
  window.clearTimeout(saveTimer);
  saving = saving.then(saveNow).then(
    () => {
      if (!saveFailed || dirty) return;
      saveFailed = false;
      api?.setToast(null);
    },
    (error: unknown) => {
      console.error("Excalidraw Annotate: save failed", error);
      saveFailed = true;
      api?.setToast({
        message: "Couldn't save your drawings. Keep this tab open; they'll save again on your next change.",
        closable: true,
        duration: Infinity,
      });
    },
  );
  return saving;
}

async function saveNow() {
  if (!api || !url || !loaded || !dirty) return;
  dirty = false;
  const elements = api.getSceneElements();
  const units = getUnits();
  // An annotation edited since it was anchored has an anchor that no longer
  // matches it. Until its new one arrives, it keeps its page position.
  anchors = Object.fromEntries(
    [...units].map(([key, unitElements]) => {
      const previous = known.get(key);
      const edited = !previous || moved(previous, boundsOf(key, unitElements));
      return [key, edited ? null : (anchors[key] ?? null)];
    }),
  );
  const files = api.getFiles();
  const used = new Set<string>(
    elements.flatMap((element) =>
      element.type === "image" && element.fileId ? [element.fileId] : [],
    ),
  );
  const newFiles = [...used]
    .filter((id) => !savedFileIds.has(id) && files[id])
    .map((id) => files[id]);
  const removed = [...savedFileIds].filter((id) => !used.has(id));
  try {
    await savePage(
      {
        url,
        // Images are stored on their own, so the scene leaves them out.
        sceneJson: serializeAsJSON(elements, api.getAppState(), {}, "local"),
        anchors,
        count: units.size,
        updated: Date.now(),
      },
      newFiles,
      removed,
    );
    savedFileIds = used;
  } catch (error) {
    dirty = true;
    throw error;
  }
}

async function renderUnits() {
  if (!api || !loaded) return;
  const id = ++renderId;
  const files = api.getFiles();
  const scale = window.devicePixelRatio || 1;
  const units: RenderedUnit[] = [];
  for (const [key, elements] of getUnits()) {
    const bounds = boundsOf(key, elements);
    const canvas = await exportToCanvas({
      elements,
      files,
      exportPadding: RENDER_PAD,
      // Render at the screen's density. exportScale alone is ignored here.
      getDimensions: (width: number, height: number) => ({ width: width * scale, height: height * scale, scale }),
      appState: {
        exportBackground: false,
        exportWithDarkMode: false,
        viewBackgroundColor: "transparent",
      },
    });
    units.push({
      key,
      anchor: anchors[key] ?? null,
      x: bounds.x,
      y: bounds.y,
      pad: RENDER_PAD,
      width: canvas.width / scale,
      height: canvas.height / scale,
      bitmap: await createImageBitmap(canvas),
    });
  }
  // A newer render or mode change may have arrived while rendering.
  if (id !== renderId || mode !== "browse") {
    for (const unit of units) unit.bitmap.close();
    return;
  }
  post({ type: "render", units }, units.map((unit) => unit.bitmap));
}

/** The page URL and connection token, from the service worker. */
async function hello() {
  return (await chrome.runtime.sendMessage({ type: "EDITOR_HELLO" })) as
    | { url: string; token: string }
    | undefined;
}

async function loadCurrentPage() {
  const id = ++loadId;
  if (loaded) await save();
  loaded = false;
  const nextUrl = (await hello())?.url ?? null;
  const saved = nextUrl ? await loadPage(nextUrl) : null;
  const record = saved?.record;
  const restored = record
    ? restore(JSON.parse(record.sceneJson), null, null)
    : null;
  await apiReady;
  // A later navigation started its own load.
  if (id !== loadId) return;
  url = nextUrl;
  dirty = false;
  api!.resetScene();
  if (saved) api!.addFiles(saved.files);
  savedFileIds = new Set(saved?.files.map((file) => file.id) ?? []);
  api!.updateScene({
    elements: restored?.elements ?? [],
    // resetScene restores the default white background and black pen.
    appState: { viewBackgroundColor: "transparent", currentItemStrokeColor: strokeColor },
    captureUpdate: CaptureUpdateAction.NEVER,
  });
  api!.history.clear();
  anchors = record?.anchors ?? {};
  known = new Map(
    [...getUnits()].map(([key, elements]) => [key, boundsOf(key, elements)]),
  );
  savedVersion = getSceneVersion(api!.getSceneElementsIncludingDeleted());
  loaded = true;
  pinViewport();
  post({ type: "anchors", anchors });
  post({ type: "ready" });
  if (mode === "browse") void renderUnits();
}

function handleMessage(message: ToEditor) {
  switch (message.type) {
    case "page":
      void loadCurrentPage();
      return;
    case "tool":
      api?.setActiveTool({ type: message.tool });
      return;
    case "color": {
      // Before Excalidraw is up, the page load applies it.
      strokeColor = message.color;
      if (!api) return;
      const { selectedElementIds } = api.getAppState();
      const recolor = Object.keys(selectedElementIds).length > 0;
      api.updateScene({
        elements: recolor
          ? api.getSceneElementsIncludingDeleted().map((element) =>
              selectedElementIds[element.id]
                ? newElementWith(element, { strokeColor: message.color })
                : element,
            )
          : undefined,
        appState: { currentItemStrokeColor: message.color },
        captureUpdate: recolor ? CaptureUpdateAction.IMMEDIATELY : CaptureUpdateAction.NEVER,
      });
      return;
    }
    case "history":
      // The API has no undo, but Excalidraw's hidden buttons still work.
      document.querySelector<HTMLButtonElement>(`[data-testid="button-${message.action}"]`)?.click();
      return;
    case "mode":
      if (mode === "annotate" && message.mode !== "annotate") {
        anchorEditedUnits();
        void save();
      }
      mode = message.mode;
      if (mode === "browse") void renderUnits();
      return;
    case "view":
      pageScroll = { x: message.scrollX, y: message.scrollY };
      pinViewport();
      if (loaded) followAnchors(message.anchors);
      return;
    case "anchored":
      anchors = { ...anchors, ...message.anchors };
      post({ type: "anchors", anchors });
      dirty = true;
      void save();
      if (mode === "browse") void renderUnits();
      return;
    case "capture": {
      if (!api) return;
      const file = createCaptureFileData(message.dataUrl);
      const elements = buildCaptureGroupElements(message.rect, file.id);
      api.addFiles([file]);
      api.updateScene({
        elements: [...api.getSceneElementsIncludingDeleted(), ...elements],
        appState: {
          selectedElementIds: Object.fromEntries(
            elements.map((element) => [element.id, true]),
          ),
        },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      return;
    }
  }
}

let resolveApi!: () => void;
const apiReady = new Promise<void>((resolve) => (resolveApi = resolve));

const tokenPromise = hello().then((info) => info?.token);
window.addEventListener("message", async (event) => {
  if (port || event.data?.type !== CONNECT_MESSAGE || !event.ports[0]) return;
  const token = await tokenPromise;
  if (!token || event.data.token !== token || port) return;
  port = event.ports[0];
  port.onmessage = (message) => handleMessage(message.data as ToEditor);
  await loadCurrentPage();
});

// The page scrolls instead of the canvas. Pinch zoom is ignored.
window.addEventListener(
  "wheel",
  (event) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.ctrlKey) return;
    post({
      type: "wheel",
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      clientX: event.clientX,
      clientY: event.clientY,
    });
  },
  { capture: true, passive: false },
);

window.addEventListener(
  "keydown",
  (event) => {
    if (!event.isTrusted || !(event.altKey || event.key === "Escape")) return;
    const active = document.activeElement;
    const typing =
      active instanceof HTMLElement &&
      (active.isContentEditable ||
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement);
    const overlayShortcut =
      event.altKey && /^Key[ABC]$/.test(event.code) && !typing;
    if (overlayShortcut) {
      event.preventDefault();
      event.stopPropagation();
    }
    post({
      type: "key",
      info: {
        code: event.code,
        key: event.key,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        typing,
      },
    });
  },
  true,
);

// Usually fires before a tab closes, giving the save time to finish.
document.addEventListener("visibilitychange", () => void save());
window.addEventListener("pagehide", () => void save());

createRoot(document.getElementById("root")!).render(
  <Excalidraw
    excalidrawAPI={(instance) => {
      api = instance;
    }}
    initialData={{
      appState: { viewBackgroundColor: "transparent", currentItemStrokeColor: strokeColor },
    }}
    // The iframe holds nothing else, so shortcuts work wherever focus is.
    handleKeyboardGlobally
    UIOptions={{
      canvasActions: {
        changeViewBackgroundColor: false,
        export: { saveFileToDisk: true },
      },
    }}
    // The hand tool and space-drag still pan; snap back to the page.
    onScrollChange={() => {
      if (mode === "annotate") requestAnimationFrame(pinViewport);
    }}
    onChange={(elements, appState) => {
      // Excalidraw loads initialData after the API is up, replacing the
      // scene, so a page's scene must wait until it's done.
      if (api && !appState.isLoading) resolveApi();
      // While a page loads, the reset scene has Excalidraw's black pen.
      if (loaded) {
        strokeColor = appState.currentItemStrokeColor;
        const type = appState.activeTool.type;
        const tool = (TOOLS as readonly string[]).includes(type) ? (type as Tool) : null;
        if (`${tool} ${strokeColor}` !== reportedStyle) {
          reportedStyle = `${tool} ${strokeColor}`;
          post({ type: "style", tool, color: strokeColor });
        }
      }
      const selected =
        Object.keys(appState.selectedElementIds).length > 0 ||
        appState.editingTextElement !== null;
      document.body.classList.toggle("has-selection", selected);
      if (selected) {
        const picked = elements.filter((element) => appState.selectedElementIds[element.id]);
        const [minX] = picked.length ? getCommonBounds(picked) : [Infinity];
        // The panel is about 200px wide at the left edge.
        document.body.classList.toggle("panel-right", minX - pageScroll.x < 240);
      }
      document.body.classList.toggle(
        "gesturing",
        Boolean(appState.newElement || appState.selectedElementsAreBeingDragged || appState.isResizing),
      );
      if (!loaded) return;
      const version = getSceneVersion(elements);
      if (version !== savedVersion) {
        savedVersion = version;
        dirty = true;
        window.clearTimeout(anchorTimer);
        anchorTimer = window.setTimeout(anchorEditedUnits, ANCHOR_DELAY_MS);
      }
      // Save as soon as a stroke, drag or resize ends, so closing the tab
      // right after loses nothing.
      const gesture =
        appState.selectedElementsAreBeingDragged ||
        appState.isResizing ||
        appState.isRotating ||
        appState.newElement ||
        appState.editingTextElement;
      if (dirty && !gesture) {
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => void save());
      }
    }}
  />,
);
