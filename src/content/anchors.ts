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
 * With `elements`, it stops at elements too, which hold no text themselves.
 */
const textWalker = (root: Node, elements = false) =>
  document.createTreeWalker(
    root,
    elements ? NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT : NodeFilter.SHOW_TEXT,
    (node) =>
      node.nodeType === Node.TEXT_NODE && /^(script|style|noscript)$/.test(node.parentElement?.localName ?? "")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  );

/** Cuts text to `limit` UTF-16 units without splitting a surrogate pair, half of which saving would garble. */
const cut = (text: string, limit: number) => text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");

/**
 * Up to `limit` characters of the text in the nodes `next` returns, with
 * whitespace collapsed and trimmed. It reads only as much as it needs, a
 * character at a time, since one text node can hold megabytes. Reading
 * backwards takes the end of the text, returned in page order.
 *
 * Until it finds text, what it returns depends only on the node it's at.
 * `memo` keeps that for each such node, so reads from many elements with
 * only whitespace or empty elements between them, such as a grid of icons,
 * don't each walk the whole gap.
 */
function read(next: () => Node | null, limit: number, backwards = false, memo?: Map<Node, string>) {
  let text = "";
  let space = false;
  const blank: Node[] = [];
  let known: string | undefined;
  for (let node = next(); node && text.length < limit; node = next()) {
    if (!text && memo) {
      known = memo.get(node);
      if (known !== undefined) break;
      blank.push(node);
    }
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
  // Read backwards, a surrogate pair comes low half first: a cut one ends in
  // a low half, and reversing the units puts whole ones back in order.
  known ??= backwards
    ? text.slice(0, limit).replace(/[\uDC00-\uDFFF]$/, "").split("").reverse().join("")
    : cut(text, limit);
  for (const node of blank) memo?.set(node, known);
  return known;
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
  if (label) return cut(label, QUOTE_LENGTH);
  const src = element.getAttribute("src");
  if (!src) return "";
  try {
    const url = new URL(src, document.baseURI);
    return /^https?:$/.test(url.protocol) ? url.pathname.slice(-QUOTE_LENGTH) : "";
  } catch {
    return "";
  }
}

/**
 * The text just before an element and just after it. Calls made while the
 * page can't change can share `memos`.
 */
function contextOf(element: Element, memos?: { before: Map<Node, string>; after: Map<Node, string> }) {
  const walker = textWalker(document.body, true);
  walker.currentNode = element;
  const prefix = read(() => walker.previousNode(), CONTEXT_LENGTH, true, memos?.before);
  let last: Node = element;
  while (last.lastChild) last = last.lastChild;
  walker.currentNode = last;
  const suffix = read(() => walker.nextNode(), CONTEXT_LENGTH, false, memos?.after);
  return { prefix, suffix };
}

/**
 * The innermost element nested in this one that has the same tag, quote
 * and context, such as a <div> whose only content is another <div>. An
 * anchor can't tell them apart, so it always names the innermost, which
 * resolving prefers.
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

const isSpace = (char: string) => /\s/.test(char);

/**
 * Where in an element's text the character a point marks is, counted in
 * non-whitespace UTF-16 units from its start, or undefined when the point
 * isn't on its text. Whitespace doesn't count, so another copy that
 * indents or wraps its markup differently counts the same.
 *
 * The point marks the nearest non-whitespace character to the caret there
 * when it's within that character's height of it, so an underline just
 * below a word, or a box centred on the space between two, still marks text.
 */
function offsetAt(element: Element, x: number, y: number) {
  const caret = document.caretPositionFromPoint?.(x, y);
  const node = caret?.offsetNode;
  if (!caret || !(node instanceof Text) || !element.contains(node)) return undefined;
  const value = node.data;
  let before = caret.offset - 1;
  while (before >= 0 && isSpace(value[before])) before--;
  let after = caret.offset;
  while (after < value.length && isSpace(value[after])) after++;
  let index: number | undefined;
  let nearest = Infinity;
  for (const i of [before, after]) {
    if (i < 0 || i >= value.length) continue;
    const rect = charRange(node, i).getBoundingClientRect();
    const across = Math.max(rect.left - x, 0, x - rect.right);
    const down = Math.max(rect.top - y, 0, y - rect.bottom);
    if (across <= rect.height && down <= rect.height && across + down < nearest) {
      index = i;
      nearest = across + down;
    }
  }
  if (index === undefined) return undefined;
  // Count a surrogate pair from its first half, as charAt finds it.
  if (index > 0 && /[\uDC00-\uDFFF]/.test(value[index])) index--;
  const walker = textWalker(element);
  let offset = 0;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const data = text.nodeValue ?? "";
    const end = text === node ? index : data.length;
    for (let i = 0; i < end; i++) if (!isSpace(data[i])) offset++;
    if (text === node) return offset;
  }
  return undefined;
}

/** A range over one character, both halves of a surrogate pair included. */
function charRange(node: Text, index: number) {
  if (/[\uDC00-\uDFFF]/.test(node.data[index]) && index > 0) index--;
  const range = document.createRange();
  range.setStart(node, index);
  range.setEnd(node, Math.min(node.length, index + (/[\uD800-\uDBFF]/.test(node.data[index]) ? 2 : 1)));
  return range;
}

/** The character at an offset from offsetAt, or null when the text is shorter. */
function charAt(element: Element, offset: number) {
  const walker = textWalker(element);
  let count = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = node.nodeValue ?? "";
    for (let i = 0; i < data.length; i++) {
      if (isSpace(data[i])) continue;
      if (count === offset) return { node: node as Text, index: i };
      count++;
    }
  }
  return null;
}

/**
 * What an anchor resolves to: its element and, for an anchor on its text,
 * the character its drawing is placed from.
 */
export interface Target {
  element: Element;
  char: { node: Text; index: number } | null;
  // Picked only because its look-alikes were hidden, as when a page shows
  // one of two Search buttons per width, so it's picked again once hidden.
  shownOnly: boolean;
}

/** Whether a target still stands for the anchor it was resolved from. */
export const isCurrent = ({ element, char, shownOnly }: Target) =>
  element.isConnected &&
  (!char || (element.contains(char.node) && char.index < char.node.length)) &&
  (!shownOnly || element.getClientRects().length > 0);

/**
 * The viewport point an anchored drawing is placed from: its character's
 * top-left, so it follows its word when the text wraps another way, or
 * else the element's. Null when the character isn't shown.
 */
export function referencePoint({ element, char }: Target): Point | null {
  if (!char) {
    const rect = element.getBoundingClientRect();
    return { x: rect.left, y: rect.top };
  }
  const rects = charRange(char.node, char.index).getClientRects();
  return rects.length > 0 ? { x: rects[0].left, y: rects[0].top } : null;
}

/** What an anchor names in its element, or null when the element's text is shorter than its offset. */
export function targetIn(element: Element, anchor: Anchor, shownOnly = false): Target | null {
  if (anchor.offset === undefined) return { element, char: null, shownOnly };
  const char = charAt(element, anchor.offset);
  return char && { element, char, shownOnly };
}

/** Whether two anchors find the same target, whatever their offsets from it. */
export const findsSame = (a: Anchor | null, b: Anchor | null) =>
  a === b ||
  (a !== null && b !== null && a.tag === b.tag && a.exact === b.exact &&
    a.prefix === b.prefix && a.suffix === b.suffix && a.offset === b.offset);

/**
 * Anchors an annotation to the page element under its centre and, when
 * that's over the element's text, to the character there. Annotations over
 * the bare page, or outside the viewport, get none and keep document
 * coordinates. The page's hit testing must be able to reach its content.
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
  // A drawing around the whole element, like a box around a button, marks
  // the element rather than the text under its centre.
  const box = element.getBoundingClientRect();
  const encloses =
    bounds.x <= box.left + window.scrollX && bounds.y <= box.top + window.scrollY &&
    bounds.x + bounds.width >= box.right + window.scrollX && bounds.y + bounds.height >= box.bottom + window.scrollY;
  const offset = encloses ? undefined : offsetAt(element, x, y);
  const target = { element, char: offset === undefined ? null : charAt(element, offset), shownOnly: false };
  const point = referencePoint(target);
  if (!point) return null;
  return {
    tag: element.tagName,
    exact,
    prefix,
    suffix,
    ...(target.char ? { offset } : {}),
    dx: bounds.x - (point.x + window.scrollX),
    dy: bounds.y - (point.y + window.scrollY),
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
 * Picks an anchor's element from those, in page order, with its tag and
 * quote. The text around it scores each: the characters it shares with the
 * anchor's, plus one for each side that matches exactly, so an element at
 * the end of the page beats one that only shares its prefix. Of the best,
 * nested twins count as the innermost; then a sole visible one wins. When
 * the best still can't be told apart, it resolves to none, and the drawing
 * keeps its page position instead of jumping to the first.
 */
function pick(matches: Element[], anchor: Anchor, contextOf: (element: Element) => { prefix: string; suffix: string }) {
  if (matches.length < 2) return matches[0] ? { element: matches[0], shownOnly: false } : null;
  const scores = matches.map((match) => {
    const { prefix, suffix } = contextOf(match);
    return (
      sharedEnd(prefix, anchor.prefix) + sharedStart(suffix, anchor.suffix) +
      Number(prefix === anchor.prefix) + Number(suffix === anchor.suffix)
    );
  });
  const top = scores.reduce((a, b) => Math.max(a, b));
  let best = matches.filter((_, i) => scores[i] === top);
  // A nested twin comes right after the element around it.
  best = best.filter((match, i) => !best[i + 1] || !match.contains(best[i + 1]));
  if (best.length === 1) return { element: best[0], shownOnly: false };
  best = best.filter((match) => match.getClientRects().length > 0);
  return best.length === 1 ? { element: best[0], shownOnly: true } : null;
}

/**
 * Resolves anchors together: each tag's elements are read once, whatever
 * the number of anchors, and the text around them only when a quote
 * matches several.
 */
export function resolveAnchors(anchors: Record<string, Anchor>) {
  const found: Record<string, Target | null> = {};
  // Tag, then quote, to the keys of the anchors waiting on it.
  const wanted = new Map<string, Map<string, string[]>>();
  for (const [key, anchor] of Object.entries(anchors)) {
    found[key] = null;
    if (!anchor.exact) continue;
    const quotes = wanted.get(anchor.tag) ?? wanted.set(anchor.tag, new Map()).get(anchor.tag)!;
    const keys = quotes.get(anchor.exact);
    if (keys) keys.push(key);
    else quotes.set(anchor.exact, [key]);
  }
  const memos = { before: new Map<Node, string>(), after: new Map<Node, string>() };
  const contexts = new Map<Element, { prefix: string; suffix: string }>();
  const context = (element: Element) =>
    contexts.get(element) ?? contexts.set(element, contextOf(element, memos)).get(element)!;
  for (const [tag, quotes] of wanted) {
    const matches = new Map<string, Element[]>();
    const candidates = document.getElementsByTagName(tag);
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const quote = quoteOf(candidate);
      if (!quotes.has(quote) || isOverlay(candidate)) continue;
      const list = matches.get(quote);
      if (list) list.push(candidate);
      else matches.set(quote, [candidate]);
    }
    for (const [quote, keys] of quotes) {
      for (const key of keys) {
        const anchor = anchors[key];
        const picked = pick(matches.get(quote) ?? [], anchor, context);
        // A shorter text than the anchor's has lost the character.
        if (picked) found[key] = targetIn(picked.element, anchor, picked.shownOnly);
      }
    }
  }
  return found;
}
