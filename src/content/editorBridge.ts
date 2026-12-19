import {
  CONNECT_MESSAGE,
  EDITOR_PATH,
  type Anchor,
  type EditAction,
  type KeyInfo,
  type Mode,
  type Point,
  type Rect,
  type RenderedUnit,
  type ToEditor,
  type ToPage,
  type Tool,
} from "../shared/protocol";
import { pageKey } from "../shared/pageStore";
import { createAnchor, documentPosition, resolveAnchor } from "./anchors";
import { createBrowseLayer, LAYER_TAG } from "./browseLayer";

function canScroll(element: HTMLElement, deltaX: number, deltaY: number) {
  const style = getComputedStyle(element);
  const scrollsY = /(auto|scroll|overlay)/.test(style.overflowY);
  const scrollsX = /(auto|scroll|overlay)/.test(style.overflowX);
  if (deltaY && scrollsY) {
    if (deltaY > 0 && element.scrollTop + element.clientHeight < element.scrollHeight - 1) return true;
    if (deltaY < 0 && element.scrollTop > 0) return true;
  }
  if (deltaX && scrollsX) {
    if (deltaX > 0 && element.scrollLeft + element.clientWidth < element.scrollWidth - 1) return true;
    if (deltaX < 0 && element.scrollLeft > 0) return true;
  }
  return false;
}

/**
 * Owns the editor iframe and everything the editor needs from the page: its
 * scroll position, its elements for anchoring, and the Browse layer.
 */
export function createEditorBridge(
  container: ShadowRoot,
  host: Element,
  onKey: (info: KeyInfo) => void,
  onStyle: (tool: Tool | null, color: string) => void,
) {
  let mode: Mode = "off";
  let port: MessagePort | null = null;
  // Whether the editor has loaded this page's scene. Until then it stays
  // hidden, so nothing drawn early is lost when the scene replaces it.
  let ready = false;
  const queue: ToEditor[] = [];
  let anchors: Record<string, Anchor | null> = {};
  // Resolved anchor elements. Missing ones are looked for again at most once
  // a second, since a search can scan thousands of elements.
  const resolved = new Map<string, Element | null>();
  const lastSearch = new Map<string, number>();

  const send = (message: ToEditor) =>
    port ? port.postMessage(message) : queue.push(message);

  const resolve = (key: string) => {
    const anchor = anchors[key];
    if (!anchor) return null;
    let element = resolved.get(key);
    const stale =
      element === undefined ||
      (element !== null && !element.isConnected) ||
      (element === null && performance.now() - (lastSearch.get(key) ?? 0) > 1000);
    if (stale) {
      element = resolveAnchor(anchor);
      resolved.set(key, element);
      lastSearch.set(key, performance.now());
    }
    return element ?? null;
  };

  const browseLayer = createBrowseLayer((unit: RenderedUnit) => resolve(unit.key));

  const token = crypto.randomUUID();
  const registered = chrome.runtime.sendMessage({ type: "EDITOR_TOKEN", token });

  function createFrame() {
    const frame = document.createElement("iframe");
    frame.allow = "clipboard-read; clipboard-write";
    frame.style.cssText = [
      "position:fixed",
      "inset:0",
      "width:100vw",
      "height:100vh",
      "border:0",
      "background:transparent",
      // Must match the editor document's, or Chrome paints the frame opaque.
      "color-scheme:light",
      "visibility:hidden",
      "pointer-events:none",
    ].join(";");
    let loads = 0;
    frame.addEventListener("load", () => {
      // The editor never navigates itself, so a second load means the page
      // navigated the frame, which it can reach through window.frames. Replace
      // it with a fresh editor instead of showing whatever loaded.
      if (++loads > 1) {
        frame.remove();
        port?.close();
        port = null;
        ready = false;
        queue.splice(0, queue.length, { type: "mode", mode });
        iframe = createFrame();
        return;
      }
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = (event) => handleMessage(event.data as ToPage);
      frame.contentWindow?.postMessage(
        { type: CONNECT_MESSAGE, token },
        new URL(chrome.runtime.getURL("")).origin,
        [channel.port2],
      );
      for (const message of queue.splice(0)) port.postMessage(message);
    });
    void registered.then(() => {
      frame.src = chrome.runtime.getURL(EDITOR_PATH);
      container.appendChild(frame);
    });
    return frame;
  }
  let iframe = createFrame();

  function sendView() {
    const positions: Record<string, Point | null> = {};
    for (const key of Object.keys(anchors)) {
      const element = resolve(key);
      positions[key] = element ? documentPosition(element) : null;
    }
    send({ type: "view", scrollX: window.scrollX, scrollY: window.scrollY, anchors: positions });
  }

  function scrollPage(deltaX: number, deltaY: number, clientX: number, clientY: number) {
    const hit = document.elementsFromPoint(clientX, clientY).find((element) => element !== host);
    for (let element = hit ?? null; element; element = element.parentElement) {
      if (element === document.body || element === document.documentElement) break;
      if (element instanceof HTMLElement && canScroll(element, deltaX, deltaY)) {
        element.scrollBy(deltaX, deltaY);
        return;
      }
    }
    window.scrollBy(deltaX, deltaY);
  }

  function showEditor() {
    const visible = ready && mode === "annotate";
    iframe.style.visibility = visible ? "visible" : "hidden";
    iframe.style.pointerEvents = visible ? "auto" : "none";
    if (visible) iframe.focus();
  }

  function handleMessage(message: ToPage) {
    switch (message.type) {
      case "ready":
        ready = true;
        showEditor();
        return;
      case "anchors":
        anchors = message.anchors;
        resolved.clear();
        if (mode === "annotate") sendView();
        return;
      case "anchorRequest":
        send({
          type: "anchored",
          anchors: Object.fromEntries(message.units.map((unit) => [unit.key, createAnchor(unit)])),
        });
        return;
      case "render":
        if (mode === "browse") browseLayer.show(message.units);
        return;
      case "wheel":
        scrollPage(message.deltaX, message.deltaY, message.clientX, message.clientY);
        return;
      case "key":
        onKey(message.info);
        return;
      case "style":
        onStyle(message.tool, message.color);
        return;
    }
  }

  // Batch scroll, resize and DOM changes into one update per frame.
  let frame = 0;
  const schedule = () => {
    if (frame || mode === "off") return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (mode === "annotate") sendView();
      if (mode === "browse") browseLayer.reflow();
    });
  };
  const onDomChange = (records: MutationRecord[]) => {
    const ours = (node: Node) => node instanceof Element && node.localName === LAYER_TAG;
    const external = records.some(
      (record) =>
        record.type !== "childList" ||
        [...record.addedNodes, ...record.removedNodes].some((node) => !ours(node)),
    );
    if (external) schedule();
  };
  const observer = new MutationObserver(onDomChange);
  const resizeObserver = new ResizeObserver(() => schedule());
  document.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule);

  // Single-page apps change the URL without reloading the content script.
  // Fragment changes keep the same page and scene.
  let href = pageKey(location.href);
  window.setInterval(() => {
    if (pageKey(location.href) === href) return;
    href = pageKey(location.href);
    ready = false;
    showEditor();
    browseLayer.clear();
    anchors = {};
    resolved.clear();
    send({ type: "page" });
  }, 1000);

  return {
    setMode(next: Mode) {
      mode = next;
      if (mode !== "browse") browseLayer.clear();
      if (mode === "off") {
        observer.disconnect();
        resizeObserver.disconnect();
      } else {
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          // Opening a <details> or toggling a class can move or reveal anchors.
          attributes: true,
          attributeFilter: ["open", "hidden", "class"],
        });
        resizeObserver.observe(document.documentElement);
      }
      send({ type: "mode", mode });
      if (mode === "annotate") sendView();
      else if (document.activeElement === host) iframe.blur();
      showEditor();
    },
    /** Sends a toolbar action, and gives the editor back the keyboard. */
    edit(message: EditAction) {
      send(message);
      if (mode === "annotate") iframe.focus();
    },
    capture(dataUrl: string, rect: Rect) {
      sendView();
      send({
        type: "capture",
        dataUrl,
        rect: { ...rect, left: rect.left + window.scrollX, top: rect.top + window.scrollY },
      });
    },
  };
}
