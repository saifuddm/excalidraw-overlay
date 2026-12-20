import { defineConfig } from "vite";

// Builds the tour player into one classic script that any page can load with
// a <script> tag. The demo page in tour/public is copied next to it.
export default defineConfig({
  root: import.meta.dirname,
  build: {
    outDir: "../release/tour",
    emptyOutDir: true,
    lib: {
      entry: "player.ts",
      formats: ["iife"],
      name: "DoodlepinTour",
      fileName: () => "doodlepin-tour.js",
    },
  },
});
