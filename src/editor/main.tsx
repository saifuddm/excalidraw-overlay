import {
  CaptureUpdateAction,
  Excalidraw,
  exportToCanvas,
  getCommonBounds,
  getSceneVersion,
  newElementWith,
  restoreElements,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFileData,
  Collaborator,
  ExcalidrawImperativeAPI,
  NormalizedZoomValue,
  SocketId,
} from "@excalidraw/excalidraw/types";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import { foldPage, leaveRoom, roomOf, savePage, setRoomIf, type RoomRecord } from "../shared/pageStore";
import { cleanName, colorOf, getProfile, onProfileChange, setName, type Profile } from "../shared/profile";
import {
  CONNECT_MESSAGE,
  type Anchor,
  type Cursor,
  type FromPanel,
  type Mode,
  type PanelState,
  type Person,
  type Point,
  type RoomStatus,
  type RenderedUnit,
  STROKE_COLORS,
  type ToEditor,
  type ToPage,
  type Tool,
  TOOLS,
  type UnitBounds,
} from "../shared/protocol";
import { ROOM_ID } from "../../server/src/protocol";
import { buildCaptureGroupElements, createCaptureFileData } from "./captureUtils";
import { cutStrokes } from "./eraser";
import { randomKey, shareLink } from "../shared/shareLink";
import { createRoom, joinRoom, type Presence, type Room } from "./room";

const RENDER_PAD = 8;
const ANCHOR_DELAY_MS = 200;

let api: ExcalidrawImperativeAPI | null = null;
let port: MessagePort | null = null;
let url: string | null = null;
let mode: Mode = "off";
let loaded = false;

// The page's annotations are its saved data: one Yjs document per page with
// two maps.
// - annotations: each annotation's frame, by unit key. Its origin is where
//   its anchor element is plus the anchor's (dx, dy), or (x, y) without an
//   anchor or when the anchor can't be found.
// - elements: the Excalidraw elements by id, each naming its annotation and
//   positioned relative to that annotation's origin.
// The scene is built from the document for this window's layout, so moving
// annotations to their anchors never changes what's saved. An element names
// its annotation in the same value as its position, so edits that merge
// concurrently can't leave it in two annotations or in none.
let doc = new Y.Doc();
let annotations = doc.getMap<Frame>("annotations");
let storedElements = doc.getMap<StoredElement>("elements");
// Marks the document changes this editor makes from the user's edits.
const LOCAL = Symbol("local");
// Marks changes from the page's room. This editor stores them, like its own:
// no other tab may have, and the room's copy needs the network.
const REMOTE = Symbol("remote");
// Those changes not yet stored.
let pending: Uint8Array[] = [];
let channel: BroadcastChannel | null = null;
// The page's room, when it's shared, and its record, which has the link's key.
let room: Room | null = null;
let roomRecord: RoomRecord | null = null;
// How the room is doing, or why sharing stopped, for the room panel.
let roomStatus: RoomStatus | null = null;
// Sharing stopped and no panel has said why yet.
let notice = false;
let creatingRoom = false;
// The room panel in the toolbar, while the toolbar shows it.
let panel: MessagePort | null = null;
let profile: Profile = { id: "", name: null };
const profileReady = getProfile().then((loaded) => (profile = loaded));
// A name set in another tab or on the join page.
onProfileChange((changed) => {
  profile = changed;
  room?.setPresence(ownPresence());
  updatePanel();
});
// Other editors in the room, by peer, and this user's anchored pointer,
// only while they annotate.
let peers = new Map<number, Presence>();
let ownCursor: Cursor | null = null;
// Whether the canvas shows other people's cursors.
let cursorsShown = false;
// The page load the room belongs to, and the latest read of the page's room.
let roomLoad = 0;
let roomRead = 0;
// Counts the page's room changes, so a share still waiting on the server
// gives way when the user stops or another tab's room wins meanwhile.
let roomChanges = 0;
// The version of each element when it last matched the document. A newer
// one is the user's edit, not yet written.
let matched = new Map<string, number>();
// Elements whose changes from elsewhere wait, because the user is editing
// them. The scene shows them once the user's edit is written or the gesture
// ends without one.
let deferred = new Set<string>();
// Whether the document has annotations, so the page hears when the first arrives.
let drawn = false;
let renderTimer = 0;
// Where each annotation's origin is in the scene.
let origins = new Map<string, Point>();
// The anchors the page was last told to find.
let postedAnchors: Record<string, Anchor | null> | null = null;
// Anchors from the page, written to the document on the next save.
let staged = new Map<string, Anchor | null>();
// Annotations edited since they were last anchored. Their edits are saved
// once their new anchors arrive, or at their page position if the tab
// leaves first, so storage never pairs an edit with an anchor it may have
// moved off.
let awaiting = new Set<string>();
// The bounds of each annotation when it was last anchored or moved to its
// anchor. Bounds that differ mean the user edited it, so it needs a new anchor.
let known = new Map<string, UnitBounds>();
let pageScroll: Point = { x: 0, y: 0 };
let savedVersion = -1;
// Whether the scene may have edits the document doesn't.
let dirty = false;
// Whether the user edited since a save was last scheduled.
let edited = false;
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
// The partial eraser's gesture: its pointer, where it last was, and the scene
// before it began.
let erasing: { pointerId: number; last: Point; before: readonly ExcalidrawElement[] } | null = null;
// Changes from elsewhere that arrive while erasing, shown once it ends:
// the erase becomes one undo step of the whole scene, which mustn't hold them.
let afterErasing = { keys: new Set<string>(), ids: new Set<string>() };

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

/**
 * Where an annotation sits. Its anchor's dx and dy are its origin's offset
 * from the anchor element, which only differs from its top-left corner once
 * its elements change; the origin stays put, so an edit writes only them.
 */
interface Frame {
  anchor: Anchor | null;
  // Its origin's page position when it was created or lost its anchor.
  x: number;
  y: number;
}

/** An element as stored: in its annotation, relative to the annotation's origin. */
type StoredElement = Record<string, unknown> & { annotation: string; x: number; y: number };

const anchorOf = (key: string) => annotations.get(key)?.anchor ?? null;

/** The annotations that have elements. Regrouping can leave others empty. */
const heldIn = (elements: Y.Map<StoredElement>) =>
  new Set([...elements.values()].map((element) => element.annotation));

/** Tells the page which anchors to find, when they change: finding them can be slow. */
function postAnchors() {
  const anchors = Object.fromEntries([...heldIn(storedElements)].map((key) => [key, anchorOf(key)]));
  if (same(anchors, postedAnchors)) return;
  postedAnchors = anchors;
  post({ type: "anchors", anchors });
}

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

/**
 * An element as stored in an annotation, without the version fields each
 * editor counts on its own.
 */
function toStored(element: ExcalidrawElement, annotation: string, origin: Point, previous?: StoredElement) {
  const stored: StoredElement = { ...element, annotation };
  for (const name of ["version", "versionNonce", "updated", "isDeleted"]) delete stored[name];
  // Moving out to the scene and back can change the last bits of a position.
  const kept = previous?.annotation === annotation ? previous : undefined;
  const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.01;
  stored.x = near(kept?.x, element.x - origin.x) ? kept!.x : element.x - origin.x;
  stored.y = near(kept?.y, element.y - origin.y) ? kept!.y : element.y - origin.y;
  return stored;
}

// Excalidraw's z-order: by fractional index, then id.
const byIndex = (a: ExcalidrawElement, b: ExcalidrawElement) =>
  a.index === b.index ? (a.id < b.id ? -1 : 1) : (a.index ?? "") < (b.index ?? "") ? -1 : 1;

/**
 * The elements in a drag, resize, rotation, new stroke or text edit, with
 * the rest of their annotations.
 */
function gestureIds() {
  const appState = api!.getAppState();
  const ids = new Set<string>();
  if (appState.newElement) ids.add(appState.newElement.id);
  if (appState.editingTextElement) ids.add(appState.editingTextElement.id);
  if (appState.selectedElementsAreBeingDragged || appState.isResizing || appState.isRotating) {
    for (const id of Object.keys(appState.selectedElementIds)) ids.add(id);
  }
  if (ids.size === 0) return ids;
  for (const elements of getUnits().values()) {
    if (elements.some((element) => ids.has(element.id))) for (const element of elements) ids.add(element.id);
  }
  return ids;
}

/**
 * Shows changes to the document in the scene: the annotations in keys, with
 * all their elements, and the elements in ids. These aren't the user's edits
 * here, so they stay out of undo history. Elements the user is editing keep
 * the user's version until it's written, which then wins.
 */
function showChanges(keys: Set<string>, ids: Set<string>) {
  if (!api) return;
  if (erasing) {
    for (const key of keys) afterErasing.keys.add(key);
    for (const id of ids) afterErasing.ids.add(id);
    return;
  }
  for (const key of keys) {
    // Another tab placed it, so it isn't waiting on this one.
    awaiting.delete(key);
    const frame = annotations.get(key);
    if (!frame) continue;
    // An anchored annotation keeps its place here, and moves when the page
    // reports where its anchor is. One that's new here, or has no anchor,
    // sits at its page position.
    if (!frame.anchor || !origins.has(key)) origins.set(key, { x: frame.x, y: frame.y });
    for (const [id, value] of storedElements) if (value.annotation === key) ids.add(id);
  }
  const scene = new Map(api.getSceneElementsIncludingDeleted().map((element) => [element.id, element]));
  const gesture = gestureIds();
  const changed: ExcalidrawElement[] = [];
  for (const id of ids) {
    const value = storedElements.get(id);
    const element = scene.get(id);
    if (element && !element.isDeleted && (gesture.has(id) || matched.get(id) !== element.version)) {
      deferred.add(id);
      ids.delete(id);
      continue;
    }
    if (!value) {
      if (element && !element.isDeleted) scene.set(id, newElementWith(element, { isDeleted: true }));
      continue;
    }
    const origin = origins.get(value.annotation)!;
    // A newer version than the scene's, so Excalidraw redraws it.
    const version = (element?.version ?? 0) + 1;
    matched.set(id, version);
    changed.push({ ...value, x: value.x + origin.x, y: value.y + origin.y, version } as unknown as ExcalidrawElement);
  }
  // restoreElements renumbers indices that aren't in order.
  changed.sort(byIndex);
  const restored = new Map(restoreElements(changed, null).map((element) => [element.id, element]));
  for (const element of changed) {
    // Keep what's stored, such as boundElements: null, which restoring turns
    // into []. Otherwise the next save would write it back as an edit.
    const filled = restored.get(element.id);
    if (filled) scene.set(element.id, { ...filled, ...element } as typeof filled);
  }
  api.updateScene({
    elements: [...scene.values()].sort(byIndex),
    captureUpdate: CaptureUpdateAction.NEVER,
  });
  for (const [key, elements] of getUnits()) {
    if (elements.some((element) => ids.has(element.id))) known.set(key, boundsOf(key, elements));
  }
  savedVersion = getSceneVersion(api.getSceneElementsIncludingDeleted());
  postAnchors();
  renderSoon();
}

/**
 * Shows the deferred changes to elements the user is no longer editing: the
 * gesture ended without an edit, or the edit is written, and wins.
 */
function showDeferred() {
  if (!api || deferred.size === 0) return;
  const gesture = gestureIds();
  const scene = new Map(api.getSceneElementsIncludingDeleted().map((element) => [element.id, element]));
  const ready = new Set<string>();
  for (const id of deferred) {
    const element = scene.get(id);
    if (gesture.has(id)) continue;
    // Deleted here: wait until the delete is written.
    if (!element || element.isDeleted ? storedElements.has(id) : matched.get(id) !== element.version) continue;
    deferred.delete(id);
    ready.add(id);
  }
  if (ready.size > 0) showChanges(new Set(), ready);
}

/** Redraws Browse mode soon, once for changes that arrive together. */
function renderSoon() {
  if (mode !== "browse" || renderTimer) return;
  renderTimer = window.setTimeout(() => {
    renderTimer = 0;
    void renderUnits();
  }, 100);
}

/** The images elements use. */
const imagesIn = (elements: Y.Map<StoredElement>) =>
  [...elements.values()].flatMap((element) => (typeof element.fileId === "string" ? [element.fileId] : []));

/**
 * Folds stored updates into one, with its annotation count, keeping the
 * images they use and those this tab's document uses. The folded state holds
 * only what's stored: this tab's document may hold changes another tab
 * broadcast but couldn't store, whose images aren't stored either.
 */
function fold(updates: Uint8Array[]) {
  const merged = new Y.Doc();
  for (const update of updates) Y.applyUpdate(merged, update);
  const elements = merged.getMap<StoredElement>("elements");
  return {
    state: Y.encodeStateAsUpdate(merged),
    count: heldIn(elements).size,
    fileIds: new Set([...imagesIn(elements), ...imagesIn(storedElements)]),
  };
}

/**
 * Shows changes another tab or the room made, as they arrive, and tells the
 * page when the first annotation arrives, so a tab with the overlay off
 * shows it.
 */
function onTransaction(transaction: Y.Transaction) {
  const wasDrawn = drawn;
  drawn = heldIn(storedElements).size > 0;
  if (transaction.origin === LOCAL) return;
  // The keys each map changed, which include deleted ones.
  const changed = (map: object) =>
    new Set([...(transaction.changed.get(map as never) ?? [])].filter((key) => key !== null));
  const keys = changed(annotations);
  const ids = changed(storedElements);
  if (keys.size > 0 || ids.size > 0) showChanges(keys, ids);
  if (drawn && !wasDrawn) post({ type: "show" });
}

/**
 * Writes the user's edits to the document. Elements are stored relative to
 * their annotation's origin, so moving annotations to their anchors writes
 * nothing, and editing one writes only its elements. Notes the images that
 * elements start using, which the save then stores.
 */
function writeEdits(departing: boolean) {
  const units = getUnits();
  const earlier = pending.length;
  const newFileIds = new Set<string>();
  doc.transact(() => {
    for (const [key, elements] of units) {
      const bounds = boundsOf(key, elements);
      const previous = known.get(key);
      // Edited since its anchor was requested, so a staged one is stale.
      const edited = !previous || moved(previous, bounds);
      if (edited) {
        staged.delete(key);
        awaiting.add(key);
      }
      if (awaiting.has(key) && !staged.has(key) && !departing) continue;
      const frame = annotations.get(key);
      // A unit can take the key of an annotation it doesn't hold, as when
      // ungrouping. Like a new one, it starts at its top-left corner.
      const held = frame && elements.some((element) => storedElements.get(element.id)?.annotation === key);
      const origin = held ? origins.get(key)! : { x: bounds.x, y: bounds.y };
      origins.set(key, origin);
      // A tab that's leaving won't hear the new anchors it waits for, so it
      // saves those annotations where they are on the page.
      if (!held || staged.has(key) || (departing && awaiting.has(key))) {
        const anchor = staged.get(key);
        if (staged.delete(key)) awaiting.delete(key);
        // The page measured the anchor from the bounds it was sent, which
        // the user may have reached mid-gesture; the frame keeps it from the origin.
        const fromOrigin = anchor
          ? { ...anchor, dx: anchor.dx + origin.x - previous!.x, dy: anchor.dy + origin.y - previous!.y }
          : null;
        // Over blank page, it stays where it is in this window.
        const next: Frame =
          fromOrigin && held ? { ...frame, anchor: fromOrigin } : { anchor: fromOrigin, x: origin.x, y: origin.y };
        if (!same(frame, next)) annotations.set(key, next);
      }
      for (const element of elements) {
        // The document has a newer version, deferred while the user edits.
        if (deferred.has(element.id) && matched.get(element.id) === element.version) continue;
        const value = storedElements.get(element.id);
        const next = toStored(element, key, origin, value);
        matched.set(element.id, element.version);
        if (same(value, next)) continue;
        storedElements.set(element.id, next);
        // Another tab may have deleted the image since, as with an undone
        // delete or a copy, so a new use stores it again.
        if (element.type === "image" && element.fileId && value?.fileId !== element.fileId) {
          newFileIds.add(element.fileId);
        }
      }
    }
    // Annotations stay, even when empty: a concurrent edit may still name one.
    const live = new Set([...units.values()].flat().map((element) => element.id));
    for (const [id, value] of [...storedElements]) {
      if (live.has(id)) continue;
      if (value.fileId) releasedImage = true;
      storedElements.delete(id);
    }
    for (const key of awaiting) if (!units.has(key)) awaiting.delete(key);
  }, LOCAL);
  postAnchors();
  showDeferred();
  if (pending.length === earlier) return;
  for (const id of newFileIds) unsavedFileIds.add(id);
  // Other tabs and the room hear each change once, now, since a closing tab
  // may not get to store it first, and the room stores it too. The images
  // come along, so they show at once; the room gets them first.
  const files = api!.getFiles();
  const update = Y.mergeUpdates(pending.slice(earlier));
  channel?.postMessage({
    update,
    files: [...newFileIds].flatMap((id) => (files[id] ? [files[id]] : [])),
  });
  room?.send(update);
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
    appState.newElement ||
    erasing
  ) {
    return;
  }
  const units = getUnits();
  const shifts = new Map<string, Point>();
  for (const [key, position] of Object.entries(positions)) {
    const anchor = anchorOf(key);
    const origin = origins.get(key);
    if (!anchor || !position || !origin) continue;
    // Edited since it was anchored: it's waiting for a new anchor.
    const unit = units.get(key);
    const bounds = unit && boundsOf(key, unit);
    const previous = known.get(key);
    if (bounds && (!previous || moved(previous, bounds))) continue;
    const dx = position.x + anchor.dx - origin.x;
    const dy = position.y + anchor.dy - origin.y;
    if (Math.abs(dx) <= 0.5 && Math.abs(dy) <= 0.5) continue;
    shifts.set(key, { x: dx, y: dy });
    origins.set(key, { x: origin.x + dx, y: origin.y + dy });
    if (bounds) known.set(key, { ...bounds, x: bounds.x + dx, y: bounds.y + dy });
  }
  if (shifts.size === 0) return;
  // An element moves with its annotation, or, before it's saved, its unit.
  const unitOf = new Map<string, string>();
  for (const [key, elements] of units) {
    for (const element of elements) unitOf.set(element.id, key);
  }
  api.updateScene({
    elements: api.getSceneElementsIncludingDeleted().map((element) => {
      const shift = shifts.get(storedElements.get(element.id)?.annotation ?? unitOf.get(element.id) ?? "");
      if (!shift) return element;
      const next = newElementWith(element, { x: element.x + shift.x, y: element.y + shift.y });
      if (matched.get(element.id) === element.version) matched.set(element.id, next.version);
      return next;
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
    awaiting.add(key);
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
 * scene dirty, so the next change or tab switch tries again. departing is
 * for a tab that's hiding, closing or changing pages.
 */
function save(departing = false) {
  window.clearTimeout(saveTimer);
  saving = saving.then(() => saveNow(departing)).then(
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

function saveSoon() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void save());
}

async function saveNow(departing: boolean) {
  if (!api || !url || !loaded) return;
  if (dirty || (departing && awaiting.size > 0)) {
    dirty = false;
    writeEdits(departing);
  }
  // A tab that only shows annotations from other tabs has nothing to store.
  if (pending.length === 0 && unsavedFileIds.size === 0) return;
  // Changes from the room can arrive while this one stores.
  const updates = pending.length;
  const fileIds = [...unsavedFileIds];
  const files = api.getFiles();
  const newFiles = fileIds.flatMap((id) => (files[id] ? [files[id]] : []));
  const count = heldIn(storedElements).size;
  try {
    await savePage(url, updates > 0 ? Y.mergeUpdates(pending.slice(0, updates)) : null, count, newFiles);
  } catch (error) {
    dirty = true;
    throw error;
  }
  pending = pending.slice(updates);
  for (const id of fileIds) unsavedFileIds.delete(id);
  // Fold to delete images nothing uses, and to confirm that no other tab's
  // annotations remain when this one has none left.
  if (releasedImage || count === 0) {
    releasedImage = false;
    foldPage(url, fold).catch((error: unknown) =>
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

/** The page URL the tab shows now, and the connection token, from the service worker. */
async function hello() {
  return (await chrome.runtime.sendMessage({ type: "EDITOR_HELLO" })) as { url: string; token: string } | undefined;
}

// Statuses after which the room no longer syncs.
const STOPS = new Set<RoomStatus>(["tooBig", "gone", "outdated", "broken", "imageNotShared", "imageMissing"]);

/** Tells the room panel what to show: the link, the people here, and how the room is doing. */
function updatePanel() {
  if (!panel) return;
  const people: Person[] = [{ id: profile.id, name: profile.name ?? "You", color: colorOf(profile.id), me: true }];
  // The same person's other tabs show once.
  const seen = new Set([profile.id]);
  for (const peer of peers.values()) {
    if (seen.has(peer.id)) continue;
    seen.add(peer.id);
    people.push({ id: peer.id, name: peer.name, color: colorOf(peer.id), me: false });
  }
  const state: PanelState = {
    ready: loaded && url !== null,
    name: profile.name,
    link: roomRecord && url ? shareLink({ ...roomRecord, site: url }) : null,
    status: roomStatus,
    notice,
    people,
  };
  panel.postMessage({ type: "state", state });
}

const ownPresence = (): Presence => ({ id: profile.id, name: profile.name ?? "Someone", cursor: ownCursor });

/**
 * Asks the page to place other people's cursors, which show only in
 * Annotate mode, on the editor's canvas. An empty set clears them.
 */
function showCursors() {
  const cursors: Record<string, Cursor> = {};
  if (mode === "annotate") {
    for (const [peer, presence] of peers) {
      if (presence.cursor && presence.id !== profile.id) cursors[peer] = presence.cursor;
    }
  }
  const any = Object.keys(cursors).length > 0;
  if (!any && !cursorsShown) return;
  cursorsShown = any;
  post({ type: "cursors", cursors });
}

/** Shows other people's cursors, with their names, where the page placed them. */
function placeCursors(positions: Record<string, Point>) {
  const collaborators = new Map<SocketId, Collaborator>();
  for (const [peer, point] of Object.entries(positions)) {
    const presence = peers.get(Number(peer));
    if (!presence) continue;
    // Excalidraw colors the cursor from its id, as colorOf does.
    collaborators.set(peer as SocketId, {
      id: presence.id,
      socketId: peer as SocketId,
      username: presence.name,
      pointer: { x: point.x, y: point.y, tool: "pointer" },
    });
  }
  api?.updateScene({ collaborators, captureUpdate: CaptureUpdateAction.NEVER });
}

/**
 * Makes the loaded page sync with this room, or with none. Every room
 * change goes through here: it does nothing for the room the page is
 * already in, and closes the last connection before opening another, so no
 * socket outlives its record.
 */
function switchRoom(record: RoomRecord | null) {
  if ((record?.room ?? null) === (roomRecord?.room ?? null)) return;
  roomChanges++;
  room?.close();
  room = null;
  roomRecord = null;
  roomStatus = null;
  notice = false;
  peers = new Map();
  ownCursor = null;
  showCursors();
  if (record && url && ROOM_ID.test(record.room)) connectRoom(record);
  post({ type: "room", shared: room !== null });
  updatePanel();
}

function connectRoom(record: RoomRecord) {
  const roomDoc = doc;
  const pageUrl = url!;
  roomRecord = record;
  roomLoad = loadId;
  // Hooks of a room the page has since left do nothing.
  room = joinRoom(record.room, roomDoc, {
    files: () => api!.getFiles(),
    receive(update, files) {
      api!.addFiles(files);
      // Store the images an element starts using with the update, so
      // storage never holds an element without its image: downloaded ones,
      // and ones still on screen that folding may have deleted from storage,
      // as when the room undoes a delete.
      const elements = roomDoc.getMap<StoredElement>("elements");
      const used = new Set<string>(files.map((file) => file.id));
      const onElements = (event: Y.YMapEvent<StoredElement>) =>
        event.changes.keys.forEach((change, id) => {
          const fileId = elements.get(id)?.fileId;
          const before = (change.oldValue as StoredElement | undefined)?.fileId;
          if (typeof fileId === "string" && fileId !== before) used.add(fileId);
        });
      elements.observe(onElements);
      try {
        Y.applyUpdate(roomDoc, update, REMOTE);
      } finally {
        elements.unobserve(onElements);
      }
      for (const id of used) unsavedFileIds.add(id);
      // A replay that changes nothing can still bring images storage lacks.
      if (files.length > 0) saveSoon();
    },
    presence(peer, presence, isNew) {
      if (roomRecord !== record) return;
      const before = peers.get(peer);
      if (presence) peers.set(peer, presence);
      else peers.delete(peer);
      if (isNew && presence && presence.id !== profile.id) {
        panel?.postMessage({ type: "joined", name: presence.name, color: colorOf(presence.id) });
      }
      // A moving cursor changes nothing the panel shows.
      if (!before || !presence || before.id !== presence.id || before.name !== presence.name) updatePanel();
      showCursors();
    },
    status(status) {
      if (roomRecord !== record) return;
      // The server has no such room: forget it, so loading the page stops trying.
      if (status === "gone") {
        switchRoom(null);
        leaveRoom(pageUrl, record.room).catch((error: unknown) => console.error("Doodlepin: couldn't forget the room", error));
      }
      roomStatus = status;
      if (STOPS.has(status)) {
        // Say why in the room panel, opening the toolbar if it's off.
        notice = true;
        post({ type: "notice" });
      }
      updatePanel();
    },
  });
  room.setPresence(ownPresence());
}

/** Syncs with whichever room storage has for the page now: on load, and after another tab or the join page changed it. */
async function recheckRoom() {
  const read = ++roomRead;
  const id = loadId;
  if (!loaded || !url) return;
  let record: RoomRecord | null;
  try {
    record = await roomOf(url);
  } catch (error) {
    console.error("Doodlepin: couldn't read the page's room", error);
    return;
  }
  // A later read, or another page, wins.
  if (read === roomRead && id === loadId && loaded) switchRoom(record);
}

/** Creates a room for the page and joins it, unless another tab shared it first; the panel then shows the link. */
async function share(name?: string) {
  const id = loadId;
  const pageUrl = url;
  // Already sharing: that one shows its link.
  if (creatingRoom) return;
  if (!loaded || !pageUrl) {
    panel?.postMessage({ type: "failed", message: "The page is still loading. Try again in a moment." });
    return;
  }
  creatingRoom = true;
  try {
    // The tab may show another page already: a single-page app can change
    // the URL a moment before the content script notices. Share only the
    // page the person sees.
    const page = await hello();
    if (id !== loadId || page?.url !== pageUrl) throw new PageChanged();
    if (name !== undefined && cleanName(name)) {
      await setName(name);
      profile = { ...profile, name: cleanName(name) };
      room?.setPresence(ownPresence());
    }
    if (roomRecord) return;
    const changes = roomChanges;
    const created = { room: await createRoom(), key: randomKey() };
    if (id !== loadId) throw new PageChanged();
    // Another tab's room won, or the user stopped sharing, meanwhile.
    if (roomChanges !== changes) return;
    // Another tab may have shared the page and this one not heard yet:
    // then its room wins.
    const record = await setRoomIf(pageUrl, null, created);
    if (id !== loadId || roomChanges !== changes) return;
    switchRoom(record);
    // Open tabs of the page join too.
    channel?.postMessage({ room: true });
  } catch (error) {
    const changed = error instanceof PageChanged;
    if (!changed) console.error("Doodlepin: couldn't share", error);
    panel?.postMessage({
      type: "failed",
      message: changed
        ? "The page changed before it was shared. Nothing was shared; try again."
        : "Couldn't create a link. Check your connection and try again.",
    });
  } finally {
    creatingRoom = false;
    updatePanel();
  }
}

class PageChanged extends Error {}

/** Takes the page out of its room on this browser. Its drawings stay. */
async function leave() {
  const record = roomRecord;
  const pageUrl = url;
  const pageChannel = channel;
  if (!record || !pageUrl) return;
  switchRoom(null);
  await leaveRoom(pageUrl, record.room);
  pageChannel?.postMessage({ room: true });
}

function handlePanel(message: FromPanel) {
  if (message?.type === "share") void share(typeof message.name === "string" ? message.name : undefined);
  else if (message?.type === "leave") void leave();
  else if (message?.type === "seen") notice = false;
}

async function loadCurrentPage() {
  const id = ++loadId;
  if (loaded) await save(true);
  loaded = false;
  channel?.close();
  channel = null;
  switchRoom(null);
  roomStatus = null;
  notice = false;
  const page = await hello();
  const nextUrl = page?.url ?? null;
  const nextDoc = new Y.Doc();
  // Images from other tabs that arrive before the scene is up.
  const received: BinaryFileData[] = [];
  // Listen before reading storage, so no edit from another tab falls between.
  const nextChannel = nextUrl ? new BroadcastChannel(`doodlepin:${nextUrl}`) : null;
  if (nextChannel) {
    nextChannel.onmessage = ({
      data,
    }: MessageEvent<{ update: Uint8Array; files: BinaryFileData[] } | { room: true }>) => {
      // Another tab or the join page put the page in a room, or took it out.
      if ("room" in data && data.room === true) {
        if (doc === nextDoc) void recheckRoom();
        return;
      }
      if (!("update" in data) || !(data.update instanceof Uint8Array) || !Array.isArray(data.files)) return;
      // Images first, so the elements that use them show them.
      if (doc === nextDoc) api?.addFiles(data.files);
      else received.push(...data.files);
      Y.applyUpdate(nextDoc, data.update);
    };
  }
  const files = nextUrl
    ? await foldPage(nextUrl, (updates) => {
        for (const update of updates) Y.applyUpdate(nextDoc, update);
        const folded = fold(updates);
        // Keep images of changes other tabs broadcast, which aren't stored yet.
        for (const id of imagesIn(nextDoc.getMap("elements"))) folded.fileIds.add(id);
        return folded;
      })
    : [];
  await Promise.all([apiReady, profileReady]);
  // A later navigation started its own load.
  if (id !== loadId) {
    nextChannel?.close();
    return;
  }
  url = nextUrl;
  doc = nextDoc;
  annotations = doc.getMap("annotations");
  storedElements = doc.getMap("elements");
  channel = nextChannel;
  pending = [];
  unsavedFileIds = new Set();
  releasedImage = false;
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === LOCAL) {
      pending.push(update);
    } else if (origin === REMOTE) {
      // Yjs passes only what was new here: a change another tab already
      // sent over the channel, and stores itself, isn't stored twice.
      pending.push(update);
      saveSoon();
    }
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
  staged = new Map();
  awaiting = new Set();
  known = new Map();
  matched = new Map();
  deferred = new Set();
  // An erase begun on the last page would put back its scene when it ends.
  erasing = null;
  afterErasing = { keys: new Set(), ids: new Set() };
  postedAnchors = null;
  showChanges(new Set(annotations.keys()), new Set(storedElements.keys()));
  drawn = heldIn(storedElements).size > 0;
  doc.on("afterTransaction", onTransaction);
  api!.history.clear();
  loaded = true;
  pinViewport();
  post({ type: "ready" });
  if (mode === "browse") void renderUnits();
  updatePanel();
  // Joins once the stored drawings are loaded, so it sends the room what it
  // lacks. It reads the room now, after the channel listens for this page,
  // so a tab that shares or leaves meanwhile isn't missed.
  void recheckRoom();
}

function handleMessage(message: ToEditor) {
  switch (message.type) {
    case "page":
      void loadCurrentPage();
      return;
    case "panel":
      // A new panel replaces the last, which the toolbar dropped.
      panel = message.port;
      panel.onmessage = ({ data }: MessageEvent<FromPanel>) => handlePanel(data);
      updatePanel();
      return;
    case "cursor":
      // Only while annotating, and only for the page the room is for: a
      // sample can come from before a navigation.
      if (!room || roomLoad !== loadId || mode !== "annotate") return;
      ownCursor = message.cursor;
      room.setPresence(ownPresence());
      return;
    case "cursorPositions":
      placeCursors(message.positions);
      return;
    case "tool":
      api?.setActiveTool(
        message.tool === "partialEraser" ? { type: "custom", customType: message.tool } : { type: message.tool },
      );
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
      if (room) showCursors();
      // The room sees the user's pointer only while they annotate: in Browse
      // it would send the text of whatever they read.
      if (mode !== "annotate" && ownCursor) {
        ownCursor = null;
        room?.setPresence(ownPresence());
      }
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

window.addEventListener("pointerdown", (event) => event.isTrusted && post({ type: "press" }), true);

// The pointer left the editor, for the window or the toolbar.
document.documentElement.addEventListener("pointerleave", () => {
  if (room && mode === "annotate") post({ type: "pointer", point: null });
});

const partialEraserActive = () => {
  const tool = api?.getAppState().activeTool;
  return tool?.type === "custom" && tool.customType === "partialEraser";
};

const scenePoint = (event: PointerEvent): Point => {
  const { x, y } = viewportCoordsToSceneCoords(event, api!.getAppState());
  return { x, y };
};

/** Cuts the pen strokes the partial eraser crossed on its way to this event. */
function eraseTo(event: PointerEvent) {
  if (!api || !erasing) return;
  const point = scenePoint(event);
  const next = cutStrokes(api.getSceneElementsIncludingDeleted(), erasing.last, point);
  erasing.last = point;
  // The whole gesture becomes one undo step when it ends.
  if (next) api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.EVENTUALLY });
}

/** Ends the partial eraser's gesture, as one undo step, which onChange then saves. */
function finishErasing() {
  if (!api || !erasing) return;
  const { before } = erasing;
  erasing = null;
  document.body.classList.remove("gesturing");
  const after = api.getSceneElementsIncludingDeleted();
  if (after !== before) {
    // Excalidraw records only changes it saw committed, and the cuts were
    // not. So the scene goes back to where the gesture began, unrecorded,
    // then to its end, recorded.
    api.updateScene({ elements: before, captureUpdate: CaptureUpdateAction.NEVER });
    api.updateScene({ elements: after, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
  }
  const { keys, ids } = afterErasing;
  afterErasing = { keys: new Set(), ids: new Set() };
  if (keys.size > 0 || ids.size > 0) showChanges(keys, ids);
}

// The partial eraser is a custom tool, which Excalidraw leaves to its host:
// the editor takes the canvas's pointer events while it's active.
window.addEventListener(
  "pointerdown",
  (event) => {
    const appState = api?.getAppState();
    // A pointer can go without its pointerup, as when released off the window.
    finishErasing();
    if (!appState || !partialEraserActive() || event.button !== 0) return;
    if (!(event.target instanceof HTMLCanvasElement)) return;
    // With a pen in use, a resting hand doesn't erase, as it doesn't draw.
    if (appState.penMode && event.pointerType === "touch") return;
    event.preventDefault();
    event.stopPropagation();
    event.target.setPointerCapture(event.pointerId);
    const point = scenePoint(event);
    erasing = { pointerId: event.pointerId, last: point, before: api!.getSceneElementsIncludingDeleted() };
    document.body.classList.add("gesturing");
    eraseTo(event);
  },
  true,
);
window.addEventListener(
  "pointermove",
  (event) => {
    if (erasing?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (event.buttons === 0) return finishErasing();
    for (const each of event.getCoalescedEvents?.() ?? [event]) eraseTo(each);
  },
  true,
);
for (const type of ["pointerup", "pointercancel"]) {
  window.addEventListener(
    type,
    (event) => {
      if (erasing?.pointerId !== (event as PointerEvent).pointerId) return;
      event.stopPropagation();
      finishErasing();
    },
    true,
  );
}

// Usually fires before a tab closes, giving the save time to finish.
document.addEventListener("visibilitychange", () => void save(document.hidden));
window.addEventListener("pagehide", () => void save(true));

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
    // The room hears where the user points, anchored by the page.
    onPointerUpdate={({ pointer }) => {
      if (room && loaded && mode === "annotate") post({ type: "pointer", point: { x: pointer.x, y: pointer.y } });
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
        const { activeTool } = appState;
        const type = activeTool.type === "custom" ? activeTool.customType : activeTool.type;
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
        Boolean(erasing || appState.newElement || appState.selectedElementsAreBeingDragged || appState.isResizing),
      );
      document.body.classList.toggle("partial-eraser", partialEraserActive());
      if (!loaded) return;
      const version = getSceneVersion(elements);
      if (version !== savedVersion) {
        savedVersion = version;
        dirty = true;
        edited = true;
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
        appState.editingTextElement ||
        erasing;
      // Only an edit: after a failed save, the warning itself changes the
      // app state, and saving on that would retry in a loop.
      if (edited && !gesture) {
        edited = false;
        // Ask for anchors as the gesture ends, since edits wait for them.
        window.clearTimeout(anchorTimer);
        anchorEditedUnits();
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => void save());
      }
      // After the check above, which would miss an edit the scene took in
      // while showing these.
      if (!gesture) showDeferred();
    }}
  />,
);
