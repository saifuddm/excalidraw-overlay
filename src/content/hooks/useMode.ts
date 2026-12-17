import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyInfo, Mode } from "../../shared/protocol";

/** The mode an overlay shortcut switches to, or null for any other key. */
function nextMode(mode: Mode, key: KeyInfo): Mode | null {
  if (key.altKey && key.shiftKey && key.code === "KeyA") {
    return mode === "off" ? "annotate" : "off";
  }
  if (mode === "off" || key.typing) return null;
  if (key.altKey && !key.shiftKey) {
    if (key.code === "KeyB") return "browse";
    if (key.code === "KeyA") return "annotate";
    if (key.code === "KeyC" && mode !== "capture") return "capture";
  }
  if (key.key === "Escape" && mode === "annotate") return "browse";
  if (key.key === "Escape" && mode === "capture") return "annotate";
  return null;
}

export function useMode() {
  const [mode, setMode] = useState<Mode>("off");
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  // Also receives keys typed in the editor iframe, which the page never sees.
  const handleKey = useCallback((key: KeyInfo) => {
    const next = nextMode(modeRef.current, key);
    if (next) setMode(next);
    return next !== null;
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Pages can dispatch fake key events; only the user may drive the overlay.
      if (!event.isTrusted) return;
      const target = document.activeElement;
      const typing =
        target instanceof HTMLElement &&
        (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      const handled = handleKey({
        code: event.code,
        key: event.key,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        typing,
      });
      if (handled && event.altKey) event.preventDefault();
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [handleKey]);

  return { mode, setMode, handleKey };
}
