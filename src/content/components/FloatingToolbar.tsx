import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "./icons";
import {
  dragHandleStyle,
  headerStyle,
  iconButtonStyle,
  minimizedIconButtonStyle,
  minimizedStyle,
  panelStyle,
  titleStyle,
  toolbarCss,
} from "./modeToggleStyles";

const Z_INDEX = 2147483647;

export interface ToolbarPosition {
  x: number;
  y: number;
}

interface FloatingToolbarProps {
  position: ToolbarPosition;
  onPositionChange: (pos: ToolbarPosition) => void;
  isMinimized: boolean;
  onMinimizedChange: (minimized: boolean) => void;
  onClose: () => void;
  extensionIconUrl: string;
  children: React.ReactNode;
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

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      setDragging(true);
      dragStart.current = {
        mouseX: e.clientX,
        mouseY: e.clientY,
        x: position.x,
        y: position.y,
      };
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    [position.x, position.y],
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - dragStart.current.mouseX;
      const dy = e.clientY - dragStart.current.mouseY;
      const newX = Math.max(0, dragStart.current.x + dx);
      const newY = Math.max(0, dragStart.current.y + dy);
      onPositionChange({ x: newX, y: newY });
    },
    [dragging, onPositionChange],
  );

  const handlePointerUp = useCallback(() => {
    setDragging(false);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    document.addEventListener("pointermove", handlePointerMove);
    document.addEventListener("pointerup", handlePointerUp);
    document.addEventListener("pointercancel", handlePointerUp);
    return () => {
      document.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("pointerup", handlePointerUp);
      document.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [dragging, handlePointerMove, handlePointerUp]);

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
      style={{
        position: "fixed",
        left: position.x,
        top: position.y,
        zIndex: Z_INDEX,
        pointerEvents: "auto",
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
        <div style={panelStyle}>
          <div style={headerStyle}>
            {dragHandle}
            <div style={titleStyle}>
              <img src={extensionIconUrl} alt="" width={16} height={16} />
              Excalidraw Annotate
            </div>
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
          {children}
        </div>
      )}
    </div>
  );
}
