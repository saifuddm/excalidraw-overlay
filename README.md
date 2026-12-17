# Excalidraw Annotate (Chrome Extension)

Draw and annotate directly on top of any webpage using an Excalidraw-powered overlay.

![Excalidraw Annotate icon](icons/icon128.png)

## Demo

A short screen recording shows the overlay, mode toggles, and save/load flow:

![Excalidraw Overlay demo](documents/Excalidraw-Overlay.gif)
**[Video Link](documents/Excalidraw-Overlay.mp4)**


## What This Project Does

This extension injects a full-page Excalidraw canvas into the active tab so you can:

- sketch over websites in place
- keep using the page with your drawings still visible on top of it
- capture a selected on-screen region and insert it into the canvas
- have drawings stay attached to the content you drew them over as the page scrolls or changes
- come back to a page and find its drawings saved

## High-Level Features

- **In-page Excalidraw overlay**: launches on top of any URL and supports normal Excalidraw drawing/editing actions.
- **Mode-based workflow**: switch between browsing, annotating, and capture flow using quick toggles.
- **Region capture to canvas**: drag-select a rectangular area of the visible tab and insert it as an image element with a border.
- **Drawings attach to page content**: each drawing is anchored to the element under it and follows it through scrolling, reflow and nested scroll panes.
- **Autosave per page**: each page address has its own drawings, saved after every edit and shown again when you return.
- **Keyboard accessibility**: includes quick toggle shortcut and escape handling for fast transitions.

## Toggle Buttons Explained

The floating toolbar appears at the top-right when the extension is active.

- **Browse**: the page works normally, with your drawings shown on top of it.
- **Annotate**: enables full interaction with Excalidraw (draw, move, edit, select).
- **Capture**: starts region-selection mode; after you drag to select an area, the screenshot is inserted into the Excalidraw scene and mode returns to Annotate.
- **× (close)**: turns the overlay off completely. The **−** button next to it collapses the toolbar into a small draggable icon.

## Keyboard Shortcuts

- `Alt + Shift + A`: toggle extension on/off (from any page).
- `Alt + B`: switch to Browse mode (when extension is on).
- `Alt + A`: switch to Annotate mode (when extension is on).
- `Alt + C`: switch to Capture mode (when extension is on).
- `Esc` in Annotate mode: switch to Browse mode.
- `Esc` in Capture mode: cancel capture and return to Annotate mode.

## Tech Stack

- React + TypeScript
- Vite
- CRXJS (`@crxjs/vite-plugin`) for Chrome extension build/integration
- Excalidraw (`@excalidraw/excalidraw`)
- Manifest V3 service worker + content script architecture

## Project Structure (Key Parts)

- `src/content/`: the content script: toolbar, mode logic, capture selection, anchoring (`anchors.ts`), the Browse layer (`browseLayer.ts`), and the bridge to the editor iframe (`editorBridge.ts`). It doesn't load Excalidraw.
- `src/editor/`: the editor page, a transparent extension iframe that hosts Excalidraw, keeps its canvas pinned to page scroll, autosaves, and renders drawings for Browse
- `src/shared/`: the message protocol between the content script and editor, and per-page storage (IndexedDB on the extension origin)
- `src/background/service-worker.ts`: tab capture, the editor's connection token, and whether a page has drawings
- `src/popup/`: popup with a button to toggle the overlay on the current tab, a shortcut list, and a link to the guide
- `src/manifest.json`: extension permissions, icons, and entry points

## Getting Started

### 1) Install dependencies

```bash
npm install
```

### 2) Build extension

```bash
npm run build
```

### 3) Load in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select this project's build output directory (typically `dist/`)

## Development Commands

- `npm run dev` - Vite development mode
- `npm run build` - type-check and production build
- `npm run lint` - ESLint checks
- `npm run preview` - preview production build

## Permissions (Why They Exist)

- `activeTab`: interact with the current tab when the user activates the extension.
- `storage`: persist toolbar position and minimized state, and hold the editor's connection token in session storage. Drawings live in the extension's IndexedDB.
- `<all_urls>` host permission: allow content script injection across webpages.
