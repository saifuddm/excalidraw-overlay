import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { createOverlayMountPoint } from "./shadowRoot.ts";

function init() {
  if (document.getElementById("excalidraw-annotate-root")) return;
  const { host, shadowRoot, mountPoint } = createOverlayMountPoint();
  createRoot(mountPoint).render(<App shadowRoot={shadowRoot} host={host} />);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
