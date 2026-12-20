import { type EditAction, STROKE_COLORS, type Tool, TOOLS } from "../../shared/protocol";
import Icon from "./icons";
import {
  getSwatchStyle,
  getToolButtonStyle,
  groupStyle,
  separatorStyle,
} from "./modeToggleStyles";

// Excalidraw's own shortcuts, which still work in the editor.
const TOOL_LABELS: Record<Tool, string> = {
  selection: "Select (V)",
  rectangle: "Rectangle (R)",
  ellipse: "Ellipse (O)",
  arrow: "Arrow (A)",
  freedraw: "Draw (P)",
  text: "Text (T)",
  partialEraser: "Eraser",
  eraser: "Stroke eraser (E)",
};

const MOD = /Mac/.test(navigator.userAgent) ? "⌘" : "Ctrl+";

interface DrawingToolsProps {
  tool: Tool | null;
  color: string;
  onEdit: (action: EditAction) => void;
}

export default function DrawingTools({ tool, color, onEdit }: DrawingToolsProps) {
  // Only the user may edit the drawing, never a page script.
  const trusted = (action: EditAction) => (event: React.MouseEvent) =>
    event.nativeEvent.isTrusted && onEdit(action);
  const separator = <span style={separatorStyle} aria-hidden="true" />;

  return (
    <>
      {separator}
      <div style={groupStyle} role="group" aria-label="Tools">
        {TOOLS.map((value) => (
          <button
            key={value}
            type="button"
            className="xa-btn"
            aria-pressed={tool === value}
            aria-label={TOOL_LABELS[value]}
            title={TOOL_LABELS[value]}
            onClick={trusted({ type: "tool", tool: value })}
            style={getToolButtonStyle(tool === value)}
          >
            <Icon name={value} />
          </button>
        ))}
      </div>
      {separator}
      <div style={{ ...groupStyle, gap: "4px" }} role="group" aria-label="Color">
        {STROKE_COLORS.map(({ name, value }) => {
          const isActive = color.toLowerCase() === value;
          return (
            <button
              key={value}
              type="button"
              className="xa-swatch"
              aria-pressed={isActive}
              aria-label={name}
              title={name}
              onClick={trusted({ type: "color", color: value })}
              style={getSwatchStyle(value, isActive)}
            />
          );
        })}
      </div>
      {separator}
      <div style={groupStyle}>
        <button
          type="button"
          className="xa-btn"
          aria-label="Undo"
          title={`Undo (${MOD}Z)`}
          onClick={trusted({ type: "history", action: "undo" })}
          style={getToolButtonStyle(false)}
        >
          <Icon name="undo" />
        </button>
        <button
          type="button"
          className="xa-btn"
          aria-label="Redo"
          title={`Redo (${MOD}Shift+Z)`}
          onClick={trusted({ type: "history", action: "redo" })}
          style={getToolButtonStyle(false)}
        >
          <Icon name="redo" />
        </button>
      </div>
    </>
  );
}
