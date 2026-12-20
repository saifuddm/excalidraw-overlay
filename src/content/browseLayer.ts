import type { RenderedUnit } from "../shared/protocol";
import { OVERLAY_ATTRIBUTE, referencePoint, type Target } from "./anchors";

export const LAYER_TAG = "doodlepin-layer";

interface Placed {
  unit: RenderedUnit;
  canvas: HTMLCanvasElement;
}

interface Placement {
  left: number;
  top: number;
  // Inset of the visible part, for an anchor inside a scrolling pane.
  clip: { top: number; right: number; bottom: number; left: number } | null;
  visible: boolean;
}

interface Clipper {
  element: Element;
  x: boolean;
  y: boolean;
}

/**
 * The ancestors that clip an element, and on which axes, up to the first
 * that would also clip a fixed-position element.
 */
function findClippers(element: Element): Clipper[] {
  const clippers: Clipper[] = [];
  const root = getComputedStyle(document.documentElement);
  // With <html> overflow visible, <body>'s overflow applies to the viewport,
  // which scrolls rather than clips.
  const bodyClips = root.overflowX !== "visible" || root.overflowY !== "visible";
  // While true, the element is fixed to the viewport and escapes clipping.
  let fixed = getComputedStyle(element).position === "fixed";
  for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    const containsFixed =
      style.transform !== "none" || style.filter !== "none" || /paint|layout|strict|content/.test(style.contain);
    if (fixed && !containsFixed) continue;
    // A transformed ancestor holds fixed elements like any other.
    fixed = false;
    const skip = node === document.body && !bodyClips;
    const x = !skip && style.overflowX !== "visible";
    const y = !skip && style.overflowY !== "visible";
    if (x || y) clippers.push({ element: node, x, y });
    if (style.position === "fixed") fixed = true;
  }
  return clippers;
}

/**
 * Shows annotations in Browse mode as bitmaps in one layer the extension
 * owns, so the page's own markup never changes. The layer is positioned in
 * document coordinates, so window scrolling moves it with no work. Anchors
 * inside nested scroll panes, and reflow, are handled once per frame, and
 * annotations are clipped to the panes their anchors sit in.
 */
export function createBrowseLayer(resolve: (unit: RenderedUnit) => Target | null) {
  const host = document.createElement(LAYER_TAG);
  host.setAttribute(OVERLAY_ATTRIBUTE, "");
  for (const [name, value] of Object.entries({
    position: "absolute",
    display: "block",
    left: "0",
    top: "0",
    width: "0",
    height: "0",
    margin: "0",
    padding: "0",
    border: "0",
    overflow: "visible",
    "pointer-events": "none",
    "z-index": "2147482999",
  })) {
    host.style.setProperty(name, value, "important");
  }
  const shadow = host.attachShadow({ mode: "closed" });
  let placed: Placed[] = [];
  // The ancestors that clip each anchor. They rarely change, but can, as
  // when a dialog locks scrolling, so the cache lasts a second.
  let clipCache = new WeakMap<Element, Clipper[]>();
  let clipCacheTime = 0;

  function getClippers(element: Element) {
    let list = clipCache.get(element);
    if (!list) {
      list = findClippers(element);
      clipCache.set(element, list);
    }
    return list;
  }

  function measure(item: Placed, layer: DOMRect): Placement {
    const { unit } = item;
    const target = unit.anchor ? resolve(unit) : null;
    if (!target || !unit.anchor) {
      // Document coordinates, relative to where the layer sits in the document.
      return {
        left: unit.x - unit.pad - (layer.left + window.scrollX),
        top: unit.y - unit.pad - (layer.top + window.scrollY),
        clip: null,
        visible: true,
      };
    }
    // Hidden anchors, such as in a closed <details>, hide their annotation.
    const anchorElement = target.element;
    const point = anchorElement.getClientRects().length > 0 ? referencePoint(target) : null;
    if (!point) {
      return { left: 0, top: 0, clip: null, visible: false };
    }
    const rect = anchorElement.getBoundingClientRect();
    const left = point.x + unit.anchor.dx - unit.pad;
    const top = point.y + unit.anchor.dy - unit.pad;
    let box = { left, top, right: left + unit.width, bottom: top + unit.height };
    let clipped = false;
    for (const { element: ancestor, x, y } of getClippers(anchorElement)) {
      const outer = ancestor.getBoundingClientRect();
      const edges = {
        left: outer.left + ancestor.clientLeft,
        top: outer.top + ancestor.clientTop,
        right: outer.left + ancestor.clientLeft + ancestor.clientWidth,
        bottom: outer.top + ancestor.clientTop + ancestor.clientHeight,
      };
      // A drawing may hang past a pane's edge, such as a note beside a
      // sidebar link. It's cut at an edge only once its anchor crosses that
      // edge, so it scrolls out of view with the content it marks.
      const inner = {
        left: x && rect.left < edges.left ? edges.left : -Infinity,
        top: y && rect.top < edges.top ? edges.top : -Infinity,
        right: x && rect.right > edges.right ? edges.right : Infinity,
        bottom: y && rect.bottom > edges.bottom ? edges.bottom : Infinity,
      };
      if (
        inner.left <= box.left && inner.top <= box.top &&
        inner.right >= box.right && inner.bottom >= box.bottom
      ) {
        continue;
      }
      clipped = true;
      box = {
        left: Math.max(box.left, inner.left),
        top: Math.max(box.top, inner.top),
        right: Math.min(box.right, inner.right),
        bottom: Math.min(box.bottom, inner.bottom),
      };
    }
    if (box.right <= box.left || box.bottom <= box.top) {
      return { left: 0, top: 0, clip: null, visible: false };
    }
    return {
      left: left - layer.left,
      top: top - layer.top,
      clip: clipped
        ? {
            top: box.top - top,
            left: box.left - left,
            right: left + unit.width - box.right,
            bottom: top + unit.height - box.bottom,
          }
        : null,
      visible: true,
    };
  }

  /** Measures every annotation, then moves them all, so layout runs once. */
  function placeAll() {
    if (placed.length === 0) return;
    if (performance.now() - clipCacheTime > 1000) {
      clipCache = new WeakMap();
      clipCacheTime = performance.now();
    }
    // Pages that re-render their whole document can drop the layer.
    if (!host.isConnected) document.documentElement.appendChild(host);
    const layer = host.getBoundingClientRect();
    const placements = placed.map((item) => measure(item, layer));
    placed.forEach(({ canvas }, i) => {
      const { left, top, clip, visible } = placements[i];
      canvas.style.display = visible ? "block" : "none";
      canvas.style.transform = `translate(${left}px, ${top}px)`;
      canvas.style.clipPath = clip
        ? `inset(${clip.top}px ${clip.right}px ${clip.bottom}px ${clip.left}px)`
        : "";
    });
  }

  function clear() {
    for (const { canvas } of placed) canvas.remove();
    placed = [];
    host.remove();
  }

  return {
    show(units: RenderedUnit[]) {
      clear();
      placed = units.map((unit) => {
        const canvas = document.createElement("canvas");
        canvas.dataset.unit = unit.key;
        canvas.width = unit.bitmap.width;
        canvas.height = unit.bitmap.height;
        canvas.style.cssText = `position:absolute;left:0;top:0;width:${unit.width}px;height:${unit.height}px;pointer-events:none`;
        canvas.getContext("bitmaprenderer")?.transferFromImageBitmap(unit.bitmap);
        shadow.appendChild(canvas);
        return { unit, canvas };
      });
      placeAll();
    },
    /** Follows nested scrolling and reflow. */
    reflow: placeAll,
    clear,
  };
}
