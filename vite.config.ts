import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { crx, type ManifestV3Export } from "@crxjs/vite-plugin";
import pkg from "./package.json" with { type: "json" };
import manifest from "./src/manifest.json" with { type: "json" };

// `vite build` targets Chrome; `vite build --mode firefox` targets Firefox.
// The manifest lists both `service_worker` (Chrome) and `scripts` (Firefox)
// for the background; crxjs keeps the one the target browser uses.
export default defineConfig(({ mode }) => {
  const browser = mode === "firefox" ? "firefox" : "chrome";
  // JSON imports widen string unions to string, so narrow it back.
  const { browser_specific_settings, ...shared } = manifest as Extract<
    ManifestV3Export,
    { manifest_version: number }
  >;
  return {
    // Vite's preload hints insert <link rel="modulepreload"> tags into the
    // host page, which would show pages our extension URL (in Firefox, the
    // per-install UUID). The extension loads its files locally, so skip them.
    build: {
      modulePreload: false,
      // The editor and room panel appear in the manifest only as
      // web-accessible resources, and the join page not at all, so each
      // needs its own entry.
      rollupOptions: {
        input: { editor: "src/editor/editor.html", panel: "src/panel/panel.html", join: "src/join/join.html" },
      },
    },
    plugins: [
      react(),
      crx({
        browser,
        manifest: {
          ...shared,
          version: pkg.version,
          ...(browser === "firefox" ? { browser_specific_settings } : {}),
        },
      }),
    ],
  };
});
