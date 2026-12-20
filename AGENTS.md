The role of this file is to describe common mistakes and confusion points that agent might encounter as they work in this project. If you ever encounter something in the project that surprises you, please alert the developer working with you and indicate that this is the cause in the agent MD file to help prevent further agents from having the same issue. 

## Context:
This project is Doodlepin (formerly Excalidraw Annotate), a working Excalidraw overlay on top of any website.

## Refrences:
- [Utilities and helpers you can use to export, restore and more](https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/utils)
- [The props you can pass to the Excalidraw component docs](https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/props)

## Do not run commands:
- npm run build

## Builds and releases:
- Build with `npm run build:chrome` or `npm run build:firefox`; they write to `release/`, not `dist/`. `npm run typecheck` and `npm run lint` check the source.
- One manifest, `src/manifest.json`, serves both browsers. `vite.config.ts` takes the version from `package.json` and keeps `browser_specific_settings` only in the Firefox build. Keep both `service_worker` and `scripts` under `background`: crxjs's Firefox target reads `scripts[0]` and crashes without it.
- TypeScript is pinned to 6.x because typescript-eslint doesn't support TypeScript 7 yet (its peer range is `<6.1.0`).
- `.github/workflows/release.yml` publishes the GitHub Release; the tag must match `package.json`'s version. It calls `ci.yml` (`workflow_call`) first and publishes only if CI passes, so put new checks in CI, not Release.
- `.github/workflows/ci.yml` builds and lints on every push to `main` and every pull request, and its `test` job runs `npm run test:e2e` and `tests/security/run.mjs` against Playwright's Chromium. Its `server` job typechecks and tests `server/`.
- `server/` is the room server for shared drawings, a Cloudflare Worker in its own npm package; follow `server/AGENTS.md` there. Don't deploy it or create Cloudflare resources without Murtaza's approval.

## Testing in a browser:
- `npm run test:e2e` runs `tests/e2e` with Playwright against `release/chrome` (or `EXT_DIR`). Extensions load only with `channel: "chromium"`, not Playwright's default headless shell. `tests/sites` loads live sites, so it's a separate project that CI doesn't run.
- `npm run test:e2e` builds the extension against a local room server (`VITE_DOODLEPIN_SERVER`, which defaults to the production one), and `playwright.config.ts` starts that server with `wrangler dev` on port 8790, so run `npm ci` in `server/` first. `tests/e2e/rooms.spec.ts` stands in for several people with the `person` fixture, one browser profile each, and `shareIn` puts a page in a room.
- A relaunch of an extension loaded with `--load-extension` keeps its storage but fires `onInstalled` with reason `install`, and `chrome.runtime.reload()` disables it. To test update code, bump the built manifest's version and relaunch the same profile.
- agent-browser loads extensions only in a headed browser. In an orb, install `xvfb` first, and pass the extension option on every command, or the browser relaunches without it.
- Page scripts share the DOM with the overlay, so treat any event the overlay acts on as hostile unless `event.isTrusted` is true.

## How the overlay is built:
- Excalidraw runs only in the editor iframe (`src/editor/`), a transparent extension page. The content script never imports Excalidraw, so the old shadow-root workarounds (CSS `:root` rewrites, font registration, `document` patches) are gone on purpose. Don't bring Excalidraw back into the content script.
- The content script talks to the editor over a `MessagePort` that the editor accepts only with a token from the service worker. The editor learns its page URL from the worker, never from the page.
- Browse mode draws every annotation in one extension-owned layer under `<html>`. Never insert anything next to page content: it breaks the page's selectors, frameworks and editable text.
- Each page's drawings are a Yjs document with two flat maps: `annotations` (each annotation's frame, `{anchor, x, y}`, by unit key) and `elements` (each element names its annotation and is positioned relative to its origin). Keep them flat: an element moved between nested maps can vanish or land in two annotations when edits merge. It's stored as appended updates in `doodlepin-v1`'s `updates` store, with a `count` in `pages` for the service worker. The Excalidraw scene is only this window's view of it. Write the document only in `writeEdits` in `src/editor/main.tsx`, from the user's edits; code that moves elements for the layout, like `followAnchors`, changes only the scene, or every window would save its own layout. Apply document changes to the scene with `CaptureUpdateAction.NEVER`, so undo can't take back another tab's edits, and with the stored field values: anything restoring normalizes gets written back as an edit, which can undo another tab's delete. A save must not wait on a read before it commits, or a closing tab loses it, and it must never delete an image: only `foldPage`, which sees every saved update, may.
- An anchor (`src/content/anchors.ts`) names its element by tag, a quote of its text (or an image's label or file path), and the text just before and after it, like a W3C text-quote selector. A drawing over the element's text also stores the character under its centre (`offset`), and `dx`/`dy` are measured from that character, so it follows its word when text rewraps. It holds no CSS path or id. Resolve anchors together with `resolveAnchors`, which reads each tag's elements once. A `<div>` whose only content is another `<div>` has the same tag, quote and context, so anchors always name the innermost of such a nest and resolving prefers it.
- A page is shared when `doodlepin-v1`'s `rooms` store maps its page key to a room ID. Only the service worker and the editor read it: content scripts can read `chrome.storage.local`, and the room ID is all it takes to join. The content script learns only whether the page is shared, and then runs the editor with the overlay off, so a collaborator's first drawing opens it (`show`).
- `src/editor/room.ts` is the only code that talks to the room server. The editor stores what the room sends (`REMOTE` updates) like its own edits, each with its images, which it downloads first. Changes from the room and other tabs wait for elements the user is dragging or hasn't saved yet (`deferred`), and the user's edit wins. Tabs still sync over their `BroadcastChannel` too, and send to it and the room before saving.
- `room.ts` compacts only the replay it gets on connecting, before it sends anything: the room stores an editor's own updates between the ones it relays, under seqs the editor never learns, so a later Compact would delete them. It stops sharing (`hooks.stopped`) rather than publish an update over the size limit or one whose images it can't upload, and rather than store a drawing whose image the room lacks. A room that's gone (4404) keeps its `rooms` entry, so every load tries again; the Share UI or revocation should clear it. The stop notice is an Excalidraw toast, which only Annotate shows. Editors upload and accept only `IMAGE_DATA_URL`'s image types, and one that receives another stops, so a new image type needs the `Outdated` close code to keep older editors out of its rooms, like encryption will.
- Don't import CSS into the content script without `?inline`: crxjs would add it to the manifest and inject it into every page.

## Surprises found so far:
- `exportToCanvas` ignores `appState.exportScale` unless `maxWidthOrHeight` is set. Pass `getDimensions` to render at the screen's pixel density, or drawings come out half size on 2x displays.
- `api.resetScene()` puts back Excalidraw's white background. Set `viewBackgroundColor: "transparent"` again after it, or the editor iframe covers the page.
- The editor iframe's `color-scheme` must match its document's (`light`), or Chrome paints the frame opaque on dark pages.
- Playwright's `deviceScaleFactor` emulation doesn't reach the editor iframe (an out-of-process extension frame): it renders at half width in Excalidraw's phone layout. Test 2x with Chrome's `--force-device-scale-factor=2` instead. With that flag, `page.screenshot` still returns 1x images; the DevTools protocol's `Page.captureScreenshot` and `Page.startScreencast` return 2x, which is how the `docs/media` screenshots and demo are captured.
- `restoreElements` renumbers fractional `index`es when its input isn't sorted by them, and the new indices look like edits. Sort by `index` before restoring a partial list.
- Excalidraw hands over its API before it has loaded `initialData`, and loading it later replaces the scene. Wait for `appState.isLoading` to be false (the editor's `apiReady` does) before setting a scene, or a page's drawings can vanish and the empty scene gets autosaved.
- The pen starts red, so the e2e helpers `inkPixels`/`inkRow` count red pixels, not dark ones. Excalidraw's API has no undo; the toolbar clicks Excalidraw's hidden `button-undo`/`button-redo`.
- When a page has `html` overflow `visible`, `<body>`'s `overflow` applies to the viewport, so `<body>` doesn't clip even though its computed style says it does.
