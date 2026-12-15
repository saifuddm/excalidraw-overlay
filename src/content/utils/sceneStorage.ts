import {
  serializeAsJSON,
  restore,
  CaptureUpdateAction,
} from "@excalidraw/excalidraw";
import type {
  ExcalidrawImperativeAPI,
  BinaryFileData,
} from "@excalidraw/excalidraw/types";

type ElementWithFileId = { type: string; fileId?: string | null };

const STORAGE_KEY_SCENE = "excalidraw-annotate-scene";

function getFileIdsFromElements(
  elements: readonly ElementWithFileId[],
): string[] {
  const ids = new Set<string>();
  for (const el of elements) {
    if (el.type === "image" && el.fileId) ids.add(el.fileId);
  }
  return Array.from(ids);
}

export async function saveScene(
  api: ExcalidrawImperativeAPI | null,
): Promise<void> {
  if (!api) return;
  try {
    const elements = api.getSceneElementsIncludingDeleted();
    const appState = api.getAppState();
    const files = api.getFiles();
    const fileIds = getFileIdsFromElements(elements);
    const filesToSave = fileIds
      .map((id) => files[id])
      .filter((f): f is BinaryFileData => f != null);

    // Write images before the scene, so a failed image save (e.g. a message
    // over the size limit) leaves the previous scene and its images intact.
    await new Promise<void>((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: "EXCALIDRAW_SAVE_FILES", files: filesToSave },
        (response) => {
          if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
          else if (response?.success === false) reject(new Error(response?.error));
          else resolve();
        },
      );
    });

    const sceneJson = serializeAsJSON(elements, appState, {}, "local");
    await new Promise<void>((resolve, reject) => {
      chrome.storage.local.set({ [STORAGE_KEY_SCENE]: sceneJson }, () => {
        if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
        else resolve();
      });
    });
    api.setToast({ message: "Saved" });
  } catch (err) {
    console.error("Failed to save scene:", err);
    api.setToast({ message: "Failed to save" });
  }
}

export async function loadScene(
  api: ExcalidrawImperativeAPI | null,
): Promise<void> {
  if (!api) return;
  try {
    const result = await new Promise<{ [key: string]: unknown }>(
      (resolve, reject) => {
        chrome.storage.local.get([STORAGE_KEY_SCENE], (res) => {
          if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
          else resolve(res);
        });
      },
    );
    const sceneJson = result[STORAGE_KEY_SCENE];
    if (typeof sceneJson !== "string") return;

    const parsed = JSON.parse(sceneJson) as Parameters<typeof restore>[0];
    const restored = restore(parsed, null, null);

    const fileIds = getFileIdsFromElements(restored.elements);
    const files =
      fileIds.length > 0
        ? await new Promise<BinaryFileData[]>((resolve, reject) => {
            chrome.runtime.sendMessage(
              { type: "EXCALIDRAW_LOAD_FILES", fileIds },
              (response) => {
                if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
                else resolve(Array.isArray(response?.files) ? response.files : []);
              },
            );
          })
        : [];

    // Keep the live viewport, which scroll sync keeps aligned with the page.
    // The saved appState has no scroll (Excalidraw doesn't export it), so
    // restore() and resetScene() would put the canvas back at 0,0 and shift
    // the drawings by the page's scroll offset. Reset and update in the same
    // tick so React batches them and the viewport never visibly jumps.
    const { scrollX, scrollY, zoom } = api.getAppState();
    api.resetScene();
    if (files.length > 0) api.addFiles(files);
    api.updateScene({
      elements: restored.elements,
      appState: { ...restored.appState, scrollX, scrollY, zoom },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    api.setToast({ message: "Loaded" });
  } catch (err) {
    console.error("Failed to load scene:", err);
    api.setToast({ message: "Failed to load" });
  }
}
