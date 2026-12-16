import type { Dispatch, SetStateAction } from "react";
import type {
  Mode,
  ScrollableTargetOption,
  SyncScrollTargetMode,
} from "../types";
import Icon from "./icons";
import {
  actionButtonStyle,
  actionRowStyle,
  getModeButtonStyle,
  getSwitchStyle,
  getSwitchThumbStyle,
  segmentedStyle,
  selectStyle,
  settingRowStyle,
  settingsStyle,
  shortcutStyle,
} from "./modeToggleStyles";

const MODES: { mode: Exclude<Mode, "off">; label: string; shortcut: string }[] = [
  { mode: "browse", label: "Browse", shortcut: "Alt+B" },
  { mode: "annotate", label: "Annotate", shortcut: "Alt+A" },
  { mode: "capture", label: "Capture", shortcut: "Alt+C" },
];

interface ModeToggleProps {
  mode: Mode;
  setMode: Dispatch<SetStateAction<Mode>>;
  syncScrollEnabled: boolean;
  setSyncScrollEnabled: Dispatch<SetStateAction<boolean>>;
  syncScrollTargetMode: SyncScrollTargetMode;
  setSyncScrollTargetMode: Dispatch<SetStateAction<SyncScrollTargetMode>>;
  scrollableTargetOptions: ScrollableTargetOption[];
  onSave?: () => void;
  onLoad?: () => void;
  isSaveLoadDisabled?: boolean;
}

export default function ModeToggle({
  mode,
  setMode,
  syncScrollEnabled,
  setSyncScrollEnabled,
  syncScrollTargetMode,
  setSyncScrollTargetMode,
  scrollableTargetOptions,
  onSave,
  onLoad,
  isSaveLoadDisabled = false,
}: ModeToggleProps) {
  const hasSelectedElementMode = syncScrollTargetMode.startsWith("element:");
  const selectedElementId = hasSelectedElementMode
    ? syncScrollTargetMode.slice("element:".length)
    : null;
  const hasSelectedElement = selectedElementId
    ? scrollableTargetOptions.some((option) => option.id === selectedElementId)
    : true;
  const saveLoadDisabled = mode !== "annotate" || isSaveLoadDisabled;
  const saveLoadHint = mode !== "annotate" ? " (switch to Annotate first)" : "";

  return (
    <>
      <div style={segmentedStyle} role="group" aria-label="Mode">
        {MODES.map(({ mode: value, label, shortcut }) => {
          const isActive = mode === value;
          return (
            <button
              key={value}
              type="button"
              className="xa-btn"
              aria-pressed={isActive}
              onClick={() => setMode(value)}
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

      {(onSave != null || onLoad != null) && (
        <div style={actionRowStyle}>
          {onSave != null && (
            <button
              type="button"
              className="xa-btn"
              onClick={(event) => {
                if (event.nativeEvent.isTrusted) onSave();
              }}
              disabled={saveLoadDisabled}
              style={actionButtonStyle}
              title={`Save scene${saveLoadHint}`}
            >
              <Icon name="save" size={14} />
              Save
            </button>
          )}
          {onLoad != null && (
            <button
              type="button"
              className="xa-btn"
              onClick={(event) => {
                if (event.nativeEvent.isTrusted) onLoad();
              }}
              disabled={saveLoadDisabled}
              style={actionButtonStyle}
              title={`Load saved scene, replacing the canvas${saveLoadHint}`}
            >
              <Icon name="load" size={14} />
              Load
            </button>
          )}
        </div>
      )}

      <div style={settingsStyle}>
        <div style={settingRowStyle}>
          <span id="xa-sync-label">Sync scroll</span>
          <button
            type="button"
            role="switch"
            className="xa-switch"
            aria-checked={syncScrollEnabled}
            aria-labelledby="xa-sync-label"
            onClick={() => setSyncScrollEnabled((prev) => !prev)}
            style={getSwitchStyle(syncScrollEnabled)}
          >
            <span style={getSwitchThumbStyle(syncScrollEnabled)} />
          </button>
        </div>
        <label style={{ ...settingRowStyle, opacity: syncScrollEnabled ? 1 : 0.5 }}>
          Scroll target
          <select
            className="xa-select"
            value={syncScrollTargetMode}
            disabled={!syncScrollEnabled}
            onChange={(event) =>
              setSyncScrollTargetMode(
                event.target.value as SyncScrollTargetMode,
              )
            }
            style={selectStyle}
          >
            <option value="auto">Auto</option>
            <option value="window">Window</option>
            {scrollableTargetOptions.map((option) => (
              <option key={option.id} value={`element:${option.id}`}>
                {option.label}
              </option>
            ))}
            {hasSelectedElementMode &&
              !hasSelectedElement &&
              selectedElementId && (
                <option value={syncScrollTargetMode}>
                  Unavailable target ({selectedElementId})
                </option>
              )}
          </select>
        </label>
      </div>
    </>
  );
}
