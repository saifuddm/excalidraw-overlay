import type { CSSProperties } from "react";

// Dark glass palette that matches the cyan extension icon and the guide page.
const surface = "rgba(15, 17, 21, 0.92)";
const foreground = "#f8fafc";
const muted = "#94a3b8";
const border = "rgba(148, 163, 184, 0.18)";
const accent = "#38bdf8";
const accentSoft = "rgba(56, 189, 248, 0.16)";
const danger = "#f87171";
const font =
  'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

// Inline styles can't express hover or focus, so these rules add them.
// The prefix keeps them from touching the host page.
export const toolbarCss = `
  .xa-btn { transition: background 120ms ease, color 120ms ease, border-color 120ms ease; }
  .xa-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.1) !important; color: ${foreground} !important; }
  .xa-btn[aria-pressed="true"]:hover { background: ${accentSoft} !important; color: ${accent} !important; }
  .xa-btn--danger:hover { background: rgba(248, 113, 113, 0.16) !important; color: ${danger} !important; }
  .xa-btn:focus-visible, .xa-swatch:focus-visible {
    outline: 2px solid ${accent} !important; outline-offset: 1px;
  }
  .xa-btn:disabled { opacity: 0.4; cursor: not-allowed !important; }
  .xa-swatch:hover { transform: scale(1.15); }
`;

const glass: CSSProperties = {
  boxSizing: "border-box",
  background: surface,
  backdropFilter: "blur(12px)",
  border: `1px solid ${border}`,
  boxShadow: "0 10px 30px -8px rgb(0 0 0 / 0.5), 0 2px 6px rgb(0 0 0 / 0.25)",
  pointerEvents: "auto",
  userSelect: "none",
};

export const barStyle: CSSProperties = {
  ...glass,
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "2px",
  // Wraps rather than running off a narrow window.
  maxWidth: "calc(100vw - 16px)",
  padding: "4px",
  borderRadius: "12px",
  color: foreground,
  fontFamily: font,
  fontSize: "12px",
  lineHeight: 1.3,
};

export const groupStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "2px",
};

export const separatorStyle: CSSProperties = {
  width: "1px",
  height: "20px",
  margin: "0 4px",
  background: border,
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

export function getToolButtonStyle(isActive: boolean): CSSProperties {
  return {
    ...buttonReset,
    width: "30px",
    height: "30px",
    padding: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "8px",
    background: isActive ? accentSoft : "transparent",
    borderColor: isActive ? "rgba(56, 189, 248, 0.35)" : "transparent",
    color: isActive ? accent : muted,
  };
}

export const iconButtonStyle: CSSProperties = {
  ...getToolButtonStyle(false),
  width: "26px",
  height: "26px",
  borderRadius: "7px",
};

export function getSwatchStyle(color: string, isActive: boolean): CSSProperties {
  return {
    boxSizing: "border-box",
    width: "18px",
    height: "18px",
    margin: "0 3px",
    padding: 0,
    border: 0,
    borderRadius: "999px",
    background: color,
    cursor: "pointer",
    transition: "transform 120ms ease",
    boxShadow: isActive
      ? `0 0 0 2px rgb(15 17 21), 0 0 0 4px ${accent}`
      : "inset 0 0 0 1px rgb(255 255 255 / 0.2)",
  };
}

export const minimizedStyle: CSSProperties = {
  ...glass,
  display: "flex",
  alignItems: "center",
  gap: "2px",
  padding: "4px",
  borderRadius: "999px",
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
