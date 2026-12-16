chrome.action.onClicked.addListener((tab) => {
  if (!tab.id) return;
  chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_EXTENSION" });
});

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
// v1 kept one scene for every site in chrome.storage.local; v2 keys scenes and
// their images by the page's origin.
const IDB_VERSION = 2;
const IDB_OBJECT_STORE_SCENES = "scenes";
const IDB_OBJECT_STORE_FILES = "files";
const LEGACY_STORAGE_KEY_SCENE = "excalidraw-annotate-scene";

type ExcalidrawFileRecord = {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
};

type SavedScene = {
  sceneJson: string | null;
  files: ExcalidrawFileRecord[];
};

function openExcalidrawIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_DATABASE_NAME, IDB_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onupgradeneeded = () => {
      const db = request.result;
      // Drop v1's global scene: its screenshots could come from any site.
      if (db.objectStoreNames.contains(IDB_OBJECT_STORE_FILES)) {
        db.deleteObjectStore(IDB_OBJECT_STORE_FILES);
      }
      chrome.storage.local.remove(LEGACY_STORAGE_KEY_SCENE);
      db.createObjectStore(IDB_OBJECT_STORE_SCENES, { keyPath: "origin" });
      db.createObjectStore(IDB_OBJECT_STORE_FILES, {
        keyPath: ["origin", "id"],
      });
    };
  });
}

// Every [origin, id] file key sorts between [origin] and [origin, []].
function filesOfOrigin(origin: string) {
  return IDBKeyRange.bound([origin], [origin, []]);
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveScene(origin: string, scene: SavedScene): Promise<void> {
  const db = await openExcalidrawIDB();
  const tx = db.transaction(
    [IDB_OBJECT_STORE_SCENES, IDB_OBJECT_STORE_FILES],
    "readwrite",
  );
  tx.objectStore(IDB_OBJECT_STORE_SCENES).put({
    origin,
    sceneJson: scene.sceneJson,
  });
  const files = tx.objectStore(IDB_OBJECT_STORE_FILES);
  files.delete(filesOfOrigin(origin));
  for (const file of scene.files) {
    files.put({ origin, id: file.id, file });
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
}

async function loadScene(origin: string): Promise<SavedScene> {
  const db = await openExcalidrawIDB();
  const tx = db.transaction(
    [IDB_OBJECT_STORE_SCENES, IDB_OBJECT_STORE_FILES],
    "readonly",
  );
  const [scene, files] = await Promise.all([
    requestResult<{ sceneJson: string } | undefined>(
      tx.objectStore(IDB_OBJECT_STORE_SCENES).get(origin),
    ),
    requestResult<{ file: ExcalidrawFileRecord }[]>(
      tx.objectStore(IDB_OBJECT_STORE_FILES).getAll(filesOfOrigin(origin)),
    ),
  ]);
  db.close();
  return {
    sceneJson: scene?.sceneJson ?? null,
    files: files.map((record) => record.file),
  };
}

/**
 * The site a scene belongs to, taken from the tab that sent the message
 * rather than from the message, so one site can never name another's scene.
 */
function getSceneOrigin(sender: chrome.runtime.MessageSender): string | null {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.url) {
    return null;
  }
  const url = new URL(sender.url);
  // file: and other opaque-origin pages all report "null"; key them by URL so
  // they don't share one scene.
  return url.origin !== "null" ? url.origin : url.href.split("#")[0];
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "CAPTURE_VISIBLE_TAB") {
    handleCaptureVisibleTab(
      message.region as CaptureRegion,
      message.viewport as CaptureViewport | undefined
    )
      .then((dataUrl) => sendResponse({ dataUrl }))
      .catch((error: unknown) => {
        const message =
          error instanceof Error ? error.message : "Unknown capture error.";
        sendResponse({ error: message });
      });
    return true;
  }

  if (message?.type === "GET_TAB_INFO") {
    sendResponse({
      url: sender.tab?.url ?? "",
      title: sender.tab?.title ?? "",
    });
  }

  if (message?.type === "EXCALIDRAW_SAVE_SCENE") {
    const origin = getSceneOrigin(sender);
    if (!origin || typeof message.sceneJson !== "string") {
      sendResponse({ success: false, error: "Can't save on this page." });
      return;
    }
    saveScene(origin, {
      sceneJson: message.sceneJson,
      files: Array.isArray(message.files) ? message.files : [],
    })
      .then(() => sendResponse({ success: true }))
      .catch((err) => {
        console.error("Excalidraw save scene failed:", err);
        sendResponse({ success: false, error: String(err) });
      });
    return true;
  }

  if (message?.type === "EXCALIDRAW_LOAD_SCENE") {
    const origin = getSceneOrigin(sender);
    if (!origin) {
      sendResponse({ sceneJson: null, files: [] });
      return;
    }
    loadScene(origin)
      .then((scene) => sendResponse(scene))
      .catch((err) => {
        console.error("Excalidraw load scene failed:", err);
        sendResponse({ error: String(err) });
      });
    return true;
  }

  return true;
});

async function handleCaptureVisibleTab(
  region: CaptureRegion,
  viewport: CaptureViewport | undefined
): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    chrome.tabs.captureVisibleTab(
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
