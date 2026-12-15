import type { CSSProperties } from "react";

// Dark glass palette that matches the cyan extension icon and the guide page.
const surface = "rgba(15, 17, 21, 0.92)";
const surfaceRaised = "rgba(255, 255, 255, 0.06)";
const foreground = "#f8fafc";
const muted = "#94a3b8";
const border = "rgba(148, 163, 184, 0.18)";
const accent = "#38bdf8";
const accentSoft = "rgba(56, 189, 248, 0.16)";
const danger = "#f87171";
const radius = "12px";
const font =
  'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

export const TOOLBAR_WIDTH = 288;

// Inline styles can't express hover or focus, so these rules add them.
// The prefix keeps them from touching the host page.
export const toolbarCss = `
  .xa-btn { transition: background 120ms ease, color 120ms ease, border-color 120ms ease; }
  .xa-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.1) !important; color: ${foreground} !important; }
  .xa-btn[aria-pressed="true"]:hover { background: ${accentSoft} !important; color: ${accent} !important; }
  .xa-btn--danger:hover { background: rgba(248, 113, 113, 0.16) !important; color: ${danger} !important; }
  .xa-btn:focus-visible, .xa-select:focus-visible, .xa-switch:focus-visible {
    outline: 2px solid ${accent} !important; outline-offset: 1px;
  }
  .xa-btn:disabled { opacity: 0.4; cursor: not-allowed !important; }
  .xa-select:hover { border-color: rgba(148, 163, 184, 0.4) !important; }
  .xa-select option { background: #0f1115; color: ${foreground}; }
`;

export const panelStyle: CSSProperties = {
  boxSizing: "border-box",
  width: `${TOOLBAR_WIDTH}px`,
  display: "flex",
  flexDirection: "column",
  gap: "10px",
  padding: "8px 10px 10px",
  background: surface,
  backdropFilter: "blur(12px)",
  border: `1px solid ${border}`,
  borderRadius: radius,
  boxShadow: "0 10px 30px -8px rgb(0 0 0 / 0.5), 0 2px 6px rgb(0 0 0 / 0.25)",
  color: foreground,
  fontFamily: font,
  fontSize: "12px",
  lineHeight: 1.3,
  userSelect: "none",
  pointerEvents: "auto",
};

export const headerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
};

export const titleStyle: CSSProperties = {
  flex: 1,
  display: "flex",
  alignItems: "center",
  gap: "6px",
  fontSize: "12px",
  fontWeight: 600,
  letterSpacing: "0.01em",
  color: foreground,
};

export const dragHandleStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "2px",
  color: muted,
  borderRadius: "6px",
  cursor: "grab",
  touchAction: "none",
};

const buttonReset: CSSProperties = {
  boxSizing: "border-box",
  margin: 0,
  border: "1px solid transparent",
  background: "transparent",
  color: muted,
  font: "inherit",
  cursor: "pointer",
};

export const iconButtonStyle: CSSProperties = {
  ...buttonReset,
  width: "26px",
  height: "26px",
  padding: 0,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: "7px",
};

export const segmentedStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(3, 1fr)",
  gap: "2px",
  padding: "3px",
  background: surfaceRaised,
  border: `1px solid ${border}`,
  borderRadius: "10px",
};

export function getModeButtonStyle(isActive: boolean): CSSProperties {
  return {
    ...buttonReset,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "3px",
    padding: "7px 4px 6px",
    borderRadius: "7px",
    background: isActive ? accentSoft : "transparent",
    borderColor: isActive ? "rgba(56, 189, 248, 0.35)" : "transparent",
    color: isActive ? accent : muted,
    fontWeight: isActive ? 600 : 500,
  };
}

export const shortcutStyle: CSSProperties = {
  fontSize: "10px",
  fontWeight: 500,
  opacity: 0.7,
  fontFamily:
    'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
};

export const actionRowStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "1fr 1fr",
  gap: "6px",
};

export const actionButtonStyle: CSSProperties = {
  ...buttonReset,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "6px",
  padding: "7px 8px",
  borderRadius: "8px",
  background: surfaceRaised,
  borderColor: border,
  color: foreground,
  fontWeight: 500,
};

export const settingsStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  paddingTop: "10px",
  borderTop: `1px solid ${border}`,
};

export const settingRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "8px",
  color: muted,
};

export function getSwitchStyle(isOn: boolean): CSSProperties {
  return {
    ...buttonReset,
    position: "relative",
    width: "30px",
    height: "18px",
    padding: 0,
    flexShrink: 0,
    borderRadius: "999px",
    background: isOn ? accent : "rgba(148, 163, 184, 0.3)",
    transition: "background 150ms ease",
  };
}

export function getSwitchThumbStyle(isOn: boolean): CSSProperties {
  return {
    position: "absolute",
    top: "2px",
    left: isOn ? "14px" : "2px",
    width: "12px",
    height: "12px",
    borderRadius: "999px",
    background: isOn ? "#0f1115" : foreground,
    transition: "left 150ms ease",
  };
}

export const selectStyle: CSSProperties = {
  boxSizing: "border-box",
  minWidth: 0,
  maxWidth: "170px",
  margin: 0,
  padding: "4px 8px",
  font: "inherit",
  fontSize: "12px",
  color: foreground,
  background: surfaceRaised,
  border: `1px solid ${border}`,
  borderRadius: "7px",
  outline: "none",
  cursor: "pointer",
};

export const minimizedStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "2px",
  padding: "4px",
  background: surface,
  backdropFilter: "blur(12px)",
  border: `1px solid ${border}`,
  borderRadius: "999px",
  boxShadow: "0 6px 20px -6px rgb(0 0 0 / 0.5)",
  pointerEvents: "auto",
  userSelect: "none",
};

export const minimizedIconButtonStyle: CSSProperties = {
  ...buttonReset,
  width: "32px",
  height: "32px",
  padding: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: "999px",
};
