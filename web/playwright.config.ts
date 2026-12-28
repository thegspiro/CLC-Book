import { defineConfig } from "@playwright/test";

// Only needed where Playwright's own Chromium is not installed.
const executablePath = process.env.CHROMIUM_PATH;

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/mysql.ts",
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    browserName: "chromium",
    trace: "retain-on-failure",
    launchOptions: executablePath ? { executablePath } : {},
  },
});
