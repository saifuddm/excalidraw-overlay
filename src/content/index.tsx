import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { createOverlayMountPoint } from "./shadowRoot.ts";

function init() {
  if (document.getElementById("excalidraw-annotate-root")) return;
  createRoot(createOverlayMountPoint()).render(<App />);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
