import { defineConfig } from "@playwright/test";

// Each test launches Chromium with the built extension (EXT_DIR, default
// release/chrome); see tests/e2e/fixtures.ts. Run `npm run test:e2e`, which
// builds it first, or `npm run test:sites` for the live-site checks.
export default defineConfig({
  timeout: 60_000,
  // Tests wait on real rendering, so a busy machine slows them; keep CI's
  // two cores for two browsers.
  workers: process.env.CI ? 2 : undefined,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  projects: [
    { name: "e2e", testDir: "tests/e2e" },
    // Loads live sites, which change without notice: run by hand only.
    { name: "sites", testDir: "tests/sites" },
  ],
});
