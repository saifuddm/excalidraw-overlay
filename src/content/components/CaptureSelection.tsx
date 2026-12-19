import { useMemo, useState } from "react";
import type { CaptureResult, SelectionRect } from "../types";

interface CaptureSelectionProps {
  onDone: (result?: CaptureResult) => void;
}

function normalizeRect(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
): SelectionRect {
  const left = Math.min(startX, currentX);
  const top = Math.min(startY, currentY);
  const width = Math.abs(currentX - startX);
  const height = Math.abs(currentY - startY);
  return { left, top, width, height };
}

export default function CaptureSelection({ onDone }: CaptureSelectionProps) {
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [current, setCurrent] = useState<{ x: number; y: number } | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const selectionRect = useMemo(() => {
    if (!start || !current) return null;
    return normalizeRect(start.x, start.y, current.x, current.y);
  }, [start, current]);

  const handleMouseDown: React.MouseEventHandler<HTMLDivElement> = (event) => {
    event.preventDefault();
    // Only a real drag by the user may start a capture, never a page script.
    if (!event.nativeEvent.isTrusted) return;
    setStart({ x: event.clientX, y: event.clientY });
    setCurrent({ x: event.clientX, y: event.clientY });
  };

  const handleMouseMove: React.MouseEventHandler<HTMLDivElement> = (event) => {
    if (!start) return;
    event.preventDefault();
    setCurrent({ x: event.clientX, y: event.clientY });
  };

  const handleMouseUp: React.MouseEventHandler<HTMLDivElement> = async (
    event,
  ) => {
    if (!start || !event.nativeEvent.isTrusted) return;
    event.preventDefault();

    const rect = normalizeRect(start.x, start.y, event.clientX, event.clientY);
    setStart(null);
    setCurrent(null);

    if (rect.width < 4 || rect.height < 4) {
      onDone();
      return;
    }

    let captureResult: CaptureResult | undefined;

    try {
      setIsCapturing(true);
      // Let the browser repaint without the dimmed backdrop and hint so they
      // don't end up in the screenshot.
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      const response = (await chrome.runtime.sendMessage({
        type: "CAPTURE_VISIBLE_TAB",
        region: rect,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
        },
      })) as { dataUrl?: string; error?: string };

      if (response?.error || !response?.dataUrl) {
        throw new Error(response?.error ?? "Capture failed.");
      }
      captureResult = {
        dataUrl: response.dataUrl,
        rect,
      };
    } catch (error) {
      console.error("Capture selection failed:", error);
    } finally {
      setIsCapturing(false);
      onDone(captureResult);
    }
  };

  const pillStyle: React.CSSProperties = {
    position: "fixed",
    left: "50%",
    // Below the toolbar's default place.
    top: "64px",
    transform: "translateX(-50%)",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "8px 14px",
    borderRadius: "999px",
    background: "rgba(15, 17, 21, 0.92)",
    border: "1px solid rgba(148, 163, 184, 0.18)",
    boxShadow: "0 10px 30px -8px rgb(0 0 0 / 0.5)",
    color: "#f8fafc",
    fontSize: "12px",
    fontFamily: "ui-sans-serif, system-ui, -apple-system, sans-serif",
    pointerEvents: "none",
    whiteSpace: "nowrap",
  };
  const kbdStyle: React.CSSProperties = {
    padding: "1px 6px",
    borderRadius: "4px",
    border: "1px solid rgba(148, 163, 184, 0.3)",
    color: "#94a3b8",
    fontSize: "11px",
    fontFamily: "ui-monospace, Menlo, Consolas, monospace",
  };

  return (
    <div
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147483647,
        cursor: "crosshair",
        pointerEvents: "auto",
        // While selecting, the selection's shadow dims everything around it.
        background:
          selectionRect || isCapturing ? "transparent" : "rgba(15, 17, 21, 0.35)",
      }}
    >
      {selectionRect && (
        <div
          style={{
            position: "fixed",
            left: selectionRect.left,
            top: selectionRect.top,
            width: selectionRect.width,
            height: selectionRect.height,
            border: "2px solid #38bdf8",
            borderRadius: "2px",
            boxShadow: "0 0 0 100vmax rgba(15, 17, 21, 0.45)",
            boxSizing: "border-box",
            pointerEvents: "none",
          }}
        >
          <span
            style={{
              position: "absolute",
              right: 0,
              top: "100%",
              marginTop: "6px",
              padding: "2px 6px",
              borderRadius: "4px",
              background: "#38bdf8",
              color: "#0f1115",
              fontSize: "11px",
              fontWeight: 600,
              fontFamily: "ui-monospace, Menlo, Consolas, monospace",
              whiteSpace: "nowrap",
            }}
          >
            {Math.round(selectionRect.width)} × {Math.round(selectionRect.height)}
          </span>
        </div>
      )}
      {!isCapturing && !selectionRect && (
        <div style={pillStyle}>
          Drag to select an area
          <span style={kbdStyle}>Esc</span>
          <span style={{ color: "#94a3b8" }}>to cancel</span>
        </div>
      )}
    </div>
  );
}
