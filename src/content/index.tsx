// Firefox runs content scripts in a sandbox that sees the page's window through
// Xray wrappers, so there `self.Object !== Object`. The lodash debounce/throttle
// bundled with Excalidraw then finds no global object and falls back to
// Function("return this")(), which the extension CSP blocks, and the whole
// content script fails to load. Point `global` at this world's global object
// first. In Chrome `self` is this world's global, so this does nothing there.
if (self.Object !== Object) {
  (globalThis as { global?: typeof globalThis }).global ??= globalThis;
}

// Load the overlay in its own chunk, so it runs only after the line above;
// the bundler may run bundled dependencies before this file's own code.
void import("./mount");
