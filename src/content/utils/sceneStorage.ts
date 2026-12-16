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

    const sceneJson = serializeAsJSON(elements, appState, {}, "local");
    // The background stores the scene under this tab's origin, so other
    // sites can't load or overwrite it.
    const response = (await chrome.runtime.sendMessage({
      type: "EXCALIDRAW_SAVE_SCENE",
      sceneJson,
      files: filesToSave,
    })) as { success?: boolean; error?: string } | undefined;
    if (!response?.success) throw new Error(response?.error ?? "Save failed.");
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
    const response = (await chrome.runtime.sendMessage({
      type: "EXCALIDRAW_LOAD_SCENE",
    })) as
      | { sceneJson?: string | null; files?: BinaryFileData[]; error?: string }
      | undefined;
    if (response?.error) throw new Error(response.error);
    const sceneJson = response?.sceneJson;
    if (typeof sceneJson !== "string") {
      api.setToast({ message: "Nothing saved on this site yet" });
      return;
    }

    const parsed = JSON.parse(sceneJson) as Parameters<typeof restore>[0];
    const restored = restore(parsed, null, null);

    api.resetScene();

    const files = Array.isArray(response?.files) ? response.files : [];
    if (files.length > 0) api.addFiles(files);

    api.updateScene({
      elements: restored.elements,
      appState: restored.appState,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    api.setToast({ message: "Loaded" });
  } catch (err) {
    console.error("Failed to load scene:", err);
    api.setToast({ message: "Failed to load" });
  }
}
