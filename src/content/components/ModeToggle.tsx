import type { Dispatch, SetStateAction } from "react";
import type { Mode } from "../../shared/protocol";
import Icon from "./icons";
import { getToolButtonStyle, groupStyle } from "./modeToggleStyles";

const ALT = /Mac/.test(navigator.userAgent) ? "⌥" : "Alt+";

const MODES: { mode: Exclude<Mode, "off">; label: string; shortcut: string }[] = [
  { mode: "browse", label: "Browse", shortcut: `${ALT}B` },
  { mode: "annotate", label: "Annotate", shortcut: `${ALT}A` },
  { mode: "capture", label: "Capture", shortcut: `${ALT}C` },
];

interface ModeToggleProps {
  mode: Mode;
  setMode: Dispatch<SetStateAction<Mode>>;
}

export default function ModeToggle({ mode, setMode }: ModeToggleProps) {
  return (
    <div style={groupStyle} role="group" aria-label="Mode">
      {MODES.map(({ mode: value, label, shortcut }) => {
        const isActive = mode === value;
        return (
          <button
            key={value}
            type="button"
            className="xa-btn"
            aria-pressed={isActive}
            aria-label={label}
            // Only the user may switch modes, never a page script.
            onClick={(event) => event.nativeEvent.isTrusted && setMode(value)}
            style={getToolButtonStyle(isActive)}
            title={`${label} (${shortcut})`}
          >
            <Icon name={value} />
          </button>
        );
      })}
    </div>
  );
}
