import { useLayoutEffect, useRef, useState } from "react";
import { PANEL_PATH, type PanelAlign, type PanelSize } from "../../shared/protocol";

const MAX_WIDTH = 400;
const MAX_HEIGHT = 600;

interface RoomPanelProps {
  connect: (frame: HTMLIFrameElement, onMessage: (data: unknown) => void) => Promise<MessagePort> | undefined;
}

const isSize = (value: unknown): value is PanelSize => {
  const size = value as PanelSize | null;
  return [size?.barWidth, size?.width, size?.height].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0);
};

/**
 * The toolbar's slot for the room panel, an extension frame that shows the
 * share link and people's names, which this script never sees. The frame
 * fills the slot, and grows past the toolbar while its popover is open.
 */
export default function RoomPanel({ connect }: RoomPanelProps) {
  const [size, setSize] = useState<PanelSize>({ barWidth: 0, width: 0, height: 0 });
  const [align, setAlign] = useState<PanelAlign>("right");
  // Replaces the frame after the page navigates it.
  const [generation, setGeneration] = useState(0);
  const slotRef = useRef<HTMLSpanElement>(null);
  const portRef = useRef<MessagePort | null>(null);
  const loadsRef = useRef(0);

  // The popover opens toward the middle of the window.
  useLayoutEffect(() => {
    const update = () => {
      const slot = slotRef.current?.getBoundingClientRect();
      if (!slot) return;
      const side: PanelAlign = slot.left + slot.width / 2 > document.documentElement.clientWidth / 2 ? "right" : "left";
      setAlign(side);
      portRef.current?.postMessage({ type: "align", side });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  });

  return (
    <span ref={slotRef} style={{ position: "relative", flex: "none", width: size.barWidth, height: 30, margin: "0 2px" }}>
      <iframe
        key={generation}
        title="Sharing"
        src={chrome.runtime.getURL(PANEL_PATH)}
        allow="clipboard-write"
        style={{
          position: "absolute",
          top: 0,
          [align]: 0,
          width: size.width,
          height: size.height,
          border: 0,
          background: "transparent",
          // Must match the panel document's, or Chrome paints the frame opaque.
          colorScheme: "light",
        }}
        onLoad={(event) => {
          const frame = event.currentTarget;
          // The panel never navigates itself, so a second load is the page's doing.
          if (++loadsRef.current > 1) {
            loadsRef.current = 0;
            portRef.current = null;
            setGeneration((value) => value + 1);
            return;
          }
          void connect(frame, (data) => {
            if (isSize(data)) {
              setSize({
                barWidth: Math.min(data.barWidth, MAX_WIDTH),
                width: Math.min(data.width, MAX_WIDTH),
                height: Math.min(data.height, MAX_HEIGHT),
              });
            }
          })?.then((port) => {
            portRef.current = port;
            port.postMessage({ type: "align", side: align });
          });
        }}
      />
    </span>
  );
}
