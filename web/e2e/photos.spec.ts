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

for (const [width, height] of sizes) {
  test(`one photo, at ${width}`, async ({ page, setupUrl }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const isFine = looking(page, width, "one-");
    const people = await addPeople(page);
    const ids = await addPhotos(page, [{}, some[4] ?? {}, {}], { width: 1500, height: 1000 });
    await page.goto(`/photos/${ids[1]}`);
    await expect(page.getByLabel("Date")).toHaveValue("June 1951");
    await page.waitForLoadState("networkidle");
    await isFine("photo");
    await page.getByRole("button", { name: "Look closer" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("img")).toBeVisible();
    await isFine("closer");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Add a person" }).click();
    await dialog.getByRole("combobox").fill("a");
    await isFine("find");
    await dialog.getByRole("option").first().click();
    await page.getByRole("button", { name: "Choose a place" }).click();
    await dialog.getByRole("option").first().click();
    await page.getByLabel("Permission").fill("Asked at the fair in 2020");
    await isFine("changed");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    const wait = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Download the original" })
      .or(page.getByRole("link", { name: "Download the original" }))
      .click();
    expect((await wait).suggestedFilename()).toContain("scan-0002");
    await page.getByRole("button", { name: "Earlier versions" }).click();
    await page.waitForLoadState("networkidle");
    await isFine("versions");
    expect(people.length).toBeGreaterThan(0);
  });

  test(`captions one after another, at ${width}`, async ({ page, setupUrl }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const isFine = looking(page, width, "captions-");
    const people = await addPeople(page);
    await addPhotos(page, [{}, {}, {}, { people: people.slice(0, 2) }, {}, some[1] ?? {}], {
      width: 1500,
      height: 1000,
    });
    await page.goto("/photos");
    await page.getByRole("link", { name: "Write captions" }).click();
    const field = page.getByRole("textbox", { name: "Caption" });
    await expect(field).toBeFocused();
    await expect(page.getByText("5 left", { exact: true }).filter({ visible: true })).toBeVisible();
    const picture = page.locator(".captions-photo img");
    await expect
      .poll(() => picture.evaluate((one: HTMLImageElement) => one.naturalWidth))
      .toBeGreaterThan(1000);
    await isFine("first");
    // Everything that is needed is on the screen, with no scrolling.
    for (const one of [picture, field, page.getByRole("button", { name: /^Skip/ })])
      await expect(one).toBeInViewport({ ratio: 1 });
    if (width === 390) {
      // As much as the keys of a phone leave.
      await page.setViewportSize({ width, height: 470 });
      await isFine("keys");
      for (const one of [field, page.getByRole("button", { name: /^Skip/ })])
        await expect(one).toBeInViewport({ ratio: 1 });
      expect((await picture.boundingBox())?.height).toBeGreaterThan(100);
      await page.setViewportSize({ width, height });
    }
    const first = await picture.getAttribute("src");
    await page.keyboard.type("They carry the tables out");
    await isFine("typed");
    await page.keyboard.press("Enter");
    await expect(picture).not.toHaveAttribute("src", first ?? "");
    await page.keyboard.type("The hills behind the hall");
    await page.keyboard.press("Enter");
    await expect(page.getByText("3 left", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(field).toBeFocused();
    if (width === 390) {
      await page.setViewportSize({ width, height: 470 });
      await isFine("offered-keys");
      await expect(page.getByRole("button", { name: "Both" })).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width, height });
    }
    await isFine("offered");
    await page.getByRole("button", { name: "Both" }).click();
    await expect(field).toBeFocused();
    await page.getByRole("button", { name: "Date, place, and credit" }).click();
    await isFine("more");
    await page.getByLabel("Date").fill("June 1951");
    await page.keyboard.press("Enter");
    // The people are written, and not the caption, so it is still one of those that are left.
    await expect(page.getByText("3 left", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(page.getByLabel("Date")).toHaveValue("");
    // Another day it goes on here.
    const here = await picture.getAttribute("src");
    await page.goto("/photos");
    await page.getByRole("link", { name: "Write captions" }).click();
    await expect(picture).toHaveAttribute("src", here ?? "");
  });
}
