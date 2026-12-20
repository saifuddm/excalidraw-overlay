import { createRoot } from "react-dom/client";
import { isSharePage } from "../shared/shareLink";
import App from "./App.tsx";
import { createOverlayMountPoint } from "./shadowRoot.ts";

function init() {
  if (document.getElementById("doodlepin-root")) return;
  const { host, shadowRoot, mountPoint } = createOverlayMountPoint();
  createRoot(mountPoint).render(<App shadowRoot={shadowRoot} host={host} />);
}

if (isSharePage(location.href)) {
  // A share link. The service worker reads it from the tab, so this script
  // never handles the room or its key, and opens the join page.
  void chrome.runtime.sendMessage({ type: "OPEN_SHARE_LINK" });
} else if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
