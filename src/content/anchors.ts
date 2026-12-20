import type { Anchor, Point, UnitBounds } from "../shared/protocol";

/** Marks every element the extension adds to the page. */
export const OVERLAY_ATTRIBUTE = "data-doodlepin";

const isOverlay = (element: Element) =>
  element.closest(`[${OVERLAY_ATTRIBUTE}]`) !== null;

// Lengths of an anchor's quote and of the text on each side of it, in
// characters after collapsing whitespace.
const QUOTE_LENGTH = 64;
const CONTEXT_LENGTH = 32;

/**
 * Walks the page's text nodes, as in the DOM: script and style source isn't
 * page text, and rendered text (innerText) changes with layout and width.
 */
const textWalker = (root: Node) =>
  document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) =>
    /^(script|style|noscript)$/.test(node.parentElement?.localName ?? "")
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  );

/**
 * Up to `limit` characters of the text in the nodes `next` returns, with
 * whitespace collapsed and trimmed. It reads only as much as it needs, a
 * character at a time, since one text node can hold megabytes. Reading
 * backwards takes the end of the text, returned in page order.
 */
function read(next: () => Node | null, limit: number, backwards = false) {
  let text = "";
  let space = false;
  for (let node = next(); node && text.length < limit; node = next()) {
    const value = node.nodeValue ?? "";
    for (let i = 0; i < value.length && text.length < limit; i++) {
      const char = value[backwards ? value.length - 1 - i : i];
      if (/\s/.test(char)) {
        space = text.length > 0;
      } else {
        text += space ? ` ${char}` : char;
        space = false;
      }
    }
  }
  text = text.slice(0, limit);
  // Reversing UTF-16 units puts surrogate pairs, read low half first, back in order.
  return backwards ? text.split("").reverse().join("") : text;
}

/**
 * What an anchor quotes from an element: the start of its text or, for an
 * image or icon without any, its label or the path of its file. The path
 * leaves out the query, which signed and cache-busting URLs change.
 */
function quoteOf(element: Element) {
  const walker = textWalker(element);
  const text = read(() => walker.nextNode(), QUOTE_LENGTH);
  if (text) return text;
  const label = ["alt", "aria-label", "title"]
    .map((name) => element.getAttribute(name)?.replace(/\s+/g, " ").trim())
    .find(Boolean);
  if (label) return label.slice(0, QUOTE_LENGTH);
  const src = element.getAttribute("src");
  if (!src) return "";
  try {
    const url = new URL(src, document.baseURI);
    return /^https?:$/.test(url.protocol) ? url.pathname.slice(-QUOTE_LENGTH) : "";
  } catch {
    return "";
  }
}

/** The text just before an element and just after it. */
function contextOf(element: Element) {
  const walker = textWalker(document.body);
  walker.currentNode = element;
  const prefix = read(() => walker.previousNode(), CONTEXT_LENGTH, true);
  let last: Node = element;
  while (last.lastChild) last = last.lastChild;
  walker.currentNode = last;
  const suffix = read(() => walker.nextNode(), CONTEXT_LENGTH);
  return { prefix, suffix };
}

/**
 * The innermost element nested in this one that has the same tag, quote
 * and context, such as a <div> whose only content is another <div>. An
 * anchor can't tell them apart, so it always names the innermost, which
 * resolveAnchor prefers.
 */
function innermost(element: Element, exact: string, prefix: string, suffix: string) {
  const walker = textWalker(element);
  let first = walker.nextNode();
  while (first && !/\S/.test(first.nodeValue ?? "")) first = walker.nextNode();
  for (let inner = first?.parentElement; inner && inner !== element; inner = inner.parentElement) {
    if (inner.tagName !== element.tagName || quoteOf(inner) !== exact) continue;
    const context = contextOf(inner);
    if (context.prefix === prefix && context.suffix === suffix) return inner;
  }
  return element;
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
  // like the chart's figure, so the drawing keeps its spot on it.
  let exact = element ? quoteOf(element) : "";
  while (element?.parentElement && !exact) {
    element = element.parentElement;
    exact = quoteOf(element);
  }
  if (!element || element === document.body || element === document.documentElement) {
    return null;
  }
  const { prefix, suffix } = contextOf(element);
  element = innermost(element, exact, prefix, suffix);
  const position = documentPosition(element);
  return {
    tag: element.tagName,
    exact,
    prefix,
    suffix,
    dx: bounds.x - position.x,
    dy: bounds.y - position.y,
  };
}

const sharedStart = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

const sharedEnd = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
};

/**
 * Finds the element an anchor quotes. When several elements with its tag
 * have the same quote, such as a row of Reply buttons, the one whose
 * surrounding text matches the anchor's longest wins: the innermost of
 * nested ones, and otherwise the first in page order.
 */
export function resolveAnchor(anchor: Anchor): Element | null {
  if (!anchor.exact) return null;
  const candidates = document.getElementsByTagName(anchor.tag);
  const matches: Element[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (quoteOf(candidate) === anchor.exact && !isOverlay(candidate)) matches.push(candidate);
  }
  if (matches.length < 2) return matches[0] ?? null;
  let best = matches[0];
  let bestScore = -1;
  for (const match of matches) {
    const { prefix, suffix } = contextOf(match);
    const score = sharedEnd(prefix, anchor.prefix) + sharedStart(suffix, anchor.suffix);
    // Matches come in page order, so a nested one comes after the one around it.
    if (score > bestScore || (score === bestScore && best.contains(match))) {
      best = match;
      bestScore = score;
    }
  }
  return best;
}
