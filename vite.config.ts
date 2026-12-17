import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { crx } from "@crxjs/vite-plugin";
import manifest from "./src/manifest.json";

export default defineConfig({
  plugins: [react(), crx({ manifest })],
  build: {
    // The editor page only appears in the manifest as a web-accessible
    // resource, so it needs its own entry.
    rollupOptions: { input: { editor: "src/editor/editor.html" } },
  },
});
