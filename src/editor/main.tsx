import {
  CaptureUpdateAction,
  Excalidraw,
  exportToCanvas,
  getCommonBounds,
  getSceneVersion,
  newElementWith,
  restoreElements,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
  NormalizedZoomValue,
} from "@excalidraw/excalidraw/types";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import { foldPage, savePage } from "../shared/pageStore";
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

// The page's annotations are its saved data: one Yjs document per page, with
// a map of annotations by unit key. Each annotation is a Y.Map of
// - anchor: the page element it's pinned to, or null;
// - x, y: its page position when last edited, used without an anchor or when
//   the anchor can't be found;
// - elements: a Y.Map of its Excalidraw elements, positioned relative to its
//   origin, which is the anchor's position plus (dx, dy), or else (x, y).
// The scene is built from the document for this window's layout, so moving
// annotations to their anchors never changes what's saved.
let doc = new Y.Doc();
let annotations = doc.getMap<Y.Map<unknown>>("annotations");
// Marks the document changes this editor makes from the user's edits.
const LOCAL = Symbol("local");
// Those changes not yet stored. Other tabs on the page hear them once stored.
let pending: Uint8Array[] = [];
let channel: BroadcastChannel | null = null;
// Where each annotation's origin is in the scene.
let origins = new Map<string, Point>();
// The annotation each element is stored in.
let owners = new Map<string, string>();
// Anchors from the page, written to the document on the next save.
let staged = new Map<string, Anchor | null>();
// The bounds of each annotation when it was last anchored or moved to its
// anchor. Bounds that differ mean the user edited it, so it needs a new anchor.
let known = new Map<string, UnitBounds>();
let pageScroll: Point = { x: 0, y: 0 };
let savedVersion = -1;
// Whether the scene may have edits the document doesn't.
let dirty = false;
let loadId = 0;
let renderId = 0;
// Images that elements started using since the last successful save.
let unsavedFileIds = new Set<string>();
// Whether an element stopped using an image, so storage may have one to delete.
let releasedImage = false;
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

/** An element as stored: relative to its annotation's origin. */
type StoredElement = Record<string, unknown> & { x: number; y: number };

const elementsOf = (key: string) =>
  annotations.get(key)?.get("elements") as Y.Map<StoredElement> | undefined;
const anchorOf = (key: string) => (annotations.get(key)?.get("anchor") ?? null) as Anchor | null;
const anchorsOf = () =>
  Object.fromEntries([...annotations.keys()].map((key) => [key, anchorOf(key)]));

/** Deep equality of values the document holds. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}

function setField(map: Y.Map<unknown>, name: string, value: unknown) {
  if (!same(map.get(name), value)) map.set(name, value);
}

/**
 * An element relative to its annotation's origin, without the version fields
 * each editor counts on its own.
 */
function toStored(element: ExcalidrawElement, origin: Point, previous?: StoredElement) {
  const stored: StoredElement = { ...element };
  for (const name of ["version", "versionNonce", "updated", "isDeleted"]) delete stored[name];
  // Moving out to the scene and back can change the last bits of a position.
  const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.01;
  stored.x = near(previous?.x, element.x - origin.x) ? previous!.x : element.x - origin.x;
  stored.y = near(previous?.y, element.y - origin.y) ? previous!.y : element.y - origin.y;
  return stored;
}

// Excalidraw's z-order: by fractional index, then id.
const byIndex = (a: ExcalidrawElement, b: ExcalidrawElement) =>
  a.index === b.index ? (a.id < b.id ? -1 : 1) : (a.index ?? "") < (b.index ?? "") ? -1 : 1;

/**
 * Shows changes to the document in the scene: whole annotations in keys,
 * which were added, removed or placed anew, and single elements in ids, by
 * the annotation they changed in. These aren't the user's edits here, so
 * they stay out of undo history.
 */
function showChanges(keys: Set<string>, ids: Map<string, string>) {
  if (!api) return;
  const scene = new Map(api.getSceneElementsIncludingDeleted().map((element) => [element.id, element]));
  // Element id to the annotation it's now in, and the ids now in none.
  const upserts = new Map<string, string>();
  const removals = new Set<string>();
  for (const key of keys) {
    for (const [id, owner] of owners) if (owner === key) removals.add(id);
    for (const id of elementsOf(key)?.keys() ?? []) upserts.set(id, key);
  }
  for (const [id, key] of ids) {
    if (elementsOf(key)?.has(id)) upserts.set(id, key);
    else removals.add(id);
  }
  for (const id of upserts.keys()) removals.delete(id);
  // An annotation placed anew sits at its page position until the page
  // reports where its anchor is. Others keep their place in this window.
  const placed = new Map<string, Point>();
  for (const key of new Set(upserts.values())) {
    const annotation = annotations.get(key)!;
    placed.set(
      key,
      (!keys.has(key) && origins.get(key)) || { x: annotation.get("x") as number, y: annotation.get("y") as number },
    );
  }
  const changed = [...upserts].map(([id, key]) => {
    const value = elementsOf(key)!.get(id)!;
    const origin = placed.get(key)!;
    // A newer version than the scene's, so Excalidraw redraws it.
    const version = (scene.get(id)?.version ?? 0) + 1;
    return { ...value, x: value.x + origin.x, y: value.y + origin.y, version } as unknown as ExcalidrawElement;
  });
  // restoreElements renumbers indices that aren't in order.
  changed.sort(byIndex);
  for (const element of restoreElements(changed, null)) scene.set(element.id, element);
  for (const id of removals) {
    const element = scene.get(id);
    if (element && !element.isDeleted) scene.set(id, newElementWith(element, { isDeleted: true }));
  }
  api.updateScene({
    elements: [...scene.values()].sort(byIndex),
    captureUpdate: CaptureUpdateAction.NEVER,
  });
  for (const [id, key] of upserts) owners.set(id, key);
  for (const id of removals) owners.delete(id);
  for (const key of keys) if (!annotations.has(key)) origins.delete(key);
  const units = getUnits();
  for (const [key, origin] of placed) {
    origins.set(key, origin);
    const elements = units.get(key);
    if (elements) known.set(key, boundsOf(key, elements));
  }
  savedVersion = getSceneVersion(api.getSceneElementsIncludingDeleted());
  post({ type: "anchors", anchors: anchorsOf() });
  if (mode === "browse") void renderUnits();
}

/** Merges updates into one, with its annotation count and the images it uses. */
function summarize(updates: Uint8Array[]) {
  const merged = new Y.Doc();
  for (const update of updates) Y.applyUpdate(merged, update);
  const map = merged.getMap<Y.Map<unknown>>("annotations");
  const fileIds = new Set<string>();
  for (const annotation of map.values()) {
    for (const element of (annotation.get("elements") as Y.Map<StoredElement>).values()) {
      if (typeof element.fileId === "string") fileIds.add(element.fileId);
    }
  }
  return { state: Y.encodeStateAsUpdate(merged), count: map.size, fileIds };
}

/** Shows changes another tab made, as they arrive. */
function onDocumentChange(events: Y.YEvent<Y.Map<unknown>>[], transaction: Y.Transaction) {
  if (transaction.origin === LOCAL) return;
  const keys = new Set<string>();
  const ids = new Map<string, string>();
  for (const event of events as Y.YMapEvent<unknown>[]) {
    if (event.target === annotations) {
      for (const key of event.keysChanged) keys.add(key);
      continue;
    }
    const key = String(event.path[0]);
    // An anchor or page position changed.
    if (event.path.length === 1) keys.add(key);
    // An element that moved between annotations changed in both.
    else for (const id of event.keysChanged) if (!ids.has(id) || elementsOf(key)?.has(id)) ids.set(id, key);
  }
  showChanges(keys, ids);
}

/**
 * Writes the user's edits to the document. Annotations are stored relative
 * to their origins, so moving them to their anchors writes nothing. Notes
 * the images that elements start using, which the save then stores.
 */
function writeEdits() {
  const units = getUnits();
  doc.transact(() => {
    for (const [key, elements] of units) {
      const bounds = boundsOf(key, elements);
      const previous = known.get(key);
      let annotation = annotations.get(key);
      // Edited since its anchor was requested: it holds its page position
      // until its new anchor arrives.
      const edited = !previous || moved(previous, bounds);
      const placed = !annotation || edited || staged.has(key);
      if (!annotation) {
        annotation = new Y.Map();
        annotation.set("elements", new Y.Map());
        annotations.set(key, annotation);
      }
      if (placed) {
        // A new anchor was measured from these bounds, which the user may
        // have reached mid-gesture, so they become the origin either way.
        origins.set(key, { x: bounds.x, y: bounds.y });
        setField(annotation, "anchor", edited ? null : (staged.get(key) ?? null));
        setField(annotation, "x", bounds.x);
        setField(annotation, "y", bounds.y);
        staged.delete(key);
      }
      const origin = origins.get(key)!;
      const stored = elementsOf(key)!;
      for (const element of elements) {
        // Grouping, ungrouping and arrows move elements between annotations.
        const owner = owners.get(element.id);
        if (owner !== undefined && owner !== key) elementsOf(owner)?.delete(element.id);
        owners.set(element.id, key);
        const value = stored.get(element.id);
        const next = toStored(element, origin, value);
        if (same(value, next)) continue;
        stored.set(element.id, next);
        // Another tab may have deleted the image since, as with an undone
        // delete or a copy, so a new use stores it again.
        if (element.type === "image" && element.fileId && value?.fileId !== element.fileId) {
          unsavedFileIds.add(element.fileId);
        }
      }
    }
    const live = new Set([...units.values()].flat().map((element) => element.id));
    for (const [id, key] of owners) {
      if (live.has(id)) continue;
      if (elementsOf(key)?.get(id)?.fileId) releasedImage = true;
      elementsOf(key)?.delete(id);
      owners.delete(id);
    }
    for (const key of [...annotations.keys()]) {
      if (units.has(key)) continue;
      annotations.delete(key);
      origins.delete(key);
    }
  }, LOCAL);
  post({ type: "anchors", anchors: anchorsOf() });
}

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

/**
 * Moves each anchored annotation to where its anchor is in this window. This
 * only changes the scene: the document holds positions relative to anchors.
 */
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
    const anchor = anchorOf(key);
    const position = positions[key];
    const origin = origins.get(key);
    if (!anchor || !position || !origin) continue;
    const bounds = boundsOf(key, elements);
    // Edited since it was anchored: it's waiting for a new anchor.
    const previous = known.get(key);
    if (!previous || moved(previous, bounds)) continue;
    const dx = position.x + anchor.dx - origin.x;
    const dy = position.y + anchor.dy - origin.y;
    if (Math.abs(dx) <= 0.5 && Math.abs(dy) <= 0.5) continue;
    shifts.set(key, { x: dx, y: dy });
    known.set(key, { ...bounds, x: bounds.x + dx, y: bounds.y + dy });
    origins.set(key, { x: origin.x + dx, y: origin.y + dy });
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
      console.error("Doodlepin: save failed", error);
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
  writeEdits();
  // A tab that only shows annotations has nothing to store.
  if (pending.length === 0) return;
  const update = Y.mergeUpdates(pending);
  const files = api.getFiles();
  const newFiles = [...unsavedFileIds].flatMap((id) => (files[id] ? [files[id]] : []));
  // Other tabs hear it now, since a closing tab won't get to tell them later.
  // The images come along, so they show without a trip to storage.
  channel?.postMessage({ update, files: newFiles });
  try {
    await savePage(url, update, annotations.size, newFiles);
  } catch (error) {
    dirty = true;
    throw error;
  }
  pending = [];
  unsavedFileIds = new Set();
  if (releasedImage) {
    releasedImage = false;
    // Folding in this tab's document keeps images that other tabs' unsaved
    // changes use.
    const live = Y.encodeStateAsUpdate(doc);
    foldPage(url, (updates) => summarize([...updates, live])).catch((error: unknown) =>
      console.error("Doodlepin: cleanup failed", error),
    );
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
    const anchor = anchorOf(key);
    const origin = origins.get(key);
    units.push({
      key,
      // The anchor places the annotation's origin; the bitmap starts at its bounds.
      anchor:
        anchor && origin
          ? { ...anchor, dx: anchor.dx + bounds.x - origin.x, dy: anchor.dy + bounds.y - origin.y }
          : null,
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
  channel?.close();
  channel = null;
  const nextUrl = (await hello())?.url ?? null;
  const nextDoc = new Y.Doc();
  // Images from other tabs that arrive before the scene is up.
  const received: BinaryFileData[] = [];
  // Listen before reading storage, so no edit from another tab falls between.
  const nextChannel = nextUrl ? new BroadcastChannel(`doodlepin:${nextUrl}`) : null;
  if (nextChannel) {
    nextChannel.onmessage = ({ data }: MessageEvent<{ update: Uint8Array; files: BinaryFileData[] }>) => {
      if (!(data?.update instanceof Uint8Array) || !Array.isArray(data.files)) return;
      // Images first, so the elements that use them show them.
      if (doc === nextDoc) api?.addFiles(data.files);
      else received.push(...data.files);
      Y.applyUpdate(nextDoc, data.update);
    };
  }
  const files = nextUrl
    ? await foldPage(nextUrl, (updates) => {
        for (const update of updates) Y.applyUpdate(nextDoc, update);
        return summarize([Y.encodeStateAsUpdate(nextDoc)]);
      })
    : [];
  await apiReady;
  // A later navigation started its own load.
  if (id !== loadId) {
    nextChannel?.close();
    return;
  }
  url = nextUrl;
  doc = nextDoc;
  annotations = doc.getMap("annotations");
  channel = nextChannel;
  pending = [];
  unsavedFileIds = new Set();
  releasedImage = false;
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) pending.push(update);
  });
  dirty = false;
  api!.resetScene();
  api!.addFiles([...files, ...received]);
  api!.updateScene({
    // resetScene restores the default white background and black pen.
    appState: { viewBackgroundColor: "transparent", currentItemStrokeColor: strokeColor },
    captureUpdate: CaptureUpdateAction.NEVER,
  });
  origins = new Map();
  owners = new Map();
  staged = new Map();
  known = new Map();
  showChanges(new Set(annotations.keys()), new Map());
  annotations.observeDeep(onDocumentChange);
  api!.history.clear();
  loaded = true;
  pinViewport();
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
      for (const [key, anchor] of Object.entries(message.anchors)) staged.set(key, anchor);
      dirty = true;
      void save().then(() => {
        if (mode === "browse") void renderUnits();
      });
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
