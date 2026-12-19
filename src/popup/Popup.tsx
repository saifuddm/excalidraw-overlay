import { useState } from "react";
import { createRoot } from "react-dom/client";

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: ["Alt", "Shift", "A"], label: "Toggle overlay" },
  { keys: ["Alt", "B"], label: "Browse" },
  { keys: ["Alt", "A"], label: "Annotate" },
  { keys: ["Alt", "C"], label: "Capture" },
  { keys: ["Esc"], label: "Back one mode" },
];

const css = `
  :root { color-scheme: dark; }
  body {
    margin: 0;
    width: 280px;
    background: #0f1115;
    color: #f8fafc;
    font: 13px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  }
  main { padding: 14px; display: flex; flex-direction: column; gap: 14px; }
  header { display: flex; align-items: center; gap: 10px; }
  header img { width: 32px; height: 32px; border-radius: 8px; background: rgba(56,189,248,0.1); padding: 4px; box-sizing: border-box; }
  h1 { margin: 0; font-size: 14px; font-weight: 600; }
  header p { margin: 0; font-size: 12px; color: #94a3b8; }
  button {
    font: inherit; cursor: pointer; border-radius: 8px; padding: 8px 10px;
    transition: background 120ms ease, border-color 120ms ease;
  }
  button:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
  .primary { border: 1px solid transparent; background: #38bdf8; color: #0f1115; font-weight: 600; }
  .primary:hover { background: #7dd3fc; }
  .secondary { border: 1px solid rgba(148,163,184,0.18); background: rgba(255,255,255,0.06); color: #f8fafc; }
  .secondary:hover { background: rgba(255,255,255,0.1); }
  .error { margin: -6px 0 0; font-size: 12px; color: #f87171; }
  .note { margin: -6px 0 0; font-size: 12px; color: #4ade80; }
  ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  li { display: flex; align-items: center; justify-content: space-between; color: #94a3b8; font-size: 12px; }
  kbd {
    display: inline-block; min-width: 14px; text-align: center; margin-left: 3px;
    padding: 1px 5px; border-radius: 4px; border: 1px solid rgba(148,163,184,0.3);
    border-bottom-width: 2px; color: #f8fafc;
    font: 11px ui-monospace, Menlo, Consolas, monospace;
  }
  h2 { margin: 0 0 8px; font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: #64748b; }
`;

// Firefox lets users turn off site access, and doesn't grant it to add-ons
// loaded for testing. Without it the overlay's script runs on no page.
const ALL_SITES = { origins: ["<all_urls>"] };

export default function Popup() {
  const [error, setError] = useState<string | null>(null);
  const [needsAccess, setNeedsAccess] = useState(false);
  const [allowed, setAllowed] = useState(false);

  const handleToggle = async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error("No active tab");
      await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_EXTENSION" });
      window.close();
    } catch {
      if (!(await chrome.permissions.contains(ALL_SITES))) {
        setNeedsAccess(true);
        setError("Excalidraw Annotate isn't allowed on websites yet.");
        return;
      }
      setError("Can't draw on this page. Try reloading it, or open a regular website.");
    }
  };

  const handleAllow = async () => {
    // Must run straight from the click, before any other await.
    if (await chrome.permissions.request(ALL_SITES)) {
      setNeedsAccess(false);
      setError(null);
      setAllowed(true);
    }
  };

  return (
    <main>
      <style>{css}</style>
      <header>
        <img src={chrome.runtime.getURL("icons/icon48.png")} alt="" />
        <div>
          <h1>Excalidraw Annotate</h1>
          <p>Sketch on top of any webpage</p>
        </div>
      </header>

      <button type="button" className="primary" onClick={handleToggle}>
        Toggle overlay on this page
      </button>
      {error && <p className="error">{error}</p>}
      {allowed && <p className="note">Allowed. Reload the page, then toggle the overlay.</p>}
      {needsAccess && (
        <button type="button" className="secondary" onClick={handleAllow}>
          Allow on all websites
        </button>
      )}

      <section>
        <h2>Shortcuts</h2>
        <ul>
          {SHORTCUTS.map(({ keys, label }) => (
            <li key={label}>
              {label}
              <span>
                {keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <button
        type="button"
        className="secondary"
        onClick={() => chrome.runtime.openOptionsPage()}
      >
        Open usage guide
      </button>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Popup />);
