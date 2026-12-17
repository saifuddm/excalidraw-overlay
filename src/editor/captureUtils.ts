import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import type { Rect } from "../shared/protocol";

function dataUrlToMimeType(dataUrl: string) {
  const match = dataUrl.match(/^data:([^;]+);base64,/i);
  return match?.[1] ?? "image/png";
}

export function createCaptureFileData(dataUrl: string): BinaryFileData {
  return {
    id: `file-${crypto.randomUUID()}` as BinaryFileData["id"],
    dataURL: dataUrl as BinaryFileData["dataURL"],
    mimeType: dataUrlToMimeType(dataUrl) as BinaryFileData["mimeType"],
    created: Date.now(),
  };
}

/**
 * The captured image with a red border, grouped. rect is in document
 * coordinates, which are also scene coordinates.
 */
export function buildCaptureGroupElements(
  rect: Rect,
  fileId: BinaryFileData["id"],
) {
  const groupIds = [`group-${crypto.randomUUID()}`];
  const box = {
    x: rect.left,
    y: rect.top,
    width: Math.max(1, rect.width),
    height: Math.max(1, rect.height),
    groupIds,
  };
  return convertToExcalidrawElements([
    { type: "image", fileId, ...box },
    {
      type: "rectangle",
      ...box,
      strokeColor: "#e03131",
      backgroundColor: "transparent",
      strokeWidth: 2,
      opacity: 50,
      roughness: 0,
    },
  ]);
}
