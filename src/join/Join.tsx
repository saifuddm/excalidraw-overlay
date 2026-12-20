import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import { roomExists } from "../editor/room";
import { pageKey, roomOf, setRoomIf, storedUpdates, type RoomRecord } from "../shared/pageStore";
import { cleanName, getProfile, NAME_LENGTH, setName } from "../shared/profile";
import { parseShareLink, type ShareLink } from "../shared/shareLink";

// The service worker opens this page in the share link's tab, with the
// link after the #. Only the extension can open it.

type View =
  | { state: "checking" }
  | { state: "invalid" | "outdated" | "missing" | "unreachable" }
  | { state: "declined" }
  | {
      state: "ask";
      link: ShareLink;
      drawings: number;
      current: RoomRecord | null;
      name: string;
      // What joining shares changed since the person last saw it.
      changed?: boolean;
    };

/** The annotations this browser has stored for a page. */
async function drawingsOn(url: string) {
  const doc = new Y.Doc();
  for (const update of await storedUpdates(url)) Y.applyUpdate(doc, update);
  const elements = doc.getMap<{ annotation: string }>("elements");
  return new Set([...elements.values()].map((element) => element.annotation)).size;
}

/**
 * What joining shares that the person may not expect. A page has one
 * document and one room, so joining sends the room every drawing this
 * browser has on the page, and those from a room it was in before.
 */
function warnings(view: Extract<View, { state: "ask" }>) {
  const notes: string[] = [];
  if (view.current && view.current.room !== view.link.room) {
    notes.push(
      "This page is already shared in another room on this browser. Joining leaves that room, and its drawings, including other people's, are shared with this one too.",
    );
  }
  if (view.drawings > 0) {
    notes.push(
      `You have ${view.drawings === 1 ? "1 drawing" : `${view.drawings} drawings`} on this page. Everyone in the room will see ${view.drawings === 1 ? "it" : "them"}.`,
    );
  }
  return notes;
}

const MESSAGES = {
  invalid: ["This link is incomplete", "Doodlepin couldn't read it. Ask for the link again, and check that you copied all of it."],
  outdated: ["Update Doodlepin to open this link", "It was made by a newer version of Doodlepin. Update the extension, then open the link again."],
  missing: ["This link doesn't lead anywhere", "There are no shared drawings at this address anymore."],
  unreachable: ["Doodlepin couldn't reach its server", "Check your connection, then try again."],
  declined: ["You didn't join", "Nothing was shared. You can close this tab."],
};

async function check(): Promise<View> {
  const parsed = parseShareLink(decodeURIComponent(location.hash.slice(1)));
  if (!parsed) return { state: "invalid" };
  if (!parsed.ok) return { state: parsed.reason };
  const { link } = parsed;
  try {
    if (!(await roomExists(link.room))) return { state: "missing" };
  } catch {
    return { state: "unreachable" };
  }
  const url = pageKey(link.site);
  const [drawings, current, profile] = await Promise.all([drawingsOn(url), roomOf(url), getProfile()]);
  return { state: "ask", link, drawings, current, name: profile.name ?? "" };
}

export default function Join() {
  const [view, setView] = useState<View>({ state: "checking" });
  const [name, setNameInput] = useState("");
  const [busy, setBusy] = useState(false);

  const show = useCallback((next: View) => {
    setView(next);
    if (next.state === "ask") setNameInput(next.name);
  }, []);
  useEffect(() => void check().then(show), [show]);
  const run = () => {
    setView({ state: "checking" });
    void check().then(show);
  };

  if (view.state === "checking") return <main aria-busy="true"><p className="brand">Doodlepin</p></main>;
  if (view.state !== "ask") {
    const [title, body] = MESSAGES[view.state];
    return (
      <main>
        <p className="brand">Doodlepin</p>
        <h1>{title}</h1>
        <p>{body}</p>
        {view.state === "unreachable" && (
          <div className="actions">
            <button type="button" className="primary" onClick={run}>Try again</button>
          </div>
        )}
      </main>
    );
  }

  const asked = view;
  const { link, current } = asked;
  const site = new URL(link.site);
  const already = current?.room === link.room;
  const clean = cleanName(name);

  async function join() {
    if (!clean || busy) return;
    setBusy(true);
    const url = pageKey(link.site);
    // Another tab may have drawn on the page, shared it or joined another
    // room since this prompt opened. Then ask again, with what joining
    // would share now.
    const [drawings, current] = await Promise.all([drawingsOn(url), roomOf(url)]);
    const now = { ...asked, drawings, current, name: clean, changed: true };
    const same = current?.room !== link.room && warnings(now).join() === warnings(asked).join();
    // Joins only if the page is still in the room the prompt named.
    const record = same && (await setRoomIf(url, current?.room ?? null, { room: link.room, key: link.key }));
    if (!record || record.room !== link.room) {
      setBusy(false);
      show(record ? { ...now, current: record } : now);
      return;
    }
    await setName(clean);
    // Open tabs of the page join too.
    const channel = new BroadcastChannel(`doodlepin:${url}`);
    channel.postMessage({ room: true });
    channel.close();
    location.replace(link.site);
  }

  return (
    <main>
      <p className="brand">Doodlepin</p>
      <h1>{already ? "You're already in this room" : "Join shared drawings?"}</h1>
      <p>Someone shared drawings on this page with you:</p>
      <div className="site">
        <strong>{site.host}</strong>
        <span>{link.site}</span>
      </div>
      {already ? (
        <div className="actions">
          <button type="button" className="primary" onClick={() => location.replace(link.site)}>
            Open {site.host}
          </button>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void join();
          }}
        >
          <p>
            Anyone with the link can see the drawings on this page and add their own, live. While you
            annotate, they also see where you point, including the text there. Drawings sync through
            Doodlepin's server, and aren't encrypted yet.
          </p>
          {view.changed && (
            <p className="warning">This page changed on this browser while you were deciding. Check what joining shares now.</p>
          )}
          {warnings(view).map((note) => (
            <p key={note} className="warning">{note}</p>
          ))}
          <label>
            Your name
            <input
              value={name}
              maxLength={NAME_LENGTH}
              autoFocus
              autoComplete="nickname"
              placeholder="Shown next to your cursor"
              onChange={(event) => setNameInput(event.target.value)}
            />
          </label>
          <div className="actions">
            <button type="submit" className="primary" disabled={!clean || busy}>
              Join and open {site.host}
            </button>
            <button type="button" onClick={() => setView({ state: "declined" })}>
              Don't join
            </button>
          </div>
        </form>
      )}
    </main>
  );
}

const css = `
  :root { color-scheme: dark; }
  body {
    margin: 0;
    padding: 15vh 24px 60px;
    display: flex;
    justify-content: center;
    font: 15px/1.7 ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #94a3b8;
    background: #0f1115;
  }
  main { max-width: 520px; width: 100%; }
  .brand { margin: 0 0 32px; font-size: 14px; letter-spacing: 0.08em; text-transform: uppercase; color: #38bdf8; }
  h1 { margin: 0 0 16px; font-size: 28px; font-weight: 500; letter-spacing: -0.025em; color: #f8fafc; }
  p { margin: 0 0 16px; }
  .site { display: grid; gap: 2px; margin: 0 0 20px; padding: 12px 14px; border-radius: 10px;
    background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(148, 163, 184, 0.18); }
  .site strong { font-size: 20px; font-weight: 600; color: #f8fafc; overflow-wrap: anywhere; }
  .site span { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
  .warning { padding: 10px 12px; border-radius: 8px; color: #fde68a; background: rgba(245, 159, 0, 0.1);
    border: 1px solid rgba(245, 159, 0, 0.3); }
  label { display: grid; gap: 6px; margin: 4px 0 20px; color: #f8fafc; font-size: 14px; }
  input { font: inherit; padding: 8px 10px; border-radius: 8px; color: #f8fafc; background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(148, 163, 184, 0.3); }
  input:focus { outline: 2px solid #38bdf8; outline-offset: 1px; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; }
  button { font: inherit; font-size: 14px; font-weight: 500; cursor: pointer; padding: 8px 14px; border-radius: 8px;
    color: #f8fafc; background: transparent; border: 1px solid rgba(148, 163, 184, 0.3); }
  button.primary { color: #0f1115; background: #38bdf8; border-color: #38bdf8; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
`;

const style = document.createElement("style");
style.textContent = css;
document.head.appendChild(style);
createRoot(document.getElementById("root")!).render(<Join />);
