import { writeBook, writtenBook } from "./books";
import { expect, overflow, setUp, test } from "./fixtures";

/** As when a tablet is turned, or its screen shared with another app: the page stays loaded. */
for (const path of [
  "/settings",
  "/outline",
  "/sources",
  "/export",
  "/write/3",
  "/write/3/versions",
])
  test(`${path} made narrow has no sideways scrolling`, async ({ page, setupUrl, stack }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setUp(page, setupUrl);
    await writeBook(stack.database, writtenBook);
    await page.goto(path);
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    for (const width of [820, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(300);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    }
  });
