import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addSources } from "./sources";
import { pressSignOut } from "./screen";

const sizes = [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const;

for (const [width, height] of sizes)
  test(`a source from its first word to the bibliography, at ${width}`, async ({
    page,
    setupUrl,
  }) => {
    test.setTimeout(90_000);
    const styles: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("chicago")) styles.push(request.url());
    });
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const preview = page.getByRole("region", { name: "How it is printed" });
    /** In every scheme, as it is now. */
    const isFine = async () => {
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
      for (const scheme of ["light", "dark", "contrast", chosen]) {
        await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
        expect(await axeViolations(page), scheme).toEqual([]);
      }
    };

    await page.getByRole("link", { name: "Sources" }).click();
    await expect(page.getByText(/This is the list of the books/)).toBeVisible();
    await isFine();
    expect(styles).toEqual([]); // only a preview needs them
    await page.getByRole("link", { name: "Add a source" }).click();
    await page.getByLabel("First name").fill("Zoë");
    await page.getByLabel("Last name").fill("Šimek");
    await button(/^Add another name under Author/).click();
    await expect(page.getByLabel("First name").nth(1)).toBeFocused();
    await page.keyboard.type("Bo");
    await page.getByLabel("Last name").nth(1).fill("Roe");
    await page.getByLabel("Title of the book").fill("The Café on the Hill");
    await page.getByLabel("Publisher").fill("Example Press");
    await page.getByLabel("Year").fill("1987");
    await expect(page.getByText("Read as 1987")).toBeVisible();
    await expect(preview).toContainText(
      "Zoë Šimek and Bo Roe, The Café on the Hill (Example Press, 1987).",
    );
    expect(styles).toHaveLength(1);
    const beside = await preview.boundingBox();
    const form = await page.locator(".source-form").boundingBox();
    if (beside === null || form === null) throw new Error("not to be seen");
    if (width === 1280) expect(beside.x).toBeGreaterThan(form.x + form.width);
    else expect(beside.y).toBeGreaterThan(form.y + form.height);
    await isFine();
    await button("Save").click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("The Café on the Hill");

    // Its words are found without the accent.
    await addSources(page);
    await page.getByRole("link", { name: "All sources" }).click();
    await expect(page.getByText("10 sources")).toBeVisible();
    await isFine();
    await page.getByRole("searchbox").fill("cafe hill");
    await expect(page.getByText("1 source of 10")).toBeVisible();
    await page.getByRole("link", { name: "The Café on the Hill" }).click();
    await expect(preview).toContainText("Šimek and Roe, The Café on the Hill.");
    await expect(preview).toContainText("Šimek, Zoë, and Bo Roe. The Café on the Hill.");

    // Another kind and back.
    const kind = page.getByLabel("Kind of source");
    await kind.selectOption("journal");
    const kept = page.getByRole("region", { name: "Also kept" });
    await expect(kept).toContainText("Example Press");
    await isFine();
    await kind.selectOption("book");
    await expect(page.getByLabel("Publisher")).toHaveValue("Example Press");
    await expect(page.getByText("All changes saved")).toBeVisible();

    // A reload with something that is not saved.
    await page.getByLabel("Year").fill("June 1988");
    await expect(page.getByText("Not saved yet")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Year")).toHaveValue("June 1988");
    await button("Save").click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    await button("Earlier versions").click();
    await expect(button(/^Put back/)).toBeVisible();
    await isFine();

    // The edition decides whether the city is printed.
    await button("More").click();
    await page.getByLabel("Place of publication").fill("Springfield");
    await button("Save").click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    await expect(preview).not.toContainText("Springfield");
    await page.getByRole("link", { name: "All sources" }).click();
    await page.getByRole("radio", { name: "17th" }).check();
    await page.reload();
    await expect(page.getByRole("radio", { name: "17th" })).toBeChecked();
    await page.getByRole("link", { name: "The Café on the Hill" }).click();
    await expect(preview).toContainText("(Springfield: Example Press, 1988)");

    await page.locator(".source-head").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("“The Café on the Hill” was removed.")).toBeVisible();
    await expect(page.getByText("9 sources")).toBeVisible();
    await button("Removed").click();
    await isFine();
    await button("Undo").click();
    await expect(page.getByRole("link", { name: "The Café on the Hill" })).toBeFocused();
    await expect(page.getByText("10 sources")).toBeVisible();
  });

test("two windows on one source, and signing out with something that is not saved", async ({
  page,
  setupUrl,
}) => {
  await setUp(page, setupUrl);
  const [, , id] = await addSources(page);
  await page.goto(`/sources/${id}`);
  const other = await page.context().newPage();
  await other.goto(`/sources/${id}`);
  const name = "Name of the magazine or newsletter";
  await page.getByLabel(name).fill("The Lamp");
  await other.getByLabel("Date of the issue").fill("May 1978");
  await other.getByRole("button", { name: "Save" }).click();
  await expect(other.getByText("All changes saved")).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toContainText("The other: May 1978");
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Take the other" }).click();
  await expect(page.getByLabel("Date of the issue")).toHaveValue("May 1978");
  await page.getByRole("button", { name: "Bring mine back" }).click();
  await expect(page.getByLabel(name)).toHaveValue("The Lamp");
  await pressSignOut(page);
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("link", { name: "Sources" })).toBeVisible();
  await page.goto(`/sources/${id}`);
  await expect(page.getByLabel(name)).toHaveValue("The Lamp");
});

test("two windows that type at once lose nothing, whichever saves or discards", async ({
  page,
  setupUrl,
}) => {
  await setUp(page, setupUrl);
  const [id] = await addSources(page);
  const other = await page.context().newPage();
  const title = "Title of the book";
  await page.goto("/sources/new");
  await other.goto("/sources/new");
  await page.getByLabel(title).fill("Mud");
  await other.getByLabel(title).fill("Clay");
  await other.reload();
  await expect(other.getByLabel(title)).toHaveValue("Clay");
  await page.reload();
  await expect(page.getByLabel(title)).toHaveValue("Mud");
  await other.goto("/sources");
  const begun = other.getByRole("region", { name: "Not saved yet" });
  await expect(begun.getByRole("link")).toHaveCount(2);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await begun.getByRole("link", { name: "Clay" }).click();
  await expect(other.getByLabel(title)).toHaveValue("Clay");
  await other.getByRole("button", { name: "Save" }).click();
  await expect(other.getByText("All changes saved")).toBeVisible();

  await page.goto(`/sources/${id}`);
  await other.goto(`/sources/${id}`);
  await page.getByLabel(title).fill("Mine");
  await other.getByLabel("Publisher").fill("Other Press");
  await other.getByRole("button", { name: "Discard changes" }).click();
  await page.reload();
  await expect(page.getByLabel(title)).toHaveValue("Mine");
  await other.getByRole("link", { name: "All sources" }).click();
  for (const name of ["Mud", "Clay", "A Hall of Our Own"])
    await expect(other.getByRole("table").getByRole("link", { name })).toHaveCount(1);
});

for (const [width, height] of [
  [390, 844],
  [1280, 800],
] as const)
  test(`nothing has the focus under the Save bar, at ${width}`, async ({ page, setupUrl }) => {
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const [, id] = await addSources(page);
    await page.goto(`/sources/${id}`);
    await page.getByLabel("Year").fill("1999");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "Earlier versions" }).click();
    await expect(page.getByRole("button", { name: /^Put back/ })).toBeVisible();
    await page.getByLabel("Year").fill("2000"); // the bar is at its highest
    /** How far what has the focus goes out of what is free of the bars. */
    const hidden = () =>
      page.evaluate(() => {
        const now = document.activeElement;
        const bar = document.querySelector(".source-save-bar");
        if (now === null || bar === null || now === document.body) return null;
        if (bar.contains(now)) return 0;
        const { top, bottom } = now.getBoundingClientRect();
        return Math.round(Math.max(bottom - bar.getBoundingClientRect().top, -top));
      });
    for (const key of ["Tab", "Shift+Tab"]) {
      if (key === "Tab") await page.getByRole("heading", { level: 1 }).focus();
      else await page.getByRole("button", { name: "Save" }).focus();
      for (let count = 0; count < 60; count += 1) {
        await page.keyboard.press(key);
        const by = await hidden();
        if (by === null) break;
        const what = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 90));
        expect(by, `${key} ${what}`).toBeLessThanOrEqual(0);
      }
    }
  });

test("unsaved words for a source that a restored backup lacks are added again", async ({
  page,
  setupUrl,
}) => {
  await setUp(page, setupUrl);
  const [id] = await addSources(page);
  // As the list is after the backup, with an answer to the save that fits.
  let isGone = false;
  await page.route("**/api/sources", async (route) => {
    if (!isGone || route.request().method() !== "GET") return route.fallback();
    try {
      const all = (await (await route.fetch()).json()) as { sources: { id: number }[] };
      const sources = all.sources.filter((one) => one.id !== id);
      await route.fulfill({ json: { ...all, sources } });
    } catch {
      // The page was left before the answer came.
    }
  });
  await page.route(`**/api/sources/${id}`, (route) =>
    route.fulfill({ status: 404, json: { error: "not_found" } }),
  );
  await page.goto(`/sources/${id}`);
  await page.getByLabel("Title of the book").fill("Mud");
  isGone = true;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saving adds it again")).toBeVisible();
  await page.getByRole("link", { name: "All sources" }).click();
  await page.getByRole("region", { name: "Not saved yet" }).getByRole("link").click();
  await expect(page.getByLabel("Title of the book")).toHaveValue("Mud");
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await axeViolations(page)).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    if (process.env.SHOTS_DIR)
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/sources-gone-light-${width}.png` });
  }
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.getByRole("link", { name: "All sources" }).click();
  await expect(page.getByRole("table").getByRole("link", { name: "Mud" })).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Not saved yet" })).toHaveCount(0);
});
