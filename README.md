<p align="center">
  <img src="docs/media/banner.png" alt="Doodlepin: sketch on any webpage. Your notes stay pinned to what you drew on." width="100%">
</p>

<p align="center">
  <a href="https://github.com/saifuddm/doodlepin/releases/latest"><img src="https://img.shields.io/github/v/release/saifuddm/doodlepin?label=release" alt="Latest release"></a>
  <a href="https://github.com/saifuddm/doodlepin/actions/workflows/ci.yml"><img src="https://github.com/saifuddm/doodlepin/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/Chrome-supported-4285F4?logo=googlechrome&logoColor=white" alt="Chrome supported">
  <img src="https://img.shields.io/badge/Firefox-140%2B-FF7139?logo=firefoxbrowser&logoColor=white" alt="Firefox 140+">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://github.com/saifuddm/doodlepin/releases/latest/download/doodlepin-chrome.zip"><b>Download for Chrome</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/saifuddm/doodlepin/releases/latest/download/doodlepin-firefox.xpi"><b>Add to Firefox</b></a>
</p>

**Doodlepin** puts a full [Excalidraw](https://excalidraw.com) canvas on top of any website. Circle a paragraph, point an arrow at a bug, clip part of the page, then keep browsing. Your drawings stay attached to the text and images under them, and they're back when you return. Share a link, and other people can draw on the same page with you, live.

![Demo: draw on a page, browse it with the drawings in place, capture a region, and reload to see everything come back](docs/media/demo.gif)

[Watch the demo video (MP4)](docs/media/demo.mp4)

## Why Doodlepin

| | |
| --- | --- |
| **Pinned to the content** | Drawings follow the paragraph or image you drew them over as the page scrolls, reflows or loads more, even inside scrolling panes such as chat apps and docs sidebars. |
| **The whole Excalidraw toolset** | Shapes, arrows, hand-drawn text and a highlighter, with the same feel as excalidraw.com. |
| **Keep browsing** | Browse mode gives you the page back to click, select and scroll, with your drawings still on top. |
| **Clip any region** | Drag a rectangle and the screenshot lands in your canvas, ready to mark up. |
| **Saved per page** | Each page keeps its own drawings, saved as you go and shown again when you come back. |
| **Draw together** | Send a share link and draw on the same page at the same time. Everyone sees each drawing on the same words, whatever their window size, and sees the others' cursors with their names. |
| **Private by default** | Everything stays in your browser until you press Share. No account, no tracking. |

## Install

| Browser | Download | Then |
| --- | --- | --- |
| **Chrome**, Edge, Brave | [doodlepin-chrome.zip](https://github.com/saifuddm/doodlepin/releases/latest/download/doodlepin-chrome.zip) | Load it unpacked (steps below) |
| **Firefox** 140+ | [doodlepin-firefox.xpi](https://github.com/saifuddm/doodlepin/releases/latest/download/doodlepin-firefox.xpi) | Click **Add** when Firefox asks |

Then open any website and press `Alt + Shift + A`. Every release, with notes, is on the [Releases page](https://github.com/saifuddm/doodlepin/releases).

<details>
<summary><b>Chrome, Edge, Brave: step by step</b></summary>

1. Download and unzip `doodlepin-chrome.zip` into a folder you'll keep.
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder.
5. Pin **Doodlepin** from the puzzle-piece menu, open any website, and press `Alt + Shift + A`.

To update, unzip the new release over the same folder and click the reload icon on the extension's card.

</details>

<details>
<summary><b>Firefox: step by step</b></summary>

Open the `.xpi` link above in Firefox and click **Add**. The add-on is signed by Mozilla, so it stays installed after a restart. If Firefox downloads the file instead of offering to install it, open `about:addons`, click the gear icon, choose **Install Add-on From File…**, and pick the `.xpi`.

Firefox lets you turn off an add-on's access to websites. If the toolbar doesn't appear, click the extension icon and then **Allow on all websites**, or turn on site access in the add-on's **Permissions** tab in `about:addons`, then reload the page.

</details>

## One toolbar, three modes

<img src="docs/media/toolbar.png" alt="The toolbar in Annotate mode: modes, drawing tools, pen colors, undo and redo" width="692">

One bar floats at the top center while the overlay is on. Drag it by its handle.

- **Browse** gives you the page back to click, select and scroll, with your drawings shown on top.
- **Annotate** turns the canvas on for drawing and editing, and adds the drawing tools, pen colors, and undo and redo to the bar. The pen starts red and remembers your last color; picking one with a drawing selected recolors it. Scrolling still scrolls the page. More style options appear when you select a drawing, and the controls hide while you draw. There are two erasers: **Eraser** cuts away only the part of a pen stroke it touches, and **Stroke eraser** (`E`) removes whole drawings.
- **Capture** dims the page; drag a rectangle and the screenshot lands in the canvas, then you're back in Annotate.
- **−** shrinks the toolbar to a small draggable icon. **×** turns the overlay off.

| Capture: drag to select | Capture: inserted into the canvas |
| --- | --- |
| ![Selecting a region in Capture mode](docs/media/capture-select.png) | ![The captured region in the canvas](docs/media/capture-result.png) |

| Browse mode | Minimized toolbar |
| --- | --- |
| ![Browse mode: page text selected, with the drawings still on the page](docs/media/browse-mode.png) | ![Toolbar minimized to an icon](docs/media/minimized.png) |

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Alt + Shift + A` | Turn the overlay on or off |
| `Alt + B` | Browse |
| `Alt + A` | Annotate |
| `Alt + C` | Capture |
| `Esc` | In Annotate, switch to Browse. In Capture, cancel and go back to Annotate |

The toolbar popup (click the extension icon) has a toggle button, the same shortcut list, and a link to the built-in usage guide.

## Drawing together (beta)

![Demo: Alice circles a heading on react.dev and shares the page. Bob opens the link in a narrower window, joins, and sees her drawing around the same words. Then they draw at the same time and see each other's named cursors](docs/media/demo-together.gif)

[Watch the drawing-together demo (MP4)](docs/media/demo-together.mp4)

1. Click **Share** in the toolbar, type the name others will see, and click **Create link**. Doodlepin copies the link for you to send.
2. Whoever opens the link sees which site it's for and is asked to join first. Joining opens the page with everyone's drawings on it.
3. Draw as usual. Each drawing shows up for everyone right away, pinned to the same words or image, even when their window is a different size and the text wraps differently.

The toolbar shows who's there, and while you annotate the others see your cursor with your name. **Stop sharing** in the Share popover stops syncing the page in your browser and keeps your drawings. Sharing is tested in Chrome only so far.

## Privacy and permissions

Your drawings and captures stay in your browser until you share a page, and the extension collects no data. Excalidraw downloads its hand-drawn fonts from the public [esm.sh](https://esm.sh) CDN the first time you use the overlay.

A shared page's drawings, images, names and, while you annotate, cursors with the text under them go through Doodlepin's server at `doodlepin.1001058991.ca`, which stores the drawings and images for everyone with the link. **They aren't encrypted yet.** The share link's key and the page's address never reach the server.

- **Access to all sites** (`<all_urls>`) lets the overlay run on any page you choose to annotate, and lets Capture screenshot the visible tab.
- **activeTab** lets the popup's toggle button reach the current tab.
- **storage** keeps the toolbar position and the pen color. Your drawings and their images live in the extension's own IndexedDB, keyed by page, never in the websites' storage, and websites can't read them.

## Development

<details>
<summary><b>Build, test and project layout</b></summary>

Requires Node.js 20 or newer.

```bash
npm install
npm run dev            # Vite dev server with hot reload (Chrome)
npm run lint
npm run typecheck
npm run build:chrome   # production build in release/chrome
npm run build:firefox  # production build in release/firefox
npm run test:e2e       # builds release/chrome against a local room server, then runs the Playwright tests in tests/e2e
npm run test:sites     # the same checks on live sites; run by hand, not in CI
```

The tests need Playwright's Chromium once: `npx playwright install chromium`. The e2e tests also start the room server with `wrangler dev` on port 8790, so run `npm ci` in `server/` first. That leaves `release/chrome` built against the local server, so rebuild with `npm run build:chrome` before loading it to share.

Load `release/chrome` with **Load unpacked** in `chrome://extensions`. For Firefox, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and pick `release/firefox/manifest.json`.

Both builds come from one manifest, [`src/manifest.json`](src/manifest.json). It lists the background script as both `service_worker` (Chrome) and `scripts` (Firefox), and the build keeps the one each browser uses. The version comes from `package.json`.

Built with React, TypeScript, Vite, [CRXJS](https://crxjs.dev), [`@excalidraw/excalidraw`](https://www.npmjs.com/package/@excalidraw/excalidraw), and [Yjs](https://yjs.dev).

| Path | Contents |
| --- | --- |
| `src/content/` | The content script: toolbar, modes, capture, anchoring drawings to page elements, the Browse layer, and the bridge to the editor. It doesn't load Excalidraw |
| `src/editor/` | The editor: a transparent extension iframe that hosts Excalidraw, pinned to page scroll. It keeps each page's drawings in a [Yjs](https://yjs.dev) document, autosaves it, and syncs it with other tabs on the page and, for a shared page, its room |
| `src/panel/` | The room panel: the toolbar's people and Share button, and the share popover, in an extension iframe the page can't read |
| `src/join/` | The page that asks before joining a room from a share link |
| `src/shared/` | The message protocol, per-page storage, share links and the user's display name |
| `src/background/service-worker.ts` | Tab capture, the editor's connection token and room, whether a page has drawings, and opening the join page for share links |
| `src/popup/` | The toolbar popup |
| `src/options/guide.html` | The usage guide |
| `server/` | The room server for shared drawings, a Cloudflare Worker with its own package; see [`server/README.md`](server/README.md) |
| `docs/media/` | Screenshots, demo video, banner and icon |

</details>

<details>
<summary><b>Releasing a new version</b></summary>

1. Set the version with `npm version 0.2.0 --no-git-tag-version`, which also updates `package-lock.json`.
2. Write the release notes in `docs/releases/v0.2.0.md`. Without that file, the release lists only merged pull requests.
3. Commit, then tag and push: `git tag v0.2.0 && git push origin v0.2.0`.

The [Release workflow](.github/workflows/release.yml) first runs the whole [CI workflow](.github/workflows/ci.yml), including the end-to-end and security tests, and publishes nothing if it fails. It then builds both browsers and publishes a GitHub Release with the Chrome zip and the Firefox add-on attached.

Firefox only installs add-ons signed by Mozilla. To sign automatically, create API credentials at [addons.mozilla.org/developers/addon/api/key](https://addons.mozilla.org/developers/addon/api/key/) and add them as repository secrets named `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. The add-on is signed for self-distribution and isn't listed on addons.mozilla.org. Without the secrets, the release attaches only an unsigned Firefox zip, which loads as a temporary add-on.

</details>

## License

[MIT](LICENSE). Doodlepin is built on [Excalidraw](https://github.com/excalidraw/excalidraw), which is MIT-licensed too. Doodlepin is an independent project, not affiliated with or endorsed by Excalidraw.
