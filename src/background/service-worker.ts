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

const IDB_DATABASE_NAME = "excalidraw-annotate";
const IDB_OBJECT_STORE_FILES = "files";

type ExcalidrawFileRecord = {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
};

function openExcalidrawIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_DATABASE_NAME, 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_OBJECT_STORE_FILES)) {
        db.createObjectStore(IDB_OBJECT_STORE_FILES, { keyPath: "id" });
      }
    };
  });
}

async function saveExcalidrawFiles(
  files: ExcalidrawFileRecord[],
): Promise<void> {
  const db = await openExcalidrawIDB();
  const tx = db.transaction(IDB_OBJECT_STORE_FILES, "readwrite");
  const store = tx.objectStore(IDB_OBJECT_STORE_FILES);
  store.clear();
  for (const file of files) {
    store.put(file);
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function loadExcalidrawFiles(
  fileIds: string[],
): Promise<ExcalidrawFileRecord[]> {
  const db = await openExcalidrawIDB();
  const tx = db.transaction(IDB_OBJECT_STORE_FILES, "readonly");
  const store = tx.objectStore(IDB_OBJECT_STORE_FILES);
  const files: ExcalidrawFileRecord[] = [];
  for (const id of fileIds) {
    const file = await new Promise<ExcalidrawFileRecord | undefined>(
      (resolve, reject) => {
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      },
    );
    if (file) files.push(file);
  }
  db.close();
  return files;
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

function isFileRecord(value: unknown): value is ExcalidrawFileRecord {
  const f = value as ExcalidrawFileRecord | null;
  return (
    !!f &&
    typeof f.id === "string" &&
    typeof f.mimeType === "string" &&
    f.mimeType.startsWith("image/") &&
    typeof f.dataURL === "string" &&
    f.dataURL.startsWith("data:image/") &&
    isFiniteNumber(f.created)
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

  if (message?.type === "EXCALIDRAW_SAVE_FILES") {
    const files: unknown = message.files;
    if (!Array.isArray(files) || !files.every(isFileRecord)) {
      sendResponse({ success: false, error: "Invalid files payload." });
      return false;
    }
    saveExcalidrawFiles(files)
      .then(() => sendResponse({ success: true }))
      .catch((err) => {
        console.error("Excalidraw save files failed:", err);
        sendResponse({ success: false, error: String(err) });
      });
    return true;
  }

  if (message?.type === "EXCALIDRAW_LOAD_FILES") {
    const fileIds: unknown = message.fileIds;
    if (
      !Array.isArray(fileIds) ||
      !fileIds.every((id) => typeof id === "string")
    ) {
      sendResponse({ files: [] });
      return false;
    }
    loadExcalidrawFiles(fileIds)
      .then((files) => sendResponse({ files }))
      .catch((err) => {
        console.error("Excalidraw load files failed:", err);
        sendResponse({ files: [] });
      });
    return true;
  }

  return false;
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
