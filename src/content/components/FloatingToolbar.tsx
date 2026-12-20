import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "./icons";
import {
  barStyle,
  dragHandleStyle,
  iconButtonStyle,
  minimizedIconButtonStyle,
  minimizedStyle,
  separatorStyle,
  toolbarCss,
} from "./modeToggleStyles";

const Z_INDEX = 2147483647;
const TOP = 12;

export interface ToolbarPosition {
  x: number;
  y: number;
}

interface FloatingToolbarProps {
  // Null until the user drags it: centered at the top.
  position: ToolbarPosition | null;
  onPositionChange: (pos: ToolbarPosition) => void;
  isMinimized: boolean;
  onMinimizedChange: (minimized: boolean) => void;
  onClose: () => void;
  extensionIconUrl: string;
  children: React.ReactNode;
}

/**
 * Keeps the whole toolbar in the window, whatever its width in this mode.
 * Sizes are in the toolbar's own CSS pixels: a page that sets `zoom` on
 * <html> zooms the toolbar too, so the window holds fewer of them.
 */
function useBounds(element: React.RefObject<HTMLDivElement | null>) {
  const [bounds, setBounds] = useState({ width: 0, height: 0, viewWidth: 0, viewHeight: 0, zoom: 1 });
  useEffect(() => {
    const measure = () => {
      const zoom = element.current?.currentCSSZoom || 1;
      setBounds({
        width: element.current?.offsetWidth ?? 0,
        height: element.current?.offsetHeight ?? 0,
        viewWidth: document.documentElement.clientWidth / zoom,
        viewHeight: window.innerHeight / zoom,
        zoom,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (element.current) observer.observe(element.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [element]);
  return bounds;
}

export default function FloatingToolbar({
  position,
  onPositionChange,
  isMinimized,
  onMinimizedChange,
  onClose,
  extensionIconUrl,
  children,
}: FloatingToolbarProps) {
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef({ mouseX: 0, mouseY: 0, x: 0, y: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const { width, height, viewWidth, viewHeight, zoom } = useBounds(ref);

  const clampX = (x: number) => Math.max(0, Math.min(x, viewWidth - width));
  const clampY = (y: number) => Math.max(0, Math.min(y, viewHeight - height));
  const left = clampX(position ? position.x : (viewWidth - width) / 2);
  const top = clampY(position ? position.y : TOP);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    setDragging(true);
    dragStart.current = { mouseX: e.clientX, mouseY: e.clientY, x: left, y: top };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = useCallback(
    (e: PointerEvent) => {
      const dx = (e.clientX - dragStart.current.mouseX) / zoom;
      const dy = (e.clientY - dragStart.current.mouseY) / zoom;
      onPositionChange({
        x: Math.max(0, Math.min(dragStart.current.x + dx, viewWidth - width)),
        y: Math.max(0, Math.min(dragStart.current.y + dy, viewHeight - height)),
      });
    },
    [onPositionChange, viewWidth, viewHeight, width, height, zoom],
  );

  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    document.addEventListener("pointermove", handlePointerMove);
    document.addEventListener("pointerup", stop);
    document.addEventListener("pointercancel", stop);
    return () => {
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerup", stop);
      document.removeEventListener("pointercancel", stop);
    };
  }, [dragging, handlePointerMove]);

  const dragHandle = (
    <div
      role="button"
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") e.preventDefault();
      }}
      style={{ ...dragHandleStyle, cursor: dragging ? "grabbing" : "grab" }}
      title="Drag to move"
      aria-label="Drag to move toolbar"
    >
      <Icon name="grip" size={14} />
    </div>
  );

  return (
    <div
      ref={ref}
      style={{
        position: "fixed",
        left,
        top,
        zIndex: Z_INDEX,
        pointerEvents: "auto",
        // Hidden until measured, so it doesn't jump into place.
        visibility: width ? "visible" : "hidden",
      }}
    >
      <style>{toolbarCss}</style>
      {isMinimized ? (
        <div style={minimizedStyle}>
          {dragHandle}
          <button
            type="button"
            className="xa-btn"
            onClick={() => onMinimizedChange(false)}
            style={minimizedIconButtonStyle}
            title="Open toolbar"
            aria-label="Open toolbar"
          >
            <img src={extensionIconUrl} alt="" width={22} height={22} />
          </button>
        </div>
      ) : (
        <div style={barStyle}>
          {dragHandle}
          {children}
          <span style={separatorStyle} aria-hidden="true" />
          <button
            type="button"
            className="xa-btn"
            onClick={() => onMinimizedChange(true)}
            style={iconButtonStyle}
            title="Minimize"
            aria-label="Minimize toolbar"
          >
            <Icon name="minimize" size={14} />
          </button>
          <button
            type="button"
            className="xa-btn xa-btn--danger"
            onClick={onClose}
            style={iconButtonStyle}
            title="Turn off (Alt+Shift+A)"
            aria-label="Turn off overlay"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
