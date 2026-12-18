import { OVERLAY_ATTRIBUTE } from "./anchors";

const OVERLAY_Z_INDEX = "2147483000";

/**
 * Mounts the toolbar and the editor iframe in a closed shadow root, so the
 * page can't reach them and its styles don't apply.
 */
export function createOverlayMountPoint() {
  const host = document.createElement("div");
  host.id = "excalidraw-annotate-root";
  host.setAttribute(OVERLAY_ATTRIBUTE, "");
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.zIndex = OVERLAY_Z_INDEX;
  host.style.pointerEvents = "none";
  document.documentElement.appendChild(host);
  // Pages that re-render their whole document can drop the host. Put it
  // back, like the Browse layer does; the editor bridge replaces the editor
  // frame, which reloads when its host moves.
  new MutationObserver(() => {
    if (!host.isConnected) document.documentElement.appendChild(host);
  }).observe(document.documentElement, { childList: true });
  const shadowRoot = host.attachShadow({ mode: "closed" });

  const mountPoint = document.createElement("div");
  mountPoint.style.position = "fixed";
  mountPoint.style.inset = "0";
  mountPoint.style.pointerEvents = "none";
  // Above the iframe, which the bridge appends later.
  mountPoint.style.zIndex = "1";
  shadowRoot.appendChild(mountPoint);

  return { host, shadowRoot, mountPoint };
}
