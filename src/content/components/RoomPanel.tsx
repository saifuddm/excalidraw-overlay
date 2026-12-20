import { useLayoutEffect, useRef, useState } from "react";
import { PANEL_PATH, type PanelPlace, type PanelSize } from "../../shared/protocol";

const MAX_WIDTH = 400;
const MAX_HEIGHT = 600;
// Room kept between the popover and the window's edge.
const EDGE = 8;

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
 * fills the slot, and grows past the toolbar while its popover is open:
 * toward the middle of the window, and up when there's more room above.
 */
export default function RoomPanel({ connect }: RoomPanelProps) {
  const [size, setSize] = useState<PanelSize>({ barWidth: 0, width: 0, height: 0 });
  const [place, setPlace] = useState<PanelPlace>({ side: "right", up: false, maxHeight: MAX_HEIGHT });
  // Replaces the frame after the page navigates it.
  const [generation, setGeneration] = useState(0);
  const slotRef = useRef<HTMLSpanElement>(null);
  const portRef = useRef<MessagePort | null>(null);
  const loadsRef = useRef(0);

  useLayoutEffect(() => {
    const update = () => {
      const slot = slotRef.current?.getBoundingClientRect();
      if (!slot) return;
      const { clientWidth, clientHeight } = document.documentElement;
      const below = clientHeight - slot.top;
      const above = slot.bottom;
      const up = above > below;
      const next: PanelPlace = {
        side: slot.left + slot.width / 2 > clientWidth / 2 ? "right" : "left",
        up,
        // The frame's height is in its own CSS pixels, which a zoomed page enlarges.
        maxHeight: Math.max(0, Math.min(MAX_HEIGHT, ((up ? above : below) - EDGE) / (slotRef.current?.currentCSSZoom || 1))),
      };
      setPlace((last) =>
        last.side === next.side && last.up === next.up && last.maxHeight === next.maxHeight ? last : next,
      );
      portRef.current?.postMessage({ type: "place", ...next });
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
          [place.up ? "bottom" : "top"]: 0,
          [place.side]: 0,
          width: size.width,
          height: Math.min(size.height, place.maxHeight),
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
                height: data.height,
              });
            }
          })?.then((port) => {
            portRef.current = port;
            port.postMessage({ type: "place", ...place });
          });
        }}
      />
    </span>
  );
}
