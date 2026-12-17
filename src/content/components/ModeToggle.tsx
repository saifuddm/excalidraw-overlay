import type { Dispatch, SetStateAction } from "react";
import type { Mode } from "../../shared/protocol";
import Icon from "./icons";
import { getModeButtonStyle, segmentedStyle, shortcutStyle } from "./modeToggleStyles";

const MODES: { mode: Exclude<Mode, "off">; label: string; shortcut: string }[] = [
  { mode: "browse", label: "Browse", shortcut: "Alt+B" },
  { mode: "annotate", label: "Annotate", shortcut: "Alt+A" },
  { mode: "capture", label: "Capture", shortcut: "Alt+C" },
];

interface ModeToggleProps {
  mode: Mode;
  setMode: Dispatch<SetStateAction<Mode>>;
}

export default function ModeToggle({ mode, setMode }: ModeToggleProps) {
  return (
    <div style={segmentedStyle} role="group" aria-label="Mode">
      {MODES.map(({ mode: value, label, shortcut }) => {
        const isActive = mode === value;
        return (
          <button
            key={value}
            type="button"
            className="xa-btn"
            aria-pressed={isActive}
            // Only the user may switch modes, never a page script.
            onClick={(event) => event.nativeEvent.isTrusted && setMode(value)}
            style={getModeButtonStyle(isActive)}
            title={`${label} (${shortcut})`}
          >
            <Icon name={value} />
            <span>{label}</span>
            <span style={shortcutStyle}>{shortcut}</span>
          </button>
        );
      })}
    </div>
  );
}
