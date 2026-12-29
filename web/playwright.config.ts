import { defineConfig } from "@playwright/test";

// Only needed where Playwright's own Chromium is not installed.
const executablePath = process.env.CHROMIUM_PATH;

/** ops/test/book.sh sets this: one story on the built containers, which needs no server from here. */
const isBook = process.env.BOOK_COMPOSE !== undefined;

export default defineConfig({
  testDir: "e2e",
  ...(isBook
    ? { testMatch: "book.spec.ts", expect: { timeout: 15_000 } }
    : { testIgnore: "book.spec.ts", globalSetup: "./e2e/mysql.ts" }),
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    browserName: "chromium",
    trace: "retain-on-failure",
    ...(isBook ? { baseURL: process.env.BOOK_ORIGIN ?? "" } : {}),
    launchOptions: executablePath ? { executablePath } : {},
  },
});
