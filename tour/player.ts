import rough from "roughjs";
import type { Options } from "roughjs/bin/core";

/**
 * Doodlepin Tour: a step-by-step guided tour drawn over any page. Add this
 * script and a <script type="application/doodlepin+json"> block holding a
 * TourScript, and the page gets a button that starts the tour.
 */

type Shape =
  | { shape: "circle" | "box" | "underline" | "highlight"; target: string }
  | { shape: "arrow"; from: string; to: string };

interface Step {
  text: string;
  draw?: Shape[];
}

interface TourScript {
  title?: string;
  steps: Step[];
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const INK = "#e03131";
const PAD = 8;

function readScript(): TourScript | null {
  const block = document.querySelector('script[type="application/doodlepin+json"]');
  if (!block?.textContent) return null;
  try {
    const script = JSON.parse(block.textContent) as TourScript;
    return Array.isArray(script.steps) && script.steps.length ? script : null;
  } catch (error) {
    console.warn("Doodlepin Tour: the tour script isn't valid JSON.", error);
    return null;
  }
}

function find(selector: string): Element | null {
  let element: Element | null = null;
  try {
    element = document.querySelector(selector);
  } catch {
    // An invalid selector counts as missing.
  }
  if (!element) console.warn(`Doodlepin Tour: no element matches ${selector}`);
  return element;
}

const toBox = (rect: DOMRect): Box => ({
  x: rect.left + scrollX,
  y: rect.top + scrollY,
  width: rect.width,
  height: rect.height,
});

/** An element's box in document coordinates, or null when it's missing. */
function boxOf(selector: string): Box | null {
  const element = find(selector);
  return element ? toBox(element.getBoundingClientRect()) : null;
}

/** One box per line of an inline element, such as a phrase that wraps. */
function lineBoxesOf(selector: string): Box[] {
  const element = find(selector);
  return element ? [...element.getClientRects()].filter((rect) => rect.width > 0).map(toBox) : [];
}

/** Where the line from a box's centre toward a point leaves the padded box. */
function edgeToward(box: Box, toX: number, toY: number) {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = toX - cx;
  const dy = toY - cy;
  const scale = Math.min(
    dx ? (box.width / 2 + PAD) / Math.abs(dx) : Infinity,
    dy ? (box.height / 2 + PAD) / Math.abs(dy) : Infinity,
  );
  return { x: cx + dx * Math.min(scale, 1), y: cy + dy * Math.min(scale, 1) };
}

function targetsOf(shape: Shape) {
  return shape.shape === "arrow" ? [shape.from, shape.to] : [shape.target];
}

const css = `
:host { all: initial; }
[hidden] { display: none !important; }
.bar {
  position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%);
  width: min(620px, calc(100vw - 24px)); box-sizing: border-box;
  display: flex; flex-direction: column; gap: 10px; padding: 14px 16px;
  background: #fff; color: #1e1e1e; border-radius: 12px;
  box-shadow: 0 6px 28px rgb(0 0 0 / 0.18), 0 0 0 1px rgb(0 0 0 / 0.06);
  font: 15px/1.45 system-ui, -apple-system, sans-serif;
}
.head { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #868e96; }
.title { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.text { margin: 0; min-height: 2.9em; }
.controls { display: flex; align-items: center; gap: 8px; }
.dots { flex: 1; display: flex; gap: 5px; flex-wrap: wrap; }
.dot { width: 8px; height: 8px; padding: 0; border: 0; border-radius: 50%; background: #dee2e6; cursor: pointer; }
.dot[aria-current="step"] { background: ${INK}; }
button.nav, .start {
  font: inherit; font-size: 14px; border: 1px solid #ced4da; background: #fff; color: #1e1e1e;
  border-radius: 8px; padding: 6px 14px; cursor: pointer;
}
button.nav.primary, .start { background: ${INK}; border-color: ${INK}; color: #fff; }
button.nav:disabled { opacity: 0.4; cursor: default; }
.close { border: 0; background: none; color: #868e96; font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 4px; }
.start {
  position: fixed; right: 16px; bottom: 16px;
  box-shadow: 0 4px 18px rgb(0 0 0 / 0.18); padding: 10px 16px; font-weight: 600;
}
`;

function createTour(script: TourScript) {
  let index = -1;

  // The drawing layer sits under <html>, outside the page's own content, so
  // it never disturbs the page's selectors or layout.
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("data-doodlepin-tour", "");
  svg.setAttribute("aria-hidden", "true");
  Object.assign(svg.style, {
    position: "absolute",
    left: "0",
    top: "0",
    // A zero-sized <svg> isn't rendered at all, overflow or not.
    width: "1px",
    height: "1px",
    overflow: "visible",
    pointerEvents: "none",
    zIndex: "2147483646",
  });
  const rc = rough.svg(svg);

  const host = document.createElement("doodlepin-tour");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${css}</style>
    <button class="start" part="start">▶ ${script.title ? "Take the tour" : "Start tour"}</button>
    <div class="bar" role="dialog" aria-label="Guided tour" hidden>
      <div class="head"><span class="title"></span><span class="count"></span>
        <button class="close" aria-label="Close tour">×</button></div>
      <p class="text" aria-live="polite"></p>
      <div class="controls"><div class="dots"></div>
        <button class="nav back">Back</button><button class="nav primary next">Next</button></div>
    </div>`;
  const $ = <T extends Element>(selector: string) => root.querySelector(selector) as T;
  const start = $<HTMLButtonElement>(".start");
  const bar = $<HTMLDivElement>(".bar");
  const text = $<HTMLParagraphElement>(".text");
  const count = $<HTMLSpanElement>(".count");
  const back = $<HTMLButtonElement>(".back");
  const next = $<HTMLButtonElement>(".next");
  const dots = $<HTMLDivElement>(".dots");
  $<HTMLSpanElement>(".title").textContent = script.title ?? "";
  const dotButtons = script.steps.map((_, i) => {
    const dot = document.createElement("button");
    dot.className = "dot";
    dot.setAttribute("aria-label", `Step ${i + 1}`);
    dot.addEventListener("click", () => goTo(i));
    dots.append(dot);
    return dot;
  });
  document.documentElement.append(svg, host);

  function drawShape(shape: Shape, seed: number): SVGGElement | null {
    const options: Options = { stroke: INK, strokeWidth: 2.5, roughness: 1.4, seed };
    if (shape.shape === "arrow") {
      const from = boxOf(shape.from);
      const to = boxOf(shape.to);
      if (!from || !to) return null;
      const a = edgeToward(from, to.x + to.width / 2, to.y + to.height / 2);
      const b = edgeToward(to, from.x + from.width / 2, from.y + from.height / 2);
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const head = (turn: number) => [
        b.x - 16 * Math.cos(angle + turn),
        b.y - 16 * Math.sin(angle + turn),
      ] as [number, number];
      // A slight bend reads as drawn by hand.
      const bend = Math.min(40, Math.hypot(b.x - a.x, b.y - a.y) / 8);
      const mid: [number, number] = [
        (a.x + b.x) / 2 - bend * Math.sin(angle),
        (a.y + b.y) / 2 + bend * Math.cos(angle),
      ];
      const group = document.createElementNS(SVG_NS, "g");
      group.append(
        rc.curve([[a.x, a.y], mid, [b.x, b.y]], options),
        rc.linearPath([head(0.45), [b.x, b.y], head(-0.45)], options),
      );
      return group;
    }
    if (shape.shape === "underline" || shape.shape === "highlight") {
      // Follow each line of wrapped text, like a pen would.
      const lines = lineBoxesOf(shape.target);
      if (!lines.length) return null;
      const group = document.createElementNS(SVG_NS, "g");
      lines.forEach(({ x, y, width, height }, line) => {
        const lineOptions = { ...options, seed: seed + line * 7 };
        group.append(
          shape.shape === "underline"
            ? rc.line(x - 2, y + height + 2, x + width + 2, y + height + 2, { ...lineOptions, strokeWidth: 3 })
            : rc.rectangle(x - 4, y, width + 8, height, {
                ...lineOptions,
                stroke: "none",
                fill: "#ffd43b",
                fillStyle: "solid",
                roughness: 1.2,
              }),
        );
      });
      if (shape.shape === "highlight") {
        group.dataset.fade = "";
        group.style.opacity = "0.4";
      }
      return group;
    }
    const box = boxOf(shape.target);
    if (!box) return null;
    const { x, y, width, height } = box;
    return shape.shape === "circle"
      ? rc.ellipse(x + width / 2, y + height / 2, width * 1.18 + PAD * 2, height * 1.35 + PAD * 2, options)
      : rc.rectangle(x - PAD, y - PAD, width + PAD * 2, height + PAD * 2, options);
  }

  /** Draws every step up to the current one; earlier steps fade back. */
  function render(mode: "past" | "still" | "animate") {
    svg.replaceChildren();
    const animate = mode === "animate";
    script.steps.slice(0, mode === "past" ? index : index + 1).forEach((step, stepIndex) => {
      const current = stepIndex === index;
      step.draw?.forEach((shape, shapeIndex) => {
        // A fixed seed per shape keeps its strokes the same on every redraw.
        const node = drawShape(shape, stepIndex * 100 + shapeIndex + 1);
        if (!node) return;
        if (!current) {
          node.style.opacity = "0.22";
          node.style.filter = "grayscale(1)";
        }
        svg.append(node);
        if (current && animate) drawIn(node, shapeIndex * 250);
      });
    });
  }

  function drawIn(node: SVGGElement, delay: number) {
    // Filled shapes fade in; their outlines would draw as a jagged line.
    const fadeOnly = "fade" in node.dataset;
    for (const path of node.querySelectorAll("path")) {
      if (fadeOnly) {
        path.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 350, delay, fill: "backwards" });
        continue;
      }
      const length = path.getTotalLength();
      path.style.strokeDasharray = `${length}`;
      path.animate([{ strokeDashoffset: length }, { strokeDashoffset: 0 }], {
        duration: 450,
        delay,
        easing: "ease-out",
        fill: "backwards",
      }).finished.then(() => (path.style.strokeDasharray = ""), () => {});
    }
  }

  /** Scrolls the step's targets into view, resolving once they are there. */
  function bringIntoView(step: Step): Promise<void> {
    const boxes = (step.draw ?? []).flatMap(targetsOf).map(boxOf).filter((box) => box !== null);
    if (!boxes.length) return Promise.resolve();
    const top = Math.min(...boxes.map((box) => box.y)) - 60;
    const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + 60;
    // Leave room for the tour bar at the bottom.
    const visibleHeight = innerHeight - bar.offsetHeight - 32;
    if (top >= scrollY && bottom <= scrollY + visibleHeight) return Promise.resolve();
    const target = bottom - top > visibleHeight ? top : top - (visibleHeight - (bottom - top)) / 2;
    return new Promise((resolve) => {
      const done = () => {
        removeEventListener("scrollend", done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 900);
      addEventListener("scrollend", done);
      scrollTo({ top: Math.max(0, target), behavior: "smooth" });
    });
  }

  async function goTo(i: number) {
    if (i < 0 || i >= script.steps.length) return;
    index = i;
    const step = script.steps[i];
    start.hidden = true;
    bar.hidden = false;
    text.textContent = step.text;
    count.textContent = `${i + 1} / ${script.steps.length}`;
    back.disabled = i === 0;
    next.textContent = i === script.steps.length - 1 ? "Finish" : "Next";
    dotButtons.forEach((dot, d) =>
      d === i ? dot.setAttribute("aria-current", "step") : dot.removeAttribute("aria-current"),
    );
    // Draw the new step only once its targets are in view, so the reader
    // sees it drawn.
    render("past");
    await bringIntoView(step);
    if (index === i) render("animate");
  }

  function close() {
    index = -1;
    svg.replaceChildren();
    bar.hidden = true;
    start.hidden = false;
  }

  start.addEventListener("click", () => goTo(0));
  back.addEventListener("click", () => goTo(index - 1));
  next.addEventListener("click", () => (index === script.steps.length - 1 ? close() : goTo(index + 1)));
  $<HTMLButtonElement>(".close").addEventListener("click", close);

  addEventListener("keydown", (event) => {
    if (index < 0 || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "")) return;
    if (event.key === "ArrowRight") goTo(index + 1);
    else if (event.key === "ArrowLeft") goTo(index - 1);
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
  });

  // Shapes follow their elements when the layout changes.
  let pending = 0;
  new ResizeObserver(() => {
    if (index < 0) return;
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => render("still"));
  }).observe(document.body);
}

function init() {
  const script = readScript();
  if (script) createTour(script);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
