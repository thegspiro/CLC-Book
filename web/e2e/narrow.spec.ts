import { writeBook, writtenBook } from "./books";
import { expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { addPhotos } from "./photos";
import { addSources } from "./sources";

/** As when a tablet is turned, or its screen shared with another app: the page stays loaded. */
const pages = [
  ...["/settings", "/outline", "/find", "/sources", "one source", "/people", "one person"],
  ...["/photos", "one photo", "/photos/captions"],
  ...["/people/mentions", "/export", "/write/3"],
  ...["/sharing", "/sharing/3?for=public"],
];
for (const name of [...pages, "/write/3/versions"])
  test(`${name} made narrow has no sideways scrolling`, async ({ page, setupUrl, stack }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setUp(page, setupUrl);
    await writeBook(stack.database, writtenBook);
    const [id] = await addSources(page);
    const [person] = await addPeople(page);
    const [photo] = name.includes("photo") ? await addPhotos(page, [{}, {}]) : [];
    const places = new Map([
      ["one photo", `/photos/${photo}`],
      ["one source", `/sources/${id}`],
      ["one person", `/people/${person}`],
    ]);
    await page.goto(places.get(name) ?? name);
    await expect(page.locator("h1").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    if (name === "/sources") await expect(page.getByText("17th", { exact: true })).toBeVisible();
    for (const width of [820, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(300);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    }
  });
