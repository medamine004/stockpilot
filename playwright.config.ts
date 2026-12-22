import { defineConfig, devices } from "@playwright/test";

// Browser tests run against the production build served by `vite preview`.
// Locally they use the installed Microsoft Edge (no browser download); in CI, Playwright's Chromium.
const channel = process.env.CI ? undefined : "msedge";

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:4173/",
    ...(channel ? { channel } : {}),
    timezoneId: "Africa/Tunis",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, ...(channel ? { channel } : {}) } },
    { name: "mobile", use: { ...devices["Pixel 7"], ...(channel ? { channel } : {}) } },
  ],
  webServer: {
    command: "npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173/",
    reuseExistingServer: !process.env.CI,
  },
});
