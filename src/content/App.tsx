import { useEffect, useRef, useState } from "react";
import { STROKE_COLORS, type Tool } from "../shared/protocol";
import CaptureSelection from "./components/CaptureSelection";
import DrawingTools from "./components/DrawingTools";
import FloatingToolbar, { type ToolbarPosition } from "./components/FloatingToolbar";
import ModeToggle from "./components/ModeToggle";
import RoomPanel from "./components/RoomPanel";
import { separatorStyle } from "./components/modeToggleStyles";
import { createEditorBridge } from "./editorBridge";
import { useMode } from "./hooks/useMode";
// Small enough for Vite to inline as a data URL, so the page needs no access
// to extension resources for it.
import extensionIconUrl from "../../icons/icon48.png";

// A new key, so the old top-right panel's place doesn't carry over to the bar.
const STORAGE_KEY_POSITION = "doodlepin-bar-position";
const STORAGE_KEY_MINIMIZED = "doodlepin-toolbar-minimized";
const STORAGE_KEY_COLOR = "doodlepin-stroke-color";

interface AppProps {
  shadowRoot: ShadowRoot;
  host: Element;
}

export default function App({ shadowRoot, host }: AppProps) {
  const { mode, setMode, handleKey } = useMode();
  const [toolbarPosition, setToolbarPosition] = useState<ToolbarPosition | null>(null);
  const [toolbarMinimized, setToolbarMinimized] = useState(false);
  const [tool, setTool] = useState<Tool | null>("selection");
  const [color, setColor] = useState(STROKE_COLORS[0].value);
  const [shared, setShared] = useState(false);
  const colorRef = useRef(color);
  const bridgeRef = useRef<ReturnType<typeof createEditorBridge> | null>(null);

  useEffect(() => {
    const keys = [STORAGE_KEY_POSITION, STORAGE_KEY_MINIMIZED, STORAGE_KEY_COLOR];
    chrome.storage.local.get(keys, (result) => {
      const pos = result[STORAGE_KEY_POSITION] as ToolbarPosition | undefined;
      if (typeof pos?.x === "number" && typeof pos?.y === "number") setToolbarPosition(pos);
      if (result[STORAGE_KEY_MINIMIZED] != null)
        setToolbarMinimized(Boolean(result[STORAGE_KEY_MINIMIZED]));
      const saved = result[STORAGE_KEY_COLOR];
      if (typeof saved === "string") {
        colorRef.current = saved;
        setColor(saved);
        // The editor may have started with the default already.
        bridgeRef.current?.edit({ type: "color", color: saved });
      }
    });
    // Pages with saved annotations show them on arrival. A shared page runs
    // its editor even with the overlay off, to hear of drawings that arrive.
    void chrome.runtime
      .sendMessage({ type: "PAGE_HAS_ANNOTATIONS" })
      .then((page: { annotations: boolean; shared: boolean } | undefined) => {
        if (page?.annotations) setMode((prev) => (prev === "off" ? "browse" : prev));
        if (page?.shared) setShared(true);
      });
  }, [setMode]);

  useEffect(() => {
    if (toolbarPosition) chrome.storage.local.set({ [STORAGE_KEY_POSITION]: toolbarPosition });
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

  // The editor loads on first use, or at once on a shared page, and then
  // stays, keeping its undo history.
  useEffect(() => {
    if ((mode !== "off" || shared) && !bridgeRef.current) {
      bridgeRef.current = createEditorBridge(
        shadowRoot,
        host,
        handleKey,
        (nextTool, nextColor) => {
          setTool(nextTool);
          setColor(nextColor);
          // Picked here or in Excalidraw's style panel; new tabs start with it.
          if (nextColor !== colorRef.current) {
            colorRef.current = nextColor;
            chrome.storage.local.set({ [STORAGE_KEY_COLOR]: nextColor });
          }
        },
        (notice) => {
          setMode((prev) => (prev === "off" ? "browse" : prev));
          // The room panel shows why sharing stopped.
          if (notice) setToolbarMinimized(false);
        },
        setShared,
      );
      bridgeRef.current.edit({ type: "color", color: colorRef.current });
    }
    bridgeRef.current?.setMode(mode);
  }, [mode, shared, shadowRoot, host, handleKey, setMode]);

  if (mode === "off") return null;

  return (
    <>
      {mode === "capture" && (
        <CaptureSelection
          onDone={(result) => {
            if (result) bridgeRef.current?.capture(result.dataUrl, result.rect);
            setMode("annotate");
          }}
        />
      )}
      {/* After the capture layer, so the toolbar stays on top and clickable. */}
      <FloatingToolbar
        position={toolbarPosition}
        onPositionChange={setToolbarPosition}
        isMinimized={toolbarMinimized}
        onMinimizedChange={setToolbarMinimized}
        onClose={() => setMode("off")}
        extensionIconUrl={extensionIconUrl}
      >
        <ModeToggle mode={mode} setMode={setMode} />
        {mode === "annotate" && (
          <DrawingTools tool={tool} color={color} onEdit={(action) => bridgeRef.current?.edit(action)} />
        )}
        <span style={separatorStyle} aria-hidden="true" />
        <RoomPanel connect={(frame, onMessage) => bridgeRef.current?.connectPanel(frame, onMessage)} />
      </FloatingToolbar>
    </>
  );
}
