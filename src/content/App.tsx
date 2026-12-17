import { useEffect, useRef, useState } from "react";
import CaptureSelection from "./components/CaptureSelection";
import FloatingToolbar, { type ToolbarPosition } from "./components/FloatingToolbar";
import ModeToggle from "./components/ModeToggle";
import { TOOLBAR_WIDTH } from "./components/modeToggleStyles";
import { createEditorBridge } from "./editorBridge";
import { useMode } from "./hooks/useMode";
// Small enough for Vite to inline as a data URL, so the page needs no access
// to extension resources for it.
import extensionIconUrl from "../../icons/icon48.png";

const STORAGE_KEY_POSITION = "excalidraw-annotate-toolbar-position";
const STORAGE_KEY_MINIMIZED = "excalidraw-annotate-toolbar-minimized";

function getDefaultPosition(): ToolbarPosition {
  return {
    x: Math.max(0, window.innerWidth - TOOLBAR_WIDTH - 16),
    y: 16,
  };
}

interface AppProps {
  shadowRoot: ShadowRoot;
  host: Element;
}

export default function App({ shadowRoot, host }: AppProps) {
  const { mode, setMode, handleKey } = useMode();
  const [toolbarPosition, setToolbarPosition] = useState<ToolbarPosition>(getDefaultPosition);
  const [toolbarMinimized, setToolbarMinimized] = useState(false);
  const bridgeRef = useRef<ReturnType<typeof createEditorBridge> | null>(null);

  useEffect(() => {
    chrome.storage.local.get([STORAGE_KEY_POSITION, STORAGE_KEY_MINIMIZED], (result) => {
      const pos = result[STORAGE_KEY_POSITION] as ToolbarPosition | undefined;
      if (typeof pos?.x === "number" && typeof pos?.y === "number") setToolbarPosition(pos);
      if (result[STORAGE_KEY_MINIMIZED] != null)
        setToolbarMinimized(Boolean(result[STORAGE_KEY_MINIMIZED]));
    });
    // Pages with saved annotations show them on arrival.
    void chrome.runtime
      .sendMessage({ type: "PAGE_HAS_ANNOTATIONS" })
      .then((has: boolean) => {
        if (has) setMode((prev) => (prev === "off" ? "browse" : prev));
      });
  }, [setMode]);

  useEffect(() => {
    chrome.storage.local.set({ [STORAGE_KEY_POSITION]: toolbarPosition });
  }, [toolbarPosition]);

  useEffect(() => {
    chrome.storage.local.set({ [STORAGE_KEY_MINIMIZED]: toolbarMinimized });
  }, [toolbarMinimized]);

  useEffect(() => {
    const listener: Parameters<typeof chrome.runtime.onMessage.addListener>[0] = (message) => {
      if (message?.type !== "TOGGLE_EXTENSION") return;
      setMode((prev) => (prev === "off" ? "annotate" : "off"));
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [setMode]);

  // The editor loads on first use and then stays, keeping its undo history.
  useEffect(() => {
    if (mode !== "off" && !bridgeRef.current) {
      bridgeRef.current = createEditorBridge(shadowRoot, host, handleKey);
    }
    bridgeRef.current?.setMode(mode);
  }, [mode, shadowRoot, host, handleKey]);

  if (mode === "off") return null;

  return (
    <>
      <FloatingToolbar
        position={toolbarPosition}
        onPositionChange={setToolbarPosition}
        isMinimized={toolbarMinimized}
        onMinimizedChange={setToolbarMinimized}
        onClose={() => setMode("off")}
        extensionIconUrl={extensionIconUrl}
      >
        <ModeToggle mode={mode} setMode={setMode} />
      </FloatingToolbar>
      {mode === "capture" && (
        <CaptureSelection
          onDone={(result) => {
            if (result) bridgeRef.current?.capture(result.dataUrl, result.rect);
            setMode("annotate");
          }}
        />
      )}
    </>
  );
}
