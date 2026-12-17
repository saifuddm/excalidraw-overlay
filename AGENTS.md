The role of this file is to describe common mistakes and confusion points that agent might encounter as they work in this project. If you ever encounter something in the project that surprises you, please alert the developer working with you and indicate that this is the cause in the agent MD file to help prevent further agents from having the same issue. 

## Context:
This project is about a working excalidraw overlay on top of any website.

## Refrences:
- [Utilities and helpers you can use to export, restore and more](https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/utils)
- [The props you can pass to the Excalidraw component docs](https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/props)

## Do not run commands:
- npm run build
## Surprises found so far:
- `exportToCanvas` ignores `appState.exportScale` unless `maxWidthOrHeight` is set. Pass `getDimensions` to render at the screen's pixel density, or drawings come out half size on 2x displays.
- `api.resetScene()` puts back Excalidraw's white background. Set `viewBackgroundColor: "transparent"` again after it, or the editor iframe covers the page.
- The editor iframe's `color-scheme` must match its document's (`light`), or Chrome paints the frame opaque on dark pages.
- Playwright's `deviceScaleFactor` emulation doesn't reach the editor iframe (an out-of-process extension frame): it renders at half width in Excalidraw's phone layout. Test 2x with Chrome's `--force-device-scale-factor=2` instead.
- When a page has `html` overflow `visible`, `<body>`'s `overflow` applies to the viewport, so `<body>` doesn't clip even though its computed style says it does.
