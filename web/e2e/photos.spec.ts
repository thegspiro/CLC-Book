import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { addPhotos, drawn, type Details } from "./photos";

const sizes = [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const;

const said = (text: string, ...marks: string[]) => ({
  ...{ type: "text" as const, text },
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
});

/** In every scheme, last in the light one, as it is now. With SHOTS_DIR it is also there to look at. */
const looking = (page: Page, width: number, about = "") => {
  let number = 0;
  return async (name: string) => {
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    number += 1;
    const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
    for (const scheme of ["dark", "contrast", chosen]) {
      await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
      expect(await axeViolations(page), `${name}, ${scheme}`).toEqual([]);
      if (process.env.SHOTS_DIR)
        await page.screenshot({
          path: `${process.env.SHOTS_DIR}/${about}${String(number).padStart(2, "0")}-${name}-${scheme}-${width}.png`,
        });
    }
  };
};

const some: Details[] = [
  {},
  { caption: [said("The first picnic by the river, with the "), said("Lantern", "italic")] },
  {},
  {},
  { caption: [said("In front of the rented hall")], taken: { "date-parts": [[1951, 6]] } },
  {},
  {},
  { caption: [said("The choir, as it was before the winter in which the roof came down")] },
  {},
  {},
  {},
  {},
];

for (const [width, height] of sizes)
  test(`the library from the first photo on, at ${width}`, async ({ page, setupUrl }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const isFine = looking(page, width, "wall-");
    await page.getByRole("link", { name: "Photos" }).click();
    await expect(page.getByText(/Add all of them at once/)).toBeVisible();
    await isFine("empty");
    const file = (name: string, buffer: Buffer) => ({ name, mimeType: "image/png", buffer });
    await page
      .locator("input[type=file]")
      .setInputFiles([
        file("river.png", drawn(40)),
        file("again.png", drawn(40)),
        file("letter.txt", Buffer.from("Not a photo.")),
      ]);
    await expect(
      page.getByText("1 photo was added. 1 was here already. 1 could not be added."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Show the list" }).click();
    await isFine("added");
    await page.getByRole("button", { name: "Close" }).click();
    // Its picture comes by itself.
    const picture = page.locator(".photo-wall img");
    await expect(picture).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => picture.evaluate((one: HTMLImageElement) => one.naturalWidth))
      .toBe(400);
    await addPeople(page);
    await addPhotos(page, some);
    await page.reload();
    await expect(page.getByText("13 photos", { exact: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await isFine("wall");
    await page.getByLabel("Find a photo").fill("1951");
    await expect(page.getByRole("list", { name: /^Photos/ }).getByRole("link")).toHaveCount(1);
  });
