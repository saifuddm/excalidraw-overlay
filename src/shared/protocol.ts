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
 * Ties an annotation to a page element. dx and dy are the offset of the
 * annotation's top-left corner from the element's border box, in CSS pixels.
 */
export interface Anchor {
  selector: string;
  tag: string;
  // The element's text or, for an image or icon without any, its label or
  // file path.
  text: string;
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

export type ToEditor =
  | { type: "page" }
  | { type: "mode"; mode: Mode }
  // Window scroll, and the document position of each anchor, or null when
  // it can't be found.
  | { type: "view"; scrollX: number; scrollY: number; anchors: Record<string, Point | null> }
  | { type: "anchored"; anchors: Record<string, Anchor | null> }
  // rect is in document coordinates.
  | { type: "capture"; dataUrl: string; rect: Rect };

export type ToPage =
  // The page's scene has loaded; the editor can take input.
  | { type: "ready" }
  | { type: "anchors"; anchors: Record<string, Anchor | null> }
  | { type: "anchorRequest"; units: UnitBounds[] }
  | { type: "render"; units: RenderedUnit[] }
  | { type: "wheel"; deltaX: number; deltaY: number; clientX: number; clientY: number }
  | { type: "key"; info: KeyInfo };

export const CONNECT_MESSAGE = "excalidraw-annotate:connect";

export const EDITOR_PATH = "src/editor/editor.html";
