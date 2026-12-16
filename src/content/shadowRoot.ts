import excalidrawCss from "@excalidraw/excalidraw/index.css?inline";

const OVERLAY_Z_INDEX = "2147483000";

/**
 * Mounts the overlay in a closed shadow root so the page can't query its
 * elements, read its canvases (which hold screenshots), or dispatch events to
 * its buttons. Its styles also stop leaking into the page.
 */
export function createOverlayMountPoint(): HTMLElement {
  const host = document.createElement("div");
  host.id = "excalidraw-annotate-root";
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.zIndex = OVERLAY_Z_INDEX;
  host.style.pointerEvents = "none";
  document.body.appendChild(host);
  const shadowRoot = host.attachShadow({ mode: "closed" });

  const css = excalidrawCss
    .replaceAll("url(/assets/", `url(${chrome.runtime.getURL("assets/")}`)
    // Excalidraw sets <html dir="ltr">, so its ltr rules always applied.
    .replaceAll(":root[dir=ltr]", ":host")
    .replaceAll(":root[dir=rtl]", ":host([dir=rtl])")
    .replaceAll(":root", ":host");

  // Browsers ignore @font-face inside shadow roots, so declare the UI font on
  // the page.
  const fontStyle = document.createElement("style");
  fontStyle.textContent = css.match(/@font-face\{[^}]*\}/g)?.join("") ?? "";
  (document.head ?? document.documentElement).appendChild(fontStyle);

  const style = document.createElement("style");
  style.textContent = css;
  shadowRoot.appendChild(style);

  const mountPoint = document.createElement("div");
  mountPoint.style.position = "fixed";
  mountPoint.style.inset = "0";
  mountPoint.style.width = "100vw";
  mountPoint.style.height = "100vh";
  // Keeps the toolbar below Excalidraw's dialogs, which portal next to it.
  mountPoint.style.zIndex = OVERLAY_Z_INDEX;
  mountPoint.style.pointerEvents = "none";
  shadowRoot.appendChild(mountPoint);

  scopeDocumentToShadowRoot(host, shadowRoot);
  return mountPoint;
}

function isWritableElement(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLInputElement)
  );
}

/**
 * Excalidraw assumes it lives in the light DOM: it portals dialogs and
 * tooltips into document.body, finds them with document.querySelector, and
 * checks document.activeElement and document.elementFromPoint for copy and
 * paste. Redirect those lookups into the shadow root. These overrides are
 * properties on this content script's own wrappers of document and body, so
 * they exist only in the extension's isolated world and the page never sees
 * them.
 */
function scopeDocumentToShadowRoot(host: HTMLElement, shadowRoot: ShadowRoot) {
  const documentProto = Document.prototype;
  const nativeActiveElement = Object.getOwnPropertyDescriptor(
    documentProto,
    "activeElement",
  )!.get!;

  Object.defineProperties(document, {
    activeElement: {
      configurable: true,
      get() {
        const active = nativeActiveElement.call(document) as Element | null;
        return active === host ? (shadowRoot.activeElement ?? active) : active;
      },
    },
    elementFromPoint: {
      configurable: true,
      value: (x: number, y: number) => {
        const element = documentProto.elementFromPoint.call(document, x, y);
        return element === host
          ? (shadowRoot.elementFromPoint(x, y) ?? element)
          : element;
      },
    },
    querySelector: {
      configurable: true,
      value: (selectors: string) =>
        shadowRoot.querySelector(selectors) ??
        documentProto.querySelector.call(document, selectors),
    },
    getElementById: {
      configurable: true,
      value: (id: string) =>
        shadowRoot.getElementById(id) ??
        documentProto.getElementById.call(document, id),
    },
  });

  Object.defineProperties(document.body, {
    appendChild: {
      configurable: true,
      value: <T extends Node>(node: T) => shadowRoot.appendChild(node),
    },
    removeChild: {
      configurable: true,
      value: <T extends Node>(node: T) =>
        node.parentNode === shadowRoot
          ? shadowRoot.removeChild(node)
          : Node.prototype.removeChild.call(document.body, node),
    },
  });

  // Excalidraw's document-level copy/cut handlers see the shadow host as the
  // target and would copy shapes instead of the text selected in its editor.
  for (const type of ["copy", "cut"]) {
    shadowRoot.addEventListener(type, (event) => {
      if (isWritableElement(event.target)) event.stopPropagation();
    });
  }
}
