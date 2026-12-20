// Messages between the content script and the editor iframe. They travel over
// a MessagePort the content script hands the iframe after load. The iframe
// accepts the port only with a token it got from the service worker, so the
// page can't connect in its place.

export type Mode = "off" | "browse" | "annotate" | "capture";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Ties an annotation to a page element by what it says, modeled on the W3C
 * Web Annotation text-quote selector: a quote from the element, the text
 * around it, and its tag. It holds no path through the page, so another copy
 * of the page with more or less content, other ids, or another width still
 * finds the element.
 */
export interface Anchor {
  tag: string;
  // The first 64 characters of the element's text, whitespace collapsed or,
  // for an image or icon without text, its alt, aria-label or title, or the
  // path of its file.
  exact: string;
  // Up to 32 characters of the page's text just before and just after the
  // element, which pick between elements with the same quote.
  prefix: string;
  suffix: string;
  // For a drawing over the element's text, the character under its centre,
  // counted in non-whitespace UTF-16 units from the start of the text.
  offset?: number;
  // The offset of the annotation's top-left corner from that character's
  // box or, without one, the element's border box, in CSS pixels.
  dx: number;
  dy: number;
}

/**
 * An annotation is a top-level Excalidraw group, or one ungrouped element.
 * Scene coordinates equal document coordinates, because the editor keeps the
 * canvas at zoom 1 and scrolled with the page.
 */
export interface UnitBounds {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RenderedUnit {
  key: string;
  anchor: Anchor | null;
  // Document position of the annotation's top-left corner, used when it has
  // no anchor or the anchor can't be found.
  x: number;
  y: number;
  // The bitmap extends this far past the annotation on each side.
  pad: number;
  // CSS size of the bitmap.
  width: number;
  height: number;
  bitmap: ImageBitmap;
}

export interface KeyInfo {
  code: string;
  key: string;
  altKey: boolean;
  shiftKey: boolean;
  typing: boolean;
}

/**
 * The drawing tools the toolbar offers. Excalidraw's own shortcuts reach the
 * rest. "eraser" is Excalidraw's, which erases whole elements; "partialEraser"
 * is the editor's own, which cuts only the touched part of pen strokes.
 */
export const TOOLS = ["selection", "rectangle", "ellipse", "arrow", "freedraw", "text", "partialEraser", "eraser"] as const;
export type Tool = (typeof TOOLS)[number];

// Excalidraw's own palette. Red comes first: it's the default, because black
// disappears on dark pages and blends with text on light ones.
export const STROKE_COLORS = [
  { name: "Red", value: "#e03131" },
  { name: "Orange", value: "#f08c00" },
  { name: "Blue", value: "#1971c2" },
  { name: "Green", value: "#2f9e44" },
  { name: "Black", value: "#1e1e1e" },
  { name: "White", value: "#ffffff" },
];

/**
 * Where someone's pointer is: its document position, and the page element
 * under it, so another window of another width points at the same content.
 * The anchor is null over the bare page.
 */
export interface Cursor {
  x: number;
  y: number;
  anchor: Anchor | null;
}

export type ToEditor =
  | { type: "page" }
  // The room panel's end of a channel to the editor. The content script
  // passes it on and keeps no end, so it never sees what goes over it.
  | { type: "panel"; port: MessagePort }
  // The user's pointer on the page, anchored, or null once it leaves.
  | { type: "cursor"; cursor: Cursor | null }
  // Where other people's cursors are in this window, by peer, from "cursors".
  | { type: "cursorPositions"; positions: Record<string, Point> }
  | { type: "tool"; tool: Tool }
  // Also recolors the selection.
  | { type: "color"; color: string }
  | { type: "history"; action: "undo" | "redo" }
  | { type: "mode"; mode: Mode }
  // Window scroll, and the document position of each anchor, or null when
  // it can't be found.
  | { type: "view"; scrollX: number; scrollY: number; anchors: Record<string, Point | null> }
  | { type: "anchored"; anchors: Record<string, Anchor | null> }
  // rect is in document coordinates.
  | { type: "capture"; dataUrl: string; rect: Rect };

/** What the toolbar asks of the editor. */
export type EditAction = Extract<ToEditor, { type: "tool" | "color" | "history" }>;

export type ToPage =
  // The page's scene has loaded; the editor can take input.
  | { type: "ready" }
  // The page got its first annotation from another tab or its room, so a
  // tab with the overlay off shows it.
  | { type: "show" }
  // Sharing stopped, and the room panel says why: open the toolbar.
  | { type: "notice" }
  // Whether the page is in a room, so the content script anchors the user's
  // pointer for the room. It never learns which room.
  | { type: "room"; shared: boolean }
  // The user pressed on the canvas, which closes the room panel's popover.
  | { type: "press" }
  // The user's pointer in Annotate mode, in document coordinates, to anchor.
  | { type: "pointer"; point: Point | null }
  // Other people's cursors, by peer, to place in this window's layout.
  | { type: "cursors"; cursors: Record<string, Cursor> }
  | { type: "anchors"; anchors: Record<string, Anchor | null> }
  | { type: "anchorRequest"; units: UnitBounds[] }
  | { type: "render"; units: RenderedUnit[] }
  | { type: "wheel"; deltaX: number; deltaY: number; clientX: number; clientY: number }
  | { type: "key"; info: KeyInfo }
  // The active tool, or null for one the toolbar doesn't show, and the pen color.
  | { type: "style"; tool: Tool | null; color: string };

export const CONNECT_MESSAGE = "doodlepin:connect";

export const EDITOR_PATH = "src/editor/editor.html";

// The room panel: the toolbar's people and Share button, and its popover.
// It's an extension page in an iframe, like the editor, because it shows the
// share link and people's names, which the page must never read.
export const PANEL_PATH = "src/panel/panel.html";
export const PANEL_CONNECT_MESSAGE = "doodlepin:panel";

// Asks before joining a room from a share link. It isn't web-accessible, so
// no page can frame it or open it.
export const JOIN_PATH = "src/join/join.html";

/** How the room is doing, as the panel shows it. */
export type RoomStatus =
  | "connecting"
  | "live"
  // Too many people are in it; the editor keeps trying.
  | "full"
  // These stop sharing.
  | "tooBig"
  | "gone"
  | "outdated"
  | "broken"
  // Sharing on would publish a drawing without its image, or one others
  // can't build on.
  | "imageNotShared"
  | "imageMissing";

export interface Person {
  id: string;
  name: string;
  color: string;
  me: boolean;
}

export interface PanelState {
  // The editor has loaded the page, so the panel can share it.
  ready: boolean;
  name: string | null;
  // Set while the page is in a room.
  link: string | null;
  status: RoomStatus | null;
  // Sharing stopped and no panel has shown why yet: the panel opens its
  // popover and answers "seen". It stays set until then, so a panel that
  // mounts later, such as when the toolbar unminimizes, still shows it.
  notice: boolean;
  // This browser first, then everyone else in the room, once each.
  people: Person[];
}

export type ToPanel =
  | { type: "state"; state: PanelState }
  | { type: "joined"; name: string; color: string }
  | { type: "failed"; message: string };

export type FromPanel =
  // Shares the page, first setting the user's name when given.
  | { type: "share"; name?: string }
  | { type: "leave" }
  // The panel showed the notice.
  | { type: "seen" };

/** What the panel tells the content script, which sizes its frame. */
export interface PanelSize {
  // The part in the toolbar's row.
  barWidth: number;
  // The whole frame, which grows below the toolbar while the popover is open.
  width: number;
  height: number;
}

/**
 * Where the panel may grow, from the content script: which side of the
 * toolbar slot the popover lines up with, whether it opens above the
 * toolbar, and how tall the whole frame may get there.
 */
export interface PanelPlace {
  side: "left" | "right";
  up: boolean;
  maxHeight: number;
}

/** What the panel sends the content script, apart from its size: a key the overlay may act on. */
export type PanelKey = { type: "key"; info: KeyInfo };
