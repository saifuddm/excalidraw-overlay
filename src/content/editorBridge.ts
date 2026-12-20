import {
  CONNECT_MESSAGE,
  EDITOR_PATH,
  PANEL_CONNECT_MESSAGE,
  type Anchor,
  type Cursor,
  type EditAction,
  type KeyInfo,
  type Mode,
  type PanelKey,
  type Point,
  type Rect,
  type RenderedUnit,
  type ToEditor,
  type ToPage,
  type Tool,
} from "../shared/protocol";
import { pageKey } from "../shared/pageStore";
import {
  createAnchor,
  findsSame,
  isCurrent,
  referencePoint,
  resolveAnchors,
  targetIn,
  type Target,
} from "./anchors";
import { createBrowseLayer, LAYER_TAG } from "./browseLayer";

// How often the user's pointer is anchored and sent to the room.
const CURSOR_MS = 50;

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
  // notice: sharing stopped, and the room panel says why.
  onShow: (notice: boolean) => void,
  onRoom: (shared: boolean) => void,
) {
  let mode: Mode = "off";
  let port: MessagePort | null = null;
  // Whether the editor has loaded this page's scene. Until then it stays
  // hidden, so nothing drawn early is lost when the scene replaces it.
  let ready = false;
  const queue: { message: ToEditor; transfer: Transferable[] }[] = [];
  let anchors: Record<string, Anchor | null> = {};
  // Resolved anchors. New ones and ones the page removed are resolved on
  // the next use, together. Missing ones are looked for again together
  // once the page has changed or resized, at most once a second, since a
  // search reads every element with their tags.
  const resolved = new Map<string, Target | null>();
  let lastRetry = 0;
  let changed = true;

  const send = (message: ToEditor, transfer: Transferable[] = []) =>
    port ? port.postMessage(message, transfer) : queue.push({ message, transfer });

  const resolve = (key: string) => {
    if (!anchors[key]) return null;
    const known = resolved.get(key);
    const retry = changed && performance.now() - lastRetry > 1000;
    if (known && isCurrent(known)) return known;
    if (known === null && !retry) return null;
    // A miss: resolve it with every other anchor that needs it.
    const stale: Record<string, Anchor> = {};
    for (const [name, anchor] of Object.entries(anchors)) {
      const target = resolved.get(name);
      if (anchor && (target === undefined || (target ? !isCurrent(target) : retry))) stale[name] = anchor;
    }
    if (Object.keys(stale).length > 0) {
      for (const [name, target] of Object.entries(resolveAnchors(stale))) resolved.set(name, target);
      if (retry) {
        lastRetry = performance.now();
        changed = false;
      }
    }
    return resolved.get(key) ?? null;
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
        queue.splice(0, queue.length, { message: { type: "mode", mode }, transfer: [] });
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
      for (const { message, transfer } of queue.splice(0)) port.postMessage(message, transfer);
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
      const target = resolve(key);
      const point = target && referencePoint(target);
      positions[key] = point && { x: point.x + window.scrollX, y: point.y + window.scrollY };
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

  // The room panel's port to this script, to close its popover when the
  // user presses anywhere else: the page, the toolbar or the editor.
  let panelPort: MessagePort | null = null;
  const closePanel = () => panelPort?.postMessage({ type: "close" });
  window.addEventListener("pointerdown", (event) => event.isTrusted && closePanel(), true);

  // Whether the page is in a room, so the user's pointer goes to it while
  // they annotate. In Browse it stays here: it would send the room the text
  // of whatever they read.
  let shared = false;
  // The pointer, in document coordinates, waiting to be anchored, and
  // whether there is one: anchoring reads the page, so it runs at most
  // every CURSOR_MS.
  let pointer: Point | null = null;
  let pointerPending = false;
  let pointerTimer = 0;
  // The page key the editor has loaded, or is loading.
  let href = pageKey(location.href);
  // The element each other person's cursor was last found on.
  const cursorTargets = new Map<string, { anchor: Anchor; target: Target | null }>();

  function trackPointer(point: Point | null) {
    if (!shared || !ready) return;
    pointer = point;
    pointerPending = true;
    if (!pointerTimer) pointerTimer = window.setTimeout(anchorPointer, CURSOR_MS);
  }

  /** Drops a pointer sample not yet sent, when the page, the room or the mode changes. */
  function resetPointer() {
    window.clearTimeout(pointerTimer);
    pointerTimer = 0;
    pointerPending = false;
    pointer = null;
  }

  function anchorPointer() {
    pointerTimer = 0;
    if (!pointerPending) return;
    pointerPending = false;
    // A single-page app may have moved on before the page check noticed:
    // the page's text then belongs to a page the room isn't for.
    checkPage();
    if (!ready) return;
    let cursor: Cursor | null = null;
    if (pointer) {
      // Find the page element under the pointer, not the editor.
      const events = iframe.style.pointerEvents;
      iframe.style.pointerEvents = "none";
      cursor = { ...pointer, anchor: createAnchor({ key: "", ...pointer, width: 0, height: 0 }) };
      iframe.style.pointerEvents = events;
    }
    send({ type: "cursor", cursor });
  }

  /** Where another person's cursor is in this window: on the same element, or else at their page position. */
  function placeCursor(peer: string, { x, y, anchor }: Cursor): Point {
    if (!anchor) return { x, y };
    const known = cursorTargets.get(peer);
    // A pointer moving over one element names the same element each time;
    // find it again only when it changes.
    const sameElement =
      known?.target &&
      isCurrent(known.target) &&
      findsSame({ ...known.anchor, offset: undefined }, { ...anchor, offset: undefined });
    const target = sameElement ? targetIn(known.target!.element, anchor) : resolveAnchors({ [peer]: anchor })[peer];
    cursorTargets.set(peer, { anchor, target });
    const point = target && referencePoint(target);
    return point ? { x: point.x + window.scrollX + anchor.dx, y: point.y + window.scrollY + anchor.dy } : { x, y };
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
      case "show":
        onShow(false);
        return;
      case "notice":
        onShow(true);
        return;
      case "press":
        closePanel();
        return;
      case "room":
        shared = message.shared;
        resetPointer();
        cursorTargets.clear();
        onRoom(shared);
        return;
      case "pointer":
        if (mode === "annotate") trackPointer(message.point);
        return;
      case "cursors": {
        const positions: Record<string, Point> = {};
        for (const [peer, cursor] of Object.entries(message.cursors)) positions[peer] = placeCursor(peer, cursor);
        for (const peer of cursorTargets.keys()) if (!(peer in message.cursors)) cursorTargets.delete(peer);
        send({ type: "cursorPositions", positions });
        return;
      }
      case "anchors":
        // Keep what still stands for the same anchor: resolving reads the page.
        for (const key of resolved.keys()) {
          if (!findsSame(anchors[key] ?? null, message.anchors[key] ?? null)) resolved.delete(key);
        }
        anchors = message.anchors;
        if (mode === "annotate") sendView();
        return;
      case "anchorRequest": {
        // A request from the last page's scene, before the next one loads,
        // must not quote the new page. The editor saves those drawings
        // where they are when it leaves the page.
        checkPage();
        if (!ready) return;
        // Anchoring finds the text under each drawing by hit testing, which
        // the editor frame would otherwise catch.
        const events = iframe.style.pointerEvents;
        iframe.style.pointerEvents = "none";
        const created = Object.fromEntries(message.units.map((unit) => [unit.key, createAnchor(unit)]));
        iframe.style.pointerEvents = events;
        send({ type: "anchored", anchors: created });
        return;
      }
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
    if (external) {
      changed = true;
      schedule();
    }
  };
  const observer = new MutationObserver(onDomChange);
  const resizeObserver = new ResizeObserver(() => {
    changed = true;
    schedule();
  });
  document.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", () => {
    // Media queries can show an anchor's element without changing the DOM.
    changed = true;
    schedule();
  });

  // Single-page apps change the URL without reloading the content script.
  // Fragment changes keep the same page and scene. The old scene hides at
  // once, so nothing drawn or pointed at on the new page goes to the old
  // page or its room.
  function checkPage() {
    if (pageKey(location.href) === href) return;
    href = pageKey(location.href);
    resetPointer();
    cursorTargets.clear();
    ready = false;
    showEditor();
    browseLayer.clear();
    anchors = {};
    resolved.clear();
    send({ type: "page" });
  }
  // Chromium says when the URL changes. The poll covers browsers without
  // the Navigation API, which leave the old scene up to a second.
  (window as { navigation?: EventTarget }).navigation?.addEventListener("currententrychange", checkPage);
  window.setInterval(checkPage, 1000);

  return {
    setMode(next: Mode) {
      // The editor drops the user's cursor when they stop annotating.
      if (next !== "annotate") resetPointer();
      mode = next;
      if (mode !== "browse") browseLayer.clear();
      if (mode === "off") {
        observer.disconnect();
        resizeObserver.disconnect();
      } else {
        // The page went unwatched while off.
        changed = true;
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
    /**
     * Connects a room panel frame to the editor, once it has loaded. The
     * panel gets its end of a channel to the editor, and one to this script
     * for sizing; this script keeps no end of the editor's.
     */
    async connectPanel(frame: HTMLIFrameElement, onMessage: (data: unknown) => void) {
      await registered;
      const toEditor = new MessageChannel();
      const toPage = new MessageChannel();
      toPage.port1.onmessage = ({ data }) => {
        // Overlay keys pressed in the panel, which only the panel's own
        // trusted keydown sends.
        const key = (data as Partial<PanelKey> | null)?.type === "key" ? (data as PanelKey).info : null;
        if (key) {
          if (typeof key.code === "string" && typeof key.key === "string") {
            onKey({ code: key.code, key: key.key, altKey: !!key.altKey, shiftKey: !!key.shiftKey, typing: !!key.typing });
          }
          return;
        }
        onMessage(data);
      };
      panelPort = toPage.port1;
      send({ type: "panel", port: toEditor.port1 }, [toEditor.port1]);
      frame.contentWindow?.postMessage(
        { type: PANEL_CONNECT_MESSAGE, token },
        new URL(chrome.runtime.getURL("")).origin,
        [toPage.port2, toEditor.port2],
      );
      return toPage.port1;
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
