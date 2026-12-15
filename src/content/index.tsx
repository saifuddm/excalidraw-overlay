import { createRoot } from "react-dom/client";
import excalidrawCss from "@excalidraw/excalidraw/index.css?inline";
import App from "./App.tsx";

const OVERLAY_Z_INDEX = "2147483000";

// Excalidraw renders its modals (help, export, library, text to diagram) and
// its tooltip into document.body, and looks the tooltip up again with
// document.querySelector. Point those at the shadow root so dialogs stay
// styled and out of the page's reach. The overrides live on this content
// script's own DOM wrappers (isolated world), so page scripts never see them.
function redirectExcalidrawPortals(shadow: ShadowRoot) {
  const body = document.body;
  const appendChild = body.appendChild.bind(body);
  const removeChild = body.removeChild.bind(body);
  const querySelector = document.querySelector.bind(document);
  const bodyQuerySelector = body.querySelector.bind(body);
  const getElementById = document.getElementById.bind(document);

  body.appendChild = <T extends Node>(node: T): T => shadow.appendChild(node);
  body.removeChild = <T extends Node>(node: T): T =>
    node.parentNode === shadow ? shadow.removeChild(node) : removeChild(node);
  document.querySelector = ((selectors: string) =>
    shadow.querySelector(selectors) ??
    querySelector(selectors)) as typeof document.querySelector;
  // Mermaid (Mermaid to Excalidraw) renders into a body child it then looks
  // up with body.querySelector, and clears leftovers by id.
  body.querySelector = ((selectors: string) =>
    shadow.querySelector(selectors) ??
    bodyQuerySelector(selectors)) as typeof body.querySelector;
  document.getElementById = (id: string) =>
    shadow.getElementById(id) ?? getElementById(id);

  return appendChild;
}

// Listeners on document (ours and Excalidraw's: outside-click for menus and
// popovers, copy/cut/paste) see the shadow host as event.target and
// document.activeElement. In this content script's world only, resolve both
// to the real element inside the shadow root.
function seeIntoShadowRoot(shadow: ShadowRoot) {
  const host = shadow.host;
  const realTargets = new WeakMap<Event, EventTarget>();
  for (const type of [
    "pointerdown",
    "pointermove",
    "pointerup",
    "touchstart",
    "touchmove",
    "copy",
    "cut",
    "paste",
  ]) {
    shadow.addEventListener(
      type,
      (event) => realTargets.set(event, event.composedPath()[0]),
      { capture: true },
    );
  }

  const getTarget = Object.getOwnPropertyDescriptor(Event.prototype, "target")!.get!;
  Object.defineProperty(Event.prototype, "target", {
    configurable: true,
    get(this: Event) {
      const target = getTarget.call(this);
      if (target !== host) return target;
      // Keyboard events target the focused element; document capture
      // listeners run before the shadow root can record anything.
      return (
        realTargets.get(this) ??
        (this instanceof KeyboardEvent ? shadow.activeElement : null) ??
        target
      );
    },
  });

  // Excalidraw's outside-click handler (menus, popovers) ignores targets that
  // document.documentElement doesn't contain, as if they were detached, and
  // contains() never looks into shadow trees. Count our shadow root's nodes.
  const html = document.documentElement;
  const contains = html.contains.bind(html);
  html.contains = (node: Node | null) =>
    contains(node) || node?.getRootNode() === shadow;

  const getActiveElement = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "activeElement",
  )!.get!;
  Object.defineProperty(document, "activeElement", {
    configurable: true,
    get() {
      const active = getActiveElement.call(document);
      return active === host ? (shadow.activeElement ?? active) : active;
    },
  });
}

// Chrome ignores @font-face inside shadow roots, and the inlined CSS has
// root-relative URLs that would resolve against the page. Register
// Excalidraw's UI font (Assistant) on the document from the extension.
function registerExcalidrawFonts(css: string) {
  for (const [, rule] of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = rule.match(/font-family:\s*([^;]+)/)?.[1].trim();
    const url = rule.match(/url\(\s*["']?([^)"']+)/)?.[1];
    if (!family || !url) continue;
    const weight = rule.match(/font-weight:\s*([^;]+)/)?.[1].trim();
    const face = new FontFace(
      family,
      `url(${chrome.runtime.getURL(url.replace(/^\//, ""))})`,
      weight ? { weight } : undefined,
    );
    document.fonts.add(face);
  }
}

function init() {
  if (document.getElementById("excalidraw-annotate-root")) return;

  const container = document.createElement("div");
  container.id = "excalidraw-annotate-root";
  container.style.position = "fixed";
  container.style.inset = "0";
  container.style.zIndex = OVERLAY_Z_INDEX;
  container.style.pointerEvents = "none";

  // Closed, so page scripts can't reach the canvases (and the user's
  // captures on them) through element.shadowRoot.
  const shadow = container.attachShadow({ mode: "closed" });
  seeIntoShadowRoot(shadow);
  const style = document.createElement("style");
  // Excalidraw hangs its CSS variables (the z-index stack that keeps its UI
  // above the canvas) and its direction rules on :root, which never matches
  // inside a shadow tree. The host inherits <html dir>, which Excalidraw sets.
  style.textContent = excalidrawCss
    .replace(/:root\[dir=(ltr|rtl)\]/g, ":host(:dir($1))")
    .replace(/:root/g, ":host");
  shadow.appendChild(style);
  registerExcalidrawFonts(excalidrawCss);

  const mountPoint = document.createElement("div");
  mountPoint.id = "excalidraw-annotate-mount";
  mountPoint.style.position = "fixed";
  mountPoint.style.inset = "0";
  mountPoint.style.width = "100vw";
  mountPoint.style.height = "100vh";
  mountPoint.style.zIndex = OVERLAY_Z_INDEX;
  mountPoint.style.pointerEvents = "none";
  shadow.appendChild(mountPoint);

  const appendToBody = redirectExcalidrawPortals(shadow);
  appendToBody(container);

  createRoot(mountPoint).render(<App />);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
