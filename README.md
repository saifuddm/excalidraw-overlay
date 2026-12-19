# Excalidraw Annotate

[![Latest release](https://img.shields.io/github/v/release/saifuddm/excalidraw-overlay?label=release)](https://github.com/saifuddm/excalidraw-overlay/releases/latest)
[![CI](https://github.com/saifuddm/excalidraw-overlay/actions/workflows/ci.yml/badge.svg)](https://github.com/saifuddm/excalidraw-overlay/actions/workflows/ci.yml)
![Chrome](https://img.shields.io/badge/Chrome-supported-4285F4?logo=googlechrome&logoColor=white)
![Firefox](https://img.shields.io/badge/Firefox-140%2B-FF7139?logo=firefoxbrowser&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

Draw, highlight, and clip screenshots on top of any webpage with an [Excalidraw](https://excalidraw.com) canvas, for Chrome and Firefox.

![Annotating a docs page with Excalidraw Annotate](docs/media/hero.png)

## Install

| Browser | Download | Then |
| --- | --- | --- |
| **Chrome**, Edge, Brave | [excalidraw-annotate-chrome.zip](https://github.com/saifuddm/excalidraw-overlay/releases/latest/download/excalidraw-annotate-chrome.zip) | Load it unpacked (steps below) |
| **Firefox** 140+ | [excalidraw-annotate-firefox.xpi](https://github.com/saifuddm/excalidraw-overlay/releases/latest/download/excalidraw-annotate-firefox.xpi) | Click **Add** when Firefox asks |

Every release, with notes, is on the [Releases page](https://github.com/saifuddm/excalidraw-overlay/releases).

### Chrome, Edge, Brave

1. Download and unzip `excalidraw-annotate-chrome.zip` into a folder you'll keep.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder.
5. Pin **Excalidraw Annotate** from the puzzle-piece menu, open any website, and press `Alt + Shift + A`.

To update, unzip the new release over the same folder and click the reload icon on the extension's card.

### Firefox

Open the `.xpi` link above in Firefox and click **Add**. The add-on is signed by Mozilla, so it stays installed after a restart. If Firefox downloads the file instead of offering to install it, open `about:addons`, click the gear icon, choose **Install Add-on From File…**, and pick the `.xpi`.

Firefox lets you turn off an add-on's access to websites. If the toolbar doesn't appear, click the extension icon and then **Allow on all websites**, or turn on site access in the add-on's **Permissions** tab in `about:addons`, then reload the page.

## What it does

![Demo: draw on a page, browse it with the drawings in place, capture a region, and reload to see everything come back](docs/media/demo.gif)

[Watch the demo video (MP4)](docs/media/demo.mp4)

- **Draw on any page** with the full Excalidraw toolset: shapes, arrows, hand-drawn text, highlighter.
- **Keep browsing** with your drawings still visible: Browse mode gives you the page back and shows your drawings on top of it.
- **Capture a region** of the page and drop it into the canvas as an image with a red border.
- **Drawings stay with the content** you drew them over, as the page scrolls, reflows or loads more, including in scrolling panes such as chat apps and docs sidebars.
- **Autosave per page**: each page has its own drawings, saved as you go and shown again when you come back.

## The toolbar

<img src="docs/media/toolbar.png" alt="The toolbar in Annotate mode: modes, drawing tools, pen colors, undo and redo" width="692">

One bar floats at the top center while the overlay is on. Drag it by its handle.

- **Browse** gives you the page back to click, select and scroll, with your drawings shown on top.
- **Annotate** turns the canvas on for drawing and editing, and adds the drawing tools, pen colors, and undo and redo to the bar. The pen starts red and remembers your last color; picking one with a drawing selected recolors it. Scrolling still scrolls the page. More style options appear when you select a drawing, and the controls hide while you draw.
- **Capture** dims the page; drag a rectangle and the screenshot lands in the canvas, then you're back in Annotate.
- **−** shrinks the toolbar to a small draggable icon. **×** turns the overlay off.

| Capture: drag to select | Capture: inserted into the canvas |
| --- | --- |
| ![Selecting a region in Capture mode](docs/media/capture-select.png) | ![The captured region in the canvas](docs/media/capture-result.png) |

| Browse mode | Minimized toolbar |
| --- | --- |
| ![Browse mode: page text selected, with the drawings still on the page](docs/media/browse-mode.png) | ![Toolbar minimized to an icon](docs/media/minimized.png) |

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Alt + Shift + A` | Turn the overlay on or off |
| `Alt + B` | Browse |
| `Alt + A` | Annotate |
| `Alt + C` | Capture |
| `Esc` | In Annotate, switch to Browse. In Capture, cancel and go back to Annotate |

The toolbar popup (click the extension icon) has a toggle button, the same shortcut list, and a link to the built-in usage guide.

<img src="docs/media/popup.png" alt="Extension popup" width="280">

## Privacy and permissions

Your drawings and captures stay in your browser, and the extension collects no data. The only network traffic is Excalidraw downloading its hand-drawn fonts from the public [esm.sh](https://esm.sh) CDN the first time you use the overlay.

- **Access to all sites** (`<all_urls>`) lets the overlay run on any page you choose to annotate, and lets Capture screenshot the visible tab.
- **activeTab** lets the popup's toggle button reach the current tab.
- **storage** keeps the toolbar position and the pen color. Your drawings and their images live in the extension's own IndexedDB, keyed by page, never in the websites' storage, and websites can't read them.

## Development

Requires Node.js 20 or newer.

```bash
npm install
npm run dev            # Vite dev server with hot reload (Chrome)
npm run lint
npm run typecheck
npm run build:chrome   # production build in release/chrome
npm run build:firefox  # production build in release/firefox
npm run test:e2e       # builds release/chrome, then runs the Playwright tests in tests/e2e
npm run test:sites     # the same checks on live sites; run by hand, not in CI
```

The tests need Playwright's Chromium once: `npx playwright install chromium`.

Load `release/chrome` with **Load unpacked** in `chrome://extensions`. For Firefox, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and pick `release/firefox/manifest.json`.

Both builds come from one manifest, [`src/manifest.json`](src/manifest.json). It lists the background script as both `service_worker` (Chrome) and `scripts` (Firefox), and the build keeps the one each browser uses. The version comes from `package.json`.

Built with React, TypeScript, Vite, [CRXJS](https://crxjs.dev), and [`@excalidraw/excalidraw`](https://www.npmjs.com/package/@excalidraw/excalidraw).

| Path | Contents |
| --- | --- |
| `src/content/` | The content script: toolbar, modes, capture, anchoring drawings to page elements, the Browse layer, and the bridge to the editor. It doesn't load Excalidraw |
| `src/editor/` | The editor: a transparent extension iframe that hosts Excalidraw, pinned to page scroll, with autosave |
| `src/shared/` | The message protocol and per-page storage |
| `src/background/service-worker.ts` | Tab capture, the editor's connection token, and whether a page has drawings |
| `src/popup/` | The toolbar popup |
| `src/options/guide.html` | The usage guide |
| `docs/media/` | Screenshots and demo video |

## Releasing

1. Set the version with `npm version 0.2.0 --no-git-tag-version`, which also updates `package-lock.json`.
2. Write the release notes in `docs/releases/v0.2.0.md`. Without that file, the release lists only merged pull requests.
3. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.

The [Release workflow](.github/workflows/release.yml) first runs the whole [CI workflow](.github/workflows/ci.yml), including the end-to-end and security tests, and publishes nothing if it fails. It then builds both browsers and publishes a GitHub Release with the Chrome zip and the Firefox add-on attached.

Firefox only installs add-ons signed by Mozilla. To sign automatically, create API credentials at [addons.mozilla.org/developers/addon/api/key](https://addons.mozilla.org/developers/addon/api/key/) and add them as repository secrets named `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. The add-on is signed for self-distribution and isn't listed on addons.mozilla.org. Without the secrets, the release attaches only an unsigned Firefox zip, which loads as a temporary add-on.

## License

[MIT](LICENSE). Excalidraw is MIT-licensed too.
