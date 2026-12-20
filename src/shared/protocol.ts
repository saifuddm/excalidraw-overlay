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

export type ToEditor =
  | { type: "page" }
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
  | { type: "anchors"; anchors: Record<string, Anchor | null> }
  | { type: "anchorRequest"; units: UnitBounds[] }
  | { type: "render"; units: RenderedUnit[] }
  | { type: "wheel"; deltaX: number; deltaY: number; clientX: number; clientY: number }
  | { type: "key"; info: KeyInfo }
  // The active tool, or null for one the toolbar doesn't show, and the pen color.
  | { type: "style"; tool: Tool | null; color: string };

export const CONNECT_MESSAGE = "doodlepin:connect";

export const EDITOR_PATH = "src/editor/editor.html";
