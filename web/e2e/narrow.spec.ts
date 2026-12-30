import { writeBook, writtenBook } from "./books";
import { expect, overflow, setUp, test } from "./fixtures";
import { addSources } from "./sources";

/** As when a tablet is turned, or its screen shared with another app: the page stays loaded. */
const pages = ["/settings", "/outline", "/find", "/sources", "one source", "/export", "/write/3"];
for (const name of [...pages, "/write/3/versions"])
  test(`${name} made narrow has no sideways scrolling`, async ({ page, setupUrl, stack }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setUp(page, setupUrl);
    await writeBook(stack.database, writtenBook);
    const [id] = await addSources(page);
    await page.goto(name === "one source" ? `/sources/${id}` : name);
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    if (name === "/sources") await expect(page.getByText("17th", { exact: true })).toBeVisible();
    for (const width of [820, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(300);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    }
  });
