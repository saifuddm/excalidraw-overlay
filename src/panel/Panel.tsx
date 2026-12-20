import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { toolbarCss } from "../content/components/modeToggleStyles";
import { cleanName, NAME_LENGTH } from "../shared/profile";
import {
  PANEL_CONNECT_MESSAGE,
  type FromPanel,
  type PanelKey,
  type PanelPlace,
  type PanelSize,
  type PanelState,
  type RoomStatus,
  type ToPanel,
} from "../shared/protocol";

// The toolbar's people and Share button, with the share popover and room
// notices. It runs in the toolbar as an extension page, so the page it sits
// on can't read the link or the names. The editor owns the room; this only
// shows it and asks the editor to share or leave.

interface Ports {
  // To the content script, which sizes and places this frame.
  page: MessagePort;
  editor: MessagePort;
}

// Why sharing stopped, in every mode: the content script opens the toolbar
// to show these.
const STOPPED: Partial<Record<RoomStatus, string>> = {
  gone: "This page's shared room is gone, so the page isn't shared anymore. Your drawings stay on this computer.",
  tooBig: "This page's drawings are too big to share (over 4 MB). Changes here stay on this computer.",
  outdated: "This room needs a newer Doodlepin. Update the extension to keep sharing this page.",
  broken: "Doodlepin stopped sharing this page after an error. Reload the page to try again.",
  imageNotShared: "An image here couldn't be shared, so Doodlepin stopped sharing this page. Changes here stay on this computer.",
  imageMissing: "A shared image is missing or unreadable, so Doodlepin stopped syncing this page. Changes here stay on this computer.",
};

const PROGRESS: Partial<Record<RoomStatus, string>> = {
  connecting: "Connecting…",
  full: "This room is full right now. Doodlepin keeps trying to join.",
};

const MAX_AVATARS = 4;

const initial = (name: string) => [...name][0]?.toUpperCase() ?? "?";

export default function Panel({ ports }: { ports: Ports }) {
  const [state, setState] = useState<PanelState>({
    ready: false,
    name: null,
    link: null,
    status: null,
    notice: false,
    people: [],
  });
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<PanelPlace>({ side: "right", up: false, maxHeight: 600 });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [joined, setJoined] = useState<{ name: string; color: string } | null>(null);
  // Copy the link once the editor sends it: the user just asked to share.
  const copyNext = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const joinedTimer = useRef(0);

  const send = (message: FromPanel) => ports.editor.postMessage(message);

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // Without focus the browser refuses; the button still works.
      setCopied(false);
    }
  }

  useEffect(() => {
    const fromEditor = ({ data }: MessageEvent<ToPanel>) => {
      switch (data.type) {
        case "state":
          setState(data.state);
          // Sharing stopped: say why.
          if (data.state.notice) {
            setOpen(true);
            ports.editor.postMessage({ type: "seen" } satisfies FromPanel);
          }
          if (data.state.link) setCreating(false);
          if (data.state.link && copyNext.current) {
            copyNext.current = false;
            void copy(data.state.link);
          }
          return;
        case "joined":
          setJoined({ name: data.name, color: data.color });
          window.clearTimeout(joinedTimer.current);
          joinedTimer.current = window.setTimeout(() => setJoined(null), 4000);
          return;
        case "failed":
          copyNext.current = false;
          setCreating(false);
          setFailure(data.message);
          return;
      }
    };
    const fromPage = ({ data }: MessageEvent<({ type: "place" } & PanelPlace) | { type: "close" }>) => {
      if (data?.type === "place") setPlace({ side: data.side, up: data.up, maxHeight: data.maxHeight });
      // The user pressed somewhere else.
      if (data?.type === "close") setOpen(false);
    };
    ports.editor.addEventListener("message", fromEditor);
    ports.page.addEventListener("message", fromPage);
    ports.editor.start();
    ports.page.start();
    return () => {
      ports.editor.removeEventListener("message", fromEditor);
      ports.page.removeEventListener("message", fromPage);
    };
  }, [ports]);

  // Escape closes the popover. Other overlay keys, and Escape with the
  // popover closed, go to the page's toolbar, as they do from the editor.
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!event.isTrusted || !(event.altKey || event.key === "Escape")) return;
      if (event.key === "Escape" && open) return setOpen(false);
      const typing = document.activeElement instanceof HTMLInputElement;
      if (event.altKey && /^Key[ABC]$/.test(event.code) && !typing) event.preventDefault();
      const key: PanelKey = {
        type: "key",
        info: { code: event.code, key: event.key, altKey: event.altKey, shiftKey: event.shiftKey, typing },
      };
      ports.page.postMessage(key);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [ports, open]);

  // The content script sizes this frame to fit, and the toolbar's slot to the row.
  useLayoutEffect(() => {
    const root = rootRef.current!;
    const row = rowRef.current!;
    const report = () => {
      const box = root.getBoundingClientRect();
      const size: PanelSize = {
        barWidth: Math.ceil(row.getBoundingClientRect().width),
        width: Math.ceil(box.width),
        height: Math.ceil(box.height),
      };
      ports.page.postMessage(size);
    };
    const observer = new ResizeObserver(report);
    observer.observe(root);
    observer.observe(row);
    report();
    return () => observer.disconnect();
  }, [ports]);

  function share(withName?: string) {
    setFailure(null);
    setCopied(false);
    setCreating(true);
    copyNext.current = true;
    send({ type: "share", name: withName });
  }

  const stopped = state.status ? STOPPED[state.status] : undefined;

  function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setFailure(null);
    setCopied(false);
    // With a name already, Share shares at once and copies the link, unless
    // sharing just stopped: then the popover says why first.
    if (!state.link && state.name && !creating && !stopped) share();
  }

  const progress = state.link && state.status ? PROGRESS[state.status] : undefined;
  const others = state.people.filter((person) => !person.me);
  const shown = state.link ? state.people.slice(0, MAX_AVATARS) : [];
  const clean = cleanName(name);

  return (
    <div ref={rootRef} id="panel" className={`${place.side}${place.up ? " up" : ""}`}>
      <div ref={rowRef} className="row">
        {shown.length > 0 && (
          <div className="avatars" aria-label="People here">
            {shown.map((person) => (
              <span
                key={person.id}
                className="avatar"
                style={{ background: person.color }}
                title={person.me ? `${person.name} (you)` : person.name}
              >
                {initial(person.name)}
              </span>
            ))}
            {state.people.length > MAX_AVATARS && (
              <span className="avatar more">+{state.people.length - MAX_AVATARS}</span>
            )}
          </div>
        )}
        <button
          type="button"
          className={`xa-btn share${stopped ? " stopped" : ""}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          disabled={!state.ready}
          title={state.link ? "Sharing this page" : "Share this page"}
          onClick={(event) => event.nativeEvent.isTrusted && toggle()}
        >
          {stopped ? "Sharing stopped" : "Share"}
        </button>
      </div>
      {joined && !open && (
        <div className="bubble" role="status">
          <span className="avatar" style={{ background: joined.color }}>{initial(joined.name)}</span>
          {joined.name} joined
        </div>
      )}
      {open && (
        <div
          className="popover"
          role="dialog"
          aria-label="Share this page"
          // The row, the gap and the margin take the rest.
          style={{ maxHeight: Math.max(120, place.maxHeight - 50) }}
        >
          <h2>Share this page</h2>
          {stopped && <p className="alert">{stopped}</p>}
          {state.link ? (
            <>
              <div className="link" title={state.link}>{state.link}</div>
              <div className="buttons">
                <button type="button" className="primary" onClick={() => void copy(state.link!)}>
                  {copied ? "Copied" : "Copy link"}
                </button>
              </div>
              {progress && <p className="note">{progress}</p>}
              {others.length > 0 && (
                <p className="note">With {others.map((person) => person.name).join(", ")}</p>
              )}
              <p className="note">
                Anyone with the link can see the drawings on this page and add their own, live. While you
                annotate, they also see where you point, including the text there. Nothing is encrypted yet.
              </p>
              <div className="buttons">
                <button type="button" className="danger" onClick={() => send({ type: "leave" })}>
                  Stop sharing
                </button>
              </div>
              <p className="note">Stops syncing this page on this browser. Your drawings stay here.</p>
            </>
          ) : creating ? (
            <p className="note">Creating a link…</p>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (state.name || clean) share(state.name ? undefined : clean);
              }}
            >
              <p className="note">
                Anyone you give the link to can see the drawings on this page and add their own, live. While
                you annotate, they also see where you point, including the text there.
              </p>
              {!state.name && (
                <label>
                  Your name
                  <input
                    value={name}
                    maxLength={NAME_LENGTH}
                    autoFocus
                    placeholder="Shown next to your cursor"
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
              )}
              <div className="buttons">
                <button type="submit" className="primary" disabled={!state.name && !clean}>
                  Create link
                </button>
              </div>
            </form>
          )}
          {failure && <p className="alert">{failure}</p>}
        </div>
      )}
    </div>
  );
}

const css = `
  ${toolbarCss}
  html, body { margin: 0; background: transparent; overflow: hidden; }
  body {
    color: #f8fafc;
    font: 12px/1.4 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    user-select: none;
  }
  #panel { position: absolute; top: 0; width: max-content; display: flex; flex-direction: column; gap: 8px; }
  #panel.up { top: auto; bottom: 0; flex-direction: column-reverse; }
  #panel.right { right: 0; align-items: flex-end; }
  #panel.left { left: 0; align-items: flex-start; }
  .row { display: flex; align-items: center; gap: 6px; height: 30px; }
  .avatars { display: flex; padding-left: 4px; }
  .avatar {
    width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; flex: none;
    font-size: 11px; font-weight: 600; color: #0f1115; margin-left: -6px; box-shadow: 0 0 0 2px rgb(15 17 21);
  }
  .avatars .avatar:first-child { margin-left: 0; }
  .avatar.more { background: #334155; color: #f8fafc; font-size: 10px; }
  button { font: inherit; cursor: pointer; border-radius: 7px; }
  .share {
    height: 26px; padding: 0 10px; border: 1px solid rgba(56, 189, 248, 0.35);
    background: rgba(56, 189, 248, 0.16); color: #38bdf8; font-weight: 500; white-space: nowrap;
  }
  .share.stopped { border-color: rgba(248, 113, 113, 0.4); background: rgba(248, 113, 113, 0.16); color: #f87171; }
  .bubble, .popover {
    box-sizing: border-box; background: rgba(15, 17, 21, 0.96); border: 1px solid rgba(148, 163, 184, 0.18);
    margin-bottom: 12px;
  }
  .up .bubble, .up .popover { margin: 12px 0 0; }
  .bubble { display: flex; align-items: center; gap: 6px; padding: 4px 10px 4px 4px; border-radius: 999px; }
  .bubble .avatar { margin: 0; box-shadow: none; }
  .popover {
    width: 280px; padding: 12px; border-radius: 12px; display: grid; gap: 10px; user-select: text;
    overflow-y: auto; overscroll-behavior: contain;
  }
  .popover h2 { margin: 0; font-size: 13px; font-weight: 600; }
  .popover p { margin: 0; }
  .popover form, .popover label { display: grid; gap: 8px; }
  .note { color: #94a3b8; font-size: 11px; line-height: 1.45; }
  .alert { color: #fecaca; background: rgba(248, 113, 113, 0.12); border-radius: 8px; padding: 8px 10px; line-height: 1.45; }
  .link {
    font: 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: #94a3b8; background: rgba(255, 255, 255, 0.06);
    border-radius: 7px; padding: 6px 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .buttons { display: flex; gap: 8px; }
  .primary, .danger { padding: 6px 12px; font-weight: 500; border: 1px solid transparent; }
  .primary { background: #38bdf8; color: #0f1115; }
  .primary:disabled { opacity: 0.5; cursor: not-allowed; }
  .danger { background: transparent; color: #f87171; border-color: rgba(248, 113, 113, 0.35); }
  .danger:hover { background: rgba(248, 113, 113, 0.16); }
  input {
    font: inherit; padding: 6px 8px; border-radius: 7px; color: #f8fafc; background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(148, 163, 184, 0.3);
  }
  input:focus, button:focus-visible { outline: 2px solid #38bdf8; outline-offset: 1px; }
`;

const style = document.createElement("style");
style.textContent = css;
document.head.appendChild(style);

// Only the content script that loaded this frame holds the token, which it
// registered with the service worker; a page that frames the panel itself
// gets nothing.
const token = chrome.runtime
  .sendMessage({ type: "PANEL_HELLO" })
  .then((reply: { token?: string } | undefined) => reply?.token);
let connected = false;
window.addEventListener("message", async (event) => {
  if (connected || event.data?.type !== PANEL_CONNECT_MESSAGE || event.ports.length !== 2) return;
  const expected = await token;
  if (!expected || event.data.token !== expected || connected) return;
  connected = true;
  const [page, editor] = event.ports;
  createRoot(document.getElementById("root")!).render(<Panel ports={{ page, editor }} />);
});
