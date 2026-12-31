import type { Page } from "@playwright/test";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { addPhotos, drawn, type Details } from "./photos";
import { without } from "./screen";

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

  test(`many photos filled in at once, at ${width}`, async ({ page, setupUrl }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const isFine = looking(page, width, "many-");
    const people = await addPeople(page);
    await addPhotos(
      page,
      some.map((one, n) => (n === 2 ? { people: people.slice(0, 2), credit: "Ann Example" } : one)),
    );
    await page.goto("/photos");
    await page.getByRole("button", { name: "Select" }).click();
    const boxes = page.getByRole("checkbox");
    await expect(boxes).toHaveCount(some.length);
    await boxes.nth(1).click();
    await boxes.nth(4).click({ modifiers: ["Shift"] });
    await expect(page.getByText("4 photos chosen")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await isFine("chosen");
    await page.getByRole("button", { name: `Select all ${some.length}` }).click();
    await page.getByRole("button", { name: "Fill in" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Credit").fill("The archive of the hall");
    await isFine("form");
    await dialog.getByRole("button", { name: `Save for ${some.length} photos` }).click();
    await expect(page.getByText(`${some.length} photos were filled in.`)).toBeVisible();
    await isFine("done");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText(`${some.length} photos are as they were before.`)).toBeVisible();
    await page.getByLabel("Find a photo").fill("Ann Example");
    await expect(page.getByText(`1 of ${some.length} photos`)).toBeVisible();
  });
}

test("two thousand photos are there within a second on a slow phone", async ({
  page,
  setupUrl,
  browserName,
}) => {
  test.skip(browserName !== "chromium", without.speed);
  await setUp(page, setupUrl);
  await page.setViewportSize({ width: 390, height: 844 });
  const [id] = await addPhotos(page, [{}]);
  const { photos } = (await (await page.request.get("/api/photos")).json()) as {
    photos: { id: number; file_name: string }[];
  };
  const [one] = photos;
  await page.route("**/api/photos", (route) =>
    route.fulfill({
      json: {
        photos: Array.from({ length: 2000 }, (_, n) => ({
          ...one,
          ...{ id: 5000 - n, file_name: `scan-${n}.png` },
          words: n % 3 === 0 ? `Somebody at the pier, number ${n}` : "",
        })),
      },
    }),
  );
  let asked = 0;
  const picture = await page.request.get(`/api/photos/${id}/file/small`);
  const body = await picture.body();
  await page.route("**/api/photos/*/file/small?*", async (route) => {
    asked += 1;
    await route.fulfill({ body, contentType: "image/jpeg" });
  });
  const phone = await page.context().newCDPSession(page);
  await phone.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  // From another page of the app, as the library is opened.
  await page.goto("/people");
  await expect(page.locator("h1")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const took = await page.evaluate(async () => {
    const began = performance.now();
    document.querySelector<HTMLElement>('a[href="/photos"]')?.click();
    while (document.querySelector(".photo-wall img") === null)
      await new Promise((done) => requestAnimationFrame(done));
    return performance.now() - began;
  });
  expect(took).toBeLessThan(1000);
  await expect(page.locator(".photo-wall > li")).toHaveCount(2000);
  await page.waitForTimeout(500);
  // Only those near the screen are asked for.
  expect(asked).toBeLessThan(80);
});

for (const [width, height] of sizes)
  test(`a photo gets a better file, and its first one again, at ${width}`, async ({
    page,
    setupUrl,
  }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const isFine = looking(page, width, "file-");
    const [id = 0] = await addPhotos(page, some.slice(0, 2));
    await page.goto(`/photos/${id}`);
    const part = page.getByRole("region", { name: "The file" });
    const picture = page.locator(".photo-large img");
    await expect(picture).toBeVisible();
    const first = await picture.getAttribute("src");
    await part.getByRole("button", { name: "Use another file for this photo" }).click();
    const dialog = page.getByRole("dialog");
    await isFine("send");
    const better = { name: "better.png", mimeType: "image/png", buffer: drawn(9, 1500, 1000) };
    await dialog.locator("input[type=file]").setInputFiles([better]);
    const pair = dialog.locator(".photo-pair img");
    const areThere = () =>
      expect
        .poll(() =>
          pair.evaluateAll(
            (all) => all.filter((one) => (one as HTMLImageElement).naturalWidth > 0).length,
          ),
        )
        .toBe(2);
    await expect(dialog.getByText("1,500 by 1,000 pixels")).toBeVisible({ timeout: 20_000 });
    await areThere();
    await isFine("compare");
    await dialog.getByRole("button", { name: "Use this file" }).click();
    await expect(part.getByText("1,500 by 1,000 pixels")).toBeVisible({ timeout: 20_000 });
    await expect(picture).not.toHaveAttribute("src", first ?? "");
    await expect
      .poll(() => picture.evaluate((one: HTMLImageElement) => one.naturalWidth))
      .toBe(1500);
    await part.getByRole("list").scrollIntoViewIfNeeded();
    await isFine("before");
    await part.getByRole("button", { name: /^Use again/ }).click();
    await expect(dialog.getByText(/^The other file is smaller/)).toBeVisible({ timeout: 20_000 });
    await dialog.getByRole("button", { name: "Use this file" }).click();
    await expect(picture).toHaveAttribute("src", first ?? "");
    await expect
      .poll(() => picture.evaluate((one: HTMLImageElement) => one.naturalWidth))
      .toBe(480);
    // One that is cut off changes nothing, and one that is worse says so.
    await part.getByRole("button", { name: "Use another file for this photo" }).click();
    const torn = { ...better, name: "torn.png", buffer: drawn(9, 1500, 1000).subarray(0, 300) };
    await dialog.locator("input[type=file]").setInputFiles([torn]);
    await expect(dialog.getByText(/^Its file is damaged/)).toBeVisible({ timeout: 20_000 });
    await isFine("torn");
    await dialog.getByRole("button", { name: "Choose another file" }).click();
    const tiny = { ...better, name: "tiny.png", buffer: drawn(9, 90, 140) };
    await dialog.locator("input[type=file]").setInputFiles([tiny]);
    await expect(dialog.getByText(/^The other file has another shape/)).toBeVisible({
      timeout: 20_000,
    });
    await areThere();
    await isFine("worse");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(picture).toHaveAttribute("src", first ?? "");
    // The better one is a photo of its own.
    await part.getByRole("button", { name: "Use another file for this photo" }).click();
    await dialog.getByRole("button", { name: "Choose one of your photos" }).click();
    await dialog.locator("[data-photo]").first().click();
    await expect(dialog.getByText(/another of your photos/)).toBeVisible({ timeout: 20_000 });
    await areThere();
    await isFine("another");
    await dialog.getByRole("button", { name: "Use this file" }).click();
    await expect(dialog).toBeHidden();
    await expect(part.getByText("the photo that has the other file is put back")).toBeVisible();
    await page.goto("/photos");
    await expect(page.locator("[data-photo]")).toHaveCount(1);
  });

for (const [width, height] of sizes)
  test(`the photos of a person are on their page, at ${width}`, async ({ page, setupUrl }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const isFine = looking(page, width, "person-");
    const [thomas = 0, , zoe = 0, hill = 0] = await addPeople(page);
    const with3 = some.map((one, at) => ({ ...one, people: at < 3 ? [zoe] : [] }));
    await addPhotos(page, with3);
    await page.goto(`/people/${thomas}`);
    const part = page.getByRole("region", { name: "Photos", exact: true });
    await expect(part.getByText("There is no photo of them yet.")).toBeVisible();
    await part.getByRole("button", { name: "Add photos of this person" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox").first().click();
    await dialog.getByRole("checkbox").nth(4).click();
    // One that is sent from here is chosen as it arrives.
    const sent = { name: "new.png", mimeType: "image/png", buffer: drawn(77) };
    await dialog.locator("input[type=file]").setInputFiles([sent]);
    await expect(dialog.getByText("3 photos chosen")).toBeVisible();
    await expect(dialog.locator(".photo-wall img").first()).toBeVisible();
    await isFine("choose");
    await dialog.getByRole("button", { name: "Add 3 photos" }).click();
    await expect(part.getByText("3 photos were added.")).toBeVisible();
    await expect(part.getByRole("link")).toHaveCount(3);
    await part.getByRole("link").last().scrollIntoViewIfNeeded();
    await page.waitForLoadState("networkidle");
    await isFine("photos");
    await part.getByRole("link").first().click();
    await expect(page.getByRole("heading", { level: 1, name: "new.png" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Next" })).toBeVisible();
    await page.goBack();
    // What comes in above the button moves it, and a press is lost when that is in its middle.
    await expect(part.getByRole("link")).toHaveCount(3);
    await expect(page.getByText(/^Looking (for|in) /)).toHaveCount(0);
    await part.getByRole("button", { name: "Add photos of this person" }).click();
    await dialog.getByRole("checkbox").first().click();
    await dialog.getByRole("button", { name: "Add 1 photo" }).click();
    await part.getByRole("button", { name: "Undo" }).click();
    await expect(part.getByRole("link")).toHaveCount(3);
    await page.goto(`/people/${hill}`);
    await expect(part.getByText("There is no photo of it yet.")).toBeVisible();
  });

for (const [width, height] of sizes)
  test(`photos from a folder on the server, at ${width}`, async ({
    page,
    setupUrl,
    stack,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", without.engine);
    test.setTimeout(240_000);
    const incoming = join(stack.data, "incoming");
    await rm(incoming, { recursive: true, force: true });
    const isFine = looking(page, width, "folder-");
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    await page.getByRole("link", { name: "Photos" }).click();
    const open = page.getByRole("button", { name: "From the server" });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Photos from the server" });
    await expect(dialog.getByText("There are no photos in the folder yet.")).toBeVisible();
    await isFine("none");

    const lay = async (name: string, content: Buffer) => {
      await writeFile(join(incoming, name), content);
      await utimes(join(incoming, name), 1_000_000_000, 1_000_000_000);
    };
    await mkdir(join(incoming, "Summer 1951"));
    for (let n = 0; n < 9; n += 1) await lay(`Summer 1951/scan ${n}.png`, drawn(n));
    await lay("Summer 1951/letter.jpg", Buffer.from("Not a photo."));
    await lay("list.txt", Buffer.from("Not a photo either."));
    await dialog.getByRole("button", { name: "Look again" }).click();
    await expect(dialog.getByText(/10 photos are in the folder/)).toBeVisible();
    await isFine("some");
    // While nobody does the work.
    await stack.stopWorker();
    await dialog.getByRole("button", { name: "Take them in" }).click();
    const line = page.getByRole("region", { name: "Photos from the server" });
    await expect(line.getByText(/Counting the photos/)).toBeVisible();
    await isFine("begun");
    stack.startWorker();
    await expect(line.getByText("9 photos were taken in. 1 could not be taken in.")).toBeVisible({
      timeout: 30_000,
    });
    await line.getByRole("button", { name: "Show the list" }).click();
    await expect(line.getByText("Summer 1951/letter.jpg")).toBeVisible();
    await expect(page.getByText("9 photos", { exact: true })).toBeVisible();
    await expect(page.locator(".photo-wall img")).toHaveCount(9, { timeout: 40_000 });
    await page.waitForLoadState("networkidle");
    await isFine("ended");
    await open.click();
    await expect(dialog.getByText(/The last time, 9 photos were taken in/)).toBeVisible();
    await isFine("afterwards");

    // A copy that was broken off, and then the whole file.
    const takeIn = async (name: string, content: Buffer) => {
      await lay(name, content);
      await dialog.getByRole("button", { name: "Look again" }).click();
      await expect(dialog.getByText(/2 of them are not in the library yet/)).toBeVisible();
      await dialog.getByRole("button", { name: "Take them in" }).click();
      await expect(line.getByText(/^1 photo was taken in/)).toBeVisible({ timeout: 30_000 });
    };
    const whole = drawn(30);
    await takeIn("pier.png", whole.subarray(0, Math.round(whole.length / 2)));
    await expect(line.getByText(/1 file ends too early/)).toBeVisible();
    await expect(line.getByText(/copy it into the folder again/)).toBeVisible();
    await expect(page.getByText(/Its file is damaged/)).toBeVisible({ timeout: 40_000 });
    await isFine("early");
    await line.getByRole("button", { name: "Close" }).click();
    await open.click();
    await takeIn("pier.png", whole);
    await expect(line.getByText(/is whole now/)).toBeVisible();
    await expect(page.locator(".photo-wall img")).toHaveCount(10, { timeout: 40_000 });
    await isFine("whole");
    await line.getByRole("button", { name: "Remove the damaged one" }).click();
    await expect(page.getByText("The damaged photo was removed.")).toBeVisible();
    await expect(line.getByText(/is whole now/)).toBeHidden();
    await expect(page.getByText(/Its file is damaged/)).toBeHidden();
    await open.click();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(open).toBeFocused();
  });
