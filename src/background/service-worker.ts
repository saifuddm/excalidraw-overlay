import { mayHaveAnnotations, pageKey, roomOf } from "../shared/pageStore";
import { EDITOR_PATH, JOIN_PATH, PANEL_PATH } from "../shared/protocol";
import { isSharePage } from "../shared/shareLink";

type CaptureRegion = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type CaptureViewport = {
  width: number;
  height: number;
};

const tokenKey = (tabId: number) => `editor-token:${tabId}`;

/** The tab whose top frame sent this message, or null for anyone else. */
function pageTab(sender: chrome.runtime.MessageSender) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0) return null;
  return sender.tab?.id != null && sender.tab.url ? sender.tab : null;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function isCaptureRegion(value: unknown): value is CaptureRegion {
  const r = value as CaptureRegion | null;
  return (
    !!r &&
    isFiniteNumber(r.left) &&
    isFiniteNumber(r.top) &&
    isFiniteNumber(r.width) &&
    isFiniteNumber(r.height) &&
    r.width > 0 &&
    r.height > 0
  );
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only this extension's own content scripts and pages may talk to us.
  if (sender.id !== chrome.runtime.id) return false;

  if (message?.type === "CAPTURE_VISIBLE_TAB") {
    const tab = sender.tab;
    // Capture only from the overlay in the top frame of the active tab, and
    // only that tab's own window, never whichever window has focus.
    if (!tab?.active || tab.windowId == null || sender.frameId !== 0) {
      sendResponse({ error: "Capture is only available in the active tab." });
      return false;
    }
    if (!isCaptureRegion(message.region)) {
      sendResponse({ error: "Invalid capture region." });
      return false;
    }
    const viewport = message.viewport as CaptureViewport | undefined;
    handleCaptureVisibleTab(
      tab.windowId,
      message.region,
      isFiniteNumber(viewport?.width) && isFiniteNumber(viewport?.height)
        ? viewport
        : undefined
    )
      .then((dataUrl) => sendResponse({ dataUrl }))
      .catch((error: unknown) => {
        const message =
          error instanceof Error ? error.message : "Unknown capture error.";
        sendResponse({ error: message });
      });
    return true;
  }

  // The content script registers a token before it loads the editor iframe
  // and hands it the token with its message port. The page can't read the
  // token, so it can't connect to the editor in the content script's place.
  if (message?.type === "EDITOR_TOKEN") {
    const tab = pageTab(sender);
    if (!tab || typeof message.token !== "string") {
      sendResponse(false);
      return;
    }
    chrome.storage.session
      .set({ [tokenKey(tab.id!)]: message.token })
      .then(() => sendResponse(true));
    return true;
  }

  // The editor learns which page it annotates, and the room it's shared in,
  // from its tab, not from the page, so one site can never open another's
  // annotations. Only the editor learns the room: the page shares the
  // content script's DOM.
  if (message?.type === "EDITOR_HELLO") {
    const tab = sender.tab;
    if (
      sender.id !== chrome.runtime.id ||
      !sender.url?.startsWith(chrome.runtime.getURL(EDITOR_PATH)) ||
      tab?.id == null ||
      !tab.url
    ) {
      sendResponse(undefined);
      return;
    }
    const key = tokenKey(tab.id);
    const url = pageKey(tab.url);
    Promise.all([chrome.storage.session.get(key), roomOf(url).catch(() => null)]).then(([stored, room]) => {
      sendResponse({ url, token: stored[key], room });
    });
    return true;
  }

  // The room panel proves the content script loaded it with the same token.
  // It learns nothing else here; the editor tells it the rest.
  if (message?.type === "PANEL_HELLO") {
    const tab = sender.tab;
    if (!sender.url?.startsWith(chrome.runtime.getURL(PANEL_PATH)) || tab?.id == null) {
      sendResponse(undefined);
      return;
    }
    const key = tokenKey(tab.id);
    chrome.storage.session.get(key).then((stored) => sendResponse({ token: stored[key] }));
    return true;
  }

  // A share link opened. Its page loads no scripts, so the content script
  // only says so; the link comes from the tab itself, and only from the
  // configured server. The join page asks the user before anything joins.
  if (message?.type === "OPEN_SHARE_LINK") {
    const tab = pageTab(sender);
    if (tab && sender.url && isSharePage(sender.url)) {
      void chrome.tabs.update(tab.id!, {
        url: `${chrome.runtime.getURL(JOIN_PATH)}#${encodeURIComponent(sender.url)}`,
      });
    }
    return false;
  }

  // Whether to show the page's drawings on arrival, and whether it's shared,
  // so its editor should run to hear of drawings that arrive later.
  if (message?.type === "PAGE_HAS_ANNOTATIONS") {
    const tab = pageTab(sender);
    if (!tab) {
      sendResponse({ annotations: false, shared: false });
      return;
    }
    const url = pageKey(tab.url!);
    Promise.all([mayHaveAnnotations(url).catch(() => false), roomOf(url).catch(() => null)]).then(
      ([annotations, room]) => sendResponse({ annotations, shared: room !== null }),
    );
    return true;
  }

  return false;
});

// 1.0 starts storage over in doodlepin-v1 and converts nothing from 0.x, so
// drop 0.x's database. Deleting one that isn't there does nothing, so this
// runs on every install event.
chrome.runtime.onInstalled.addListener(() => {
  indexedDB.deleteDatabase("doodlepin-pages");
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove(tokenKey(tabId));
});

async function handleCaptureVisibleTab(
  windowId: number,
  region: CaptureRegion,
  viewport: CaptureViewport | undefined
): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    chrome.tabs.captureVisibleTab(
      windowId,
      {
        format: "png",
      },
      (capturedDataUrl) => {
        const errorMessage = chrome.runtime.lastError?.message;
        if (errorMessage) {
          reject(new Error(errorMessage));
          return;
        }
        if (!capturedDataUrl) {
          reject(new Error("Capture returned no image."));
          return;
        }
        resolve(capturedDataUrl);
      }
    );
  });
  return cropDataUrl(dataUrl, region, viewport);
}

async function cropDataUrl(
  dataUrl: string,
  region: CaptureRegion,
  viewport: CaptureViewport | undefined
): Promise<string> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);

  const viewportWidth = Math.max(1, Math.floor(viewport?.width ?? bitmap.width));
  const viewportHeight = Math.max(1, Math.floor(viewport?.height ?? bitmap.height));

  const scaleX = bitmap.width / viewportWidth;
  const scaleY = bitmap.height / viewportHeight;

  const left = Math.max(0, Math.floor(region.left * scaleX));
  const top = Math.max(0, Math.floor(region.top * scaleY));
  const width = Math.max(1, Math.floor(region.width * scaleX));
  const height = Math.max(1, Math.floor(region.height * scaleY));

  const sourceWidth = Math.min(width, bitmap.width - left);
  const sourceHeight = Math.min(height, bitmap.height - top);

  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error("Capture area is out of bounds.");
  }

  const canvas = new OffscreenCanvas(sourceWidth, sourceHeight);
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Unable to initialize capture canvas.");
  }

  context.drawImage(
    bitmap,
    left,
    top,
    sourceWidth,
    sourceHeight,
    0,
    0,
    sourceWidth,
    sourceHeight
  );

  const croppedBlob = await canvas.convertToBlob({ type: "image/png" });
  return blobToDataUrl(croppedBlob);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read cropped image."));
    reader.readAsDataURL(blob);
  });
}
