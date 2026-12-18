import type { Anchor, Point, UnitBounds } from "../shared/protocol";

/** Marks every element the extension adds to the page. */
export const OVERLAY_ATTRIBUTE = "data-excalidraw-annotate";

const isOverlay = (element: Element) =>
  element.closest(`[${OVERLAY_ATTRIBUTE}]`) !== null;

/** The first 64 characters of an element's text, whitespace collapsed. */
function textOf(element: Element) {
  // Reads only as much text as it needs: a wrapper can hold megabytes.
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = "";
  while (walker.nextNode()) {
    text += walker.currentNode.nodeValue ?? "";
    if (text.replace(/\s+/g, " ").trim().length > 64) break;
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 64);
}

/**
 * What tells an element apart from its neighbours: its text or, for an
 * image or icon without text, its label or the path of its file. The path
 * leaves out the query, which signed and cache-busting URLs change.
 */
function labelOf(element: Element) {
  const text = textOf(element);
  if (text) return text;
  const label = ["alt", "aria-label", "title"]
    .map((name) => element.getAttribute(name)?.replace(/\s+/g, " ").trim())
    .find(Boolean);
  if (label) return label.slice(0, 64);
  const src = element.getAttribute("src");
  if (!src) return "";
  try {
    const url = new URL(src, document.baseURI);
    return /^https?:$/.test(url.protocol) ? url.pathname.slice(-64) : "";
  } catch {
    return "";
  }
}

/** A path from the nearest ancestor with an id, or from the body. */
function selectorFor(element: Element) {
  const segments: string[] = [];
  let current: Element | null = element;
  while (current && current !== document.body) {
    if (current.id) {
      segments.unshift(`#${CSS.escape(current.id)}`);
      return segments.join(">");
    }
    let index = 1;
    for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.tagName === current.tagName) index += 1;
    }
    // localName keeps SVG's camelCase, such as foreignObject, which
    // selectors match case-sensitively.
    segments.unshift(`${current.localName}:nth-of-type(${index})`);
    current = current.parentElement;
  }
  segments.unshift("body");
  return segments.join(">");
}

export function documentPosition(element: Element): Point {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + window.scrollX, y: rect.top + window.scrollY };
}

/**
 * Anchors an annotation to the page element under its centre. Annotations
 * over the bare page, or outside the viewport, get none and keep document
 * coordinates.
 */
export function createAnchor(bounds: UnitBounds): Anchor | null {
  const x = bounds.x + bounds.width / 2 - window.scrollX;
  const y = bounds.y + bounds.height / 2 - window.scrollY;
  let element = document.elementsFromPoint(x, y).find((hit) => !isOverlay(hit));
  // Shapes with no text or label, such as chart bars, can't be told apart
  // when the page re-renders them. Anchor to the nearest ancestor that can,
  // like the chart itself, so the drawing keeps its spot on it.
  while (element?.parentElement && !element.id && !labelOf(element)) {
    element = element.parentElement;
  }
  if (!element || element === document.body || element === document.documentElement) {
    return null;
  }
  const position = documentPosition(element);
  return {
    selector: selectorFor(element),
    tag: element.tagName,
    text: labelOf(element),
    dx: bounds.x - position.x,
    dy: bounds.y - position.y,
  };
}

/**
 * Finds an anchor's element by its path, checking its label. When the page
 * changed shape, falls back to the first element with the same tag and label.
 */
export function resolveAnchor(anchor: Anchor): Element | null {
  let element: Element | null = null;
  try {
    element = document.querySelector(anchor.selector);
  } catch {
    // An id the page changed into an invalid selector.
  }
  if (element && !isOverlay(element) && labelOf(element) === anchor.text) {
    return element;
  }
  if (!anchor.text) return null;
  const candidates = document.getElementsByTagName(anchor.tag);
  for (let i = 0; i < candidates.length && i < 5000; i++) {
    const candidate = candidates[i];
    if (!isOverlay(candidate) && labelOf(candidate) === anchor.text) {
      return candidate;
    }
  }
  return null;
}
