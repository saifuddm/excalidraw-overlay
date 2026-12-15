The role of this file is to describe common mistakes and confusion points that agent might encounter as they work in this project. If you ever encounter something in the project that surprises you, please alert the developer working with you and indicate that this is the cause in the agent MD file to help prevent further agents from having the same issue. 

## Context:
This project is about a working excalidraw overlay on top of any website.

## Refrences:
- [Utilities and helpers you can use to export, restore and more](https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/utils)
- [The props you can pass to the Excalidraw component docs](https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/props)

## Do not run commands:
- npm run build

## Builds and releases:
- Build with `npm run build:chrome` or `npm run build:firefox`; they write to `release/`, not `dist/`. `npm run typecheck` and `npm run lint` check the source.
- One manifest, `src/manifest.json`, serves both browsers. `vite.config.ts` takes the version from `package.json` and keeps `browser_specific_settings` only in the Firefox build. Keep both `service_worker` and `scripts` under `background`: crxjs's Firefox target reads `scripts[0]` and crashes without it.
- TypeScript is pinned to 6.x because typescript-eslint doesn't support TypeScript 7 yet (its peer range is `<6.1.0`).
- Pushing a `v*` tag runs `.github/workflows/release.yml`, which publishes the GitHub Release. The tag must match `package.json`'s version.

## Testing in a browser:
- agent-browser loads extensions only in a headed browser. In an orb, install `xvfb` first, and pass the extension option on every command, or the browser relaunches without it.
- Page scripts share the DOM with the overlay, so treat any event the overlay acts on as hostile unless `event.isTrusted` is true.

## The overlay lives in a closed shadow root:
- This keeps page scripts from reading the canvases and keeps Excalidraw's CSS off host pages. `src/content/index.tsx` makes Excalidraw work inside it, and each part is load-bearing:
  - Excalidraw's `:root` CSS variables are rewritten to `:host`, or its menus fall under the canvas.
  - Fonts are registered on `document.fonts`, because Chrome ignores `@font-face` inside a shadow root.
  - Excalidraw's `document.body` portals and `document.querySelector` lookups are redirected into the shadow root, or dialogs render unstyled and outside it.
  - `event.target` and `document.activeElement` are patched to resolve to the real node inside the root. These patches only exist in the content script's isolated world, so the page never sees them.
- Don't import CSS into the content script without `?inline`: crxjs would add it to the manifest and inject it into every page.