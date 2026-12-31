import { defineConfig, devices } from "@playwright/test";

/**
 * Writing and saving in WebKit, the engine of Safari and of every browser on an iPad or iPhone.
 * `E2E_ENGINE=chromium` runs the same with those screens and touch in Chromium, for a computer
 * that WebKit cannot be installed on.
 */
const isChromium = process.env.E2E_ENGINE === "chromium";
const executablePath = process.env.CHROMIUM_PATH;

export default defineConfig<object, { passkeys: boolean }>({
  testDir: "e2e",
  testMatch: [
    ...[
      "write",
      "saving",
      "marks",
      "versions",
      "narrow",
      "footnotes",
      "notes",
      "cite",
      "claims",
      "tags",
      "find",
      "people",
      "mentions",
      "index-marks",
      "attached",
      "comments",
      "photo-in-text",
      "photos",
      "captions",
    ],
  ].map((name) => `${name}.spec.ts`),
  globalSetup: "./e2e/mysql.ts",
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  // Uploaded by the workflow, with a trace of whatever failed.
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    passkeys: false,
    ignoreHTTPSErrors: true,
    // For a screenshot of WebKit, Playwright adds a style to the page, which our
    // Content-Security-Policy refuses, and it takes one of every window that is closed. The trace
    // has pictures as well.
    screenshot: "off",
    trace: "retain-on-failure",
    launchOptions: isChromium && executablePath ? { executablePath } : {},
  },
  projects: [
    { name: "desktop", use: devices["Desktop Safari"] },
    { name: "ipad", use: devices["iPad Pro 11 landscape"] },
    { name: "iphone", use: devices["iPhone 15"] },
  ].map(({ name, use }) => ({
    name,
    // They set the width of their windows themselves, so one of these is enough. Captions are
    // typed with keys as well as with a finger.
    testIgnore:
      name === "iphone"
        ? []
        : [
            ...["attached.spec.ts", "comments.spec.ts", "photos.spec.ts"],
            ...(name === "ipad" ? ["captions.spec.ts"] : []),
          ],
    use: { ...use, browserName: isChromium ? "chromium" : "webkit" },
  })),
});
