/** Captions typed without waiting, while the server answers late, and as a phone writes them. */

import type { CDPSession, Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { addPhotos, type Details } from "./photos";
import { without } from "./screen";

interface Read {
  id: number;
  revision: number;
  caption: { text: string }[];
}
const wordsOf = async (page: Page, id: number) =>
  ((await (await page.request.get(`/api/photos/${id}`)).json()) as Read).caption
    .map(({ text }) => text)
    .join("");
const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
const field = (page: Page) => page.getByRole("textbox", { name: "Caption" });

/** So long until the server gets a change, and until a photo is read. */
async function slow(page: Page, { put = 0, get = 0, fails }: Record<string, number | undefined>) {
  let left = 1;
  await page.route(/\/api\/photos\/\d+$/, async (route) => {
    const isPut = route.request().method() === "PUT";
    await later(isPut ? put : get);
    if (isPut && route.request().url().endsWith(`/${fails}`) && left > 0) {
      left -= 1;
      await route.fulfill({ status: 422, json: { error: "bad_photo" } });
    } else await route.continue().catch(() => undefined); // the page may be gone by then
  });
}

/** The ids as the way leads through them, the newest first. */
async function begin(page: Page, setupUrl: string, details: Details[], at?: number) {
  await setUp(page, setupUrl);
  const ids = (await addPhotos(page, details)).reverse();
  return {
    ids,
    go: () => page.goto(`/photos/captions${at === undefined ? "" : `?photo=${ids[at]}`}`),
  };
}
const isReady = async (page: Page) => {
  await expect(field(page)).toBeFocused();
  await expect(page.getByRole("button", { name: /^(Skip|Next)/ })).toBeVisible();
};

for (const put of [0, 150, 300, 3000])
  test(`ten captions typed without waiting, each saved in ${put} ms and one not at first`, async ({
    page,
    setupUrl,
    browserName,
  }) => {
    test.skip(browserName !== "chromium" && put !== 0 && put !== 300, without.engine);
    test.setTimeout(120_000);
    const { ids, go } = await begin(
      page,
      setupUrl,
      Array.from({ length: 10 }, () => ({})),
    );
    await slow(page, { put, get: put / 2, fails: ids[4] });
    await go();
    await isReady(page);
    for (const n of ids.keys()) {
      await page.keyboard.type(`Number ${n} at the lake`, { delay: put === 0 ? 0 : 20 });
      await page.keyboard.press("Enter");
    }
    await expect(page.getByText("1 caption is not saved")).toBeVisible({ timeout: 60_000 });
    for (const [n, id] of ids.entries())
      if (n !== 4)
        await expect
          .poll(() => wordsOf(page, id), { timeout: 40_000 })
          .toBe(`Number ${n} at the lake`);
    expect(await wordsOf(page, ids[4] ?? 0)).toBe("");
    // The way to it, where it is as it was typed.
    await page.getByRole("button", { name: "Go to it" }).click();
    await expect(field(page)).toHaveText("Number 4 at the lake");
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => wordsOf(page, ids[4] ?? 0)).toBe("Number 4 at the lake");
    await expect(page.getByText("is not saved")).toHaveCount(0);
  });

test("what is typed while a photo is read stands as it was typed, with what is there before it", async ({
  page,
  setupUrl,
}) => {
  const { ids, go } = await begin(page, setupUrl, [{}, {}]);
  await slow(page, { get: 1200 });
  await go();
  await expect(field(page)).toBeFocused();
  // Written by someone else, which this page does not know yet.
  await later(200);
  const response = await page.request.put(`/api/photos/${ids[0]}`, {
    data: {
      ...{ revision: 1, caption: [{ type: "text", text: "Before. " }], credit: "", taken: null },
      ...{ place_id: null, people: [], permission: "", note: "" },
    },
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(response.ok()).toBe(true);
  await page.keyboard.type("My grandmother at the lake", { delay: 70 });
  await expect(field(page)).toHaveText("Before. My grandmother at the lake");
  await page.keyboard.press("Enter");
  await expect.poll(() => wordsOf(page, ids[0] ?? 0)).toBe("Before. My grandmother at the lake");
});

test("leaving and closing lose nothing that is still on its way", async ({ page, setupUrl }) => {
  const { ids, go } = await begin(page, setupUrl, [{}, {}, {}]);
  await slow(page, { put: 1500 });
  await go();
  await isReady(page);
  for (const words of ["One", "Two"]) {
    await page.keyboard.type(words);
    await page.keyboard.press("Enter");
  }
  await page.getByRole("link", { name: "All photos" }).click();
  await expect(page.getByRole("heading", { name: "Photos", exact: true })).toBeVisible();
  await expect.poll(() => wordsOf(page, ids[1] ?? 0), { timeout: 8_000 }).toBe("Two");
  expect(await wordsOf(page, ids[0] ?? 0)).toBe("One");
  await expect(page.getByText("Not saved yet")).toHaveCount(0);
  // Closed at once, it is there again.
  await page.getByRole("link", { name: "Write captions" }).click();
  await isReady(page);
  await page.keyboard.type("Three");
  await page.keyboard.press("Enter");
  page.on("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await page.goto("/photos");
  const isSaved = (await wordsOf(page, ids[2] ?? 0)) === "Three";
  if (!isSaved) await expect(page.getByRole("link", { name: "Three" })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 700 }, hasTouch: true });
  test.skip(({ browserName }) => browserName !== "chromium", without.devtools);
  /** As a keyboard that guesses words: each stays open until the next one. */
  const compose = async (phone: CDPSession, words: string) => {
    for (let n = 1; n <= words.length; n += 1)
      await phone.send("Input.imeSetComposition", {
        ...{ text: words.slice(0, n), selectionStart: n, selectionEnd: n },
      });
  };

  test("a word that is still being composed goes with its photo", async ({ page, setupUrl }) => {
    const { ids, go } = await begin(page, setupUrl, [{}, {}, {}]);
    await slow(page, { put: 300 });
    await go();
    await isReady(page);
    await page.evaluate(() => {
      // The keys of a phone go when the focus goes to nothing.
      document.addEventListener("focusout", ({ relatedTarget }) => {
        if (relatedTarget === null) document.body.dataset.lost = "yes";
      });
    });
    const phone = await page.context().newCDPSession(page);
    for (const words of ["Grandmother", "Aunt"]) {
      await compose(phone, words);
      await page.getByRole("button", { name: "Save and next" }).tap();
      await expect(field(page)).toHaveText("");
      await expect(field(page)).toBeFocused();
    }
    await compose(phone, "Uncle");
    await phone.send("Input.insertText", { text: "Uncle" });
    await page.keyboard.type(" Bob");
    await expect(field(page)).toHaveText("Uncle Bob");
    expect(await page.evaluate(() => document.body.dataset.lost)).toBeUndefined();
    await page.getByRole("button", { name: "Save and next" }).tap();
    for (const [n, words] of ["Grandmother", "Aunt", "Uncle Bob"].entries())
      await expect.poll(() => wordsOf(page, ids[n] ?? 0)).toBe(words);
  });

  test("an Enter that ends a word goes nowhere", async ({ page, setupUrl }) => {
    const { ids, go } = await begin(page, setupUrl, [{}, {}]);
    await go();
    await isReady(page);
    const phone = await page.context().newCDPSession(page);
    await compose(phone, "湖");
    await phone.send("Input.dispatchKeyEvent", {
      ...{ type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229 },
    });
    await phone.send("Input.insertText", { text: "湖" });
    await later(300);
    await expect(field(page)).toHaveText("湖");
    await page.getByRole("button", { name: "Date, place, and credit" }).click();
    await page.getByLabel("Credit").focus();
    await compose(phone, "写");
    await phone.send("Input.dispatchKeyEvent", {
      ...{ type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229 },
    });
    await phone.send("Input.insertText", { text: "写" });
    await later(300);
    await expect(field(page)).toHaveText("湖");
    expect(await wordsOf(page, ids[0] ?? 0)).toBe("");
    await page.keyboard.press("Enter");
    await expect.poll(() => wordsOf(page, ids[0] ?? 0)).toBe("湖");
  });
});

for (const [status, what] of [
  [500, "and are saved once it can be"],
  [422, "and the way leads back to them"],
] as const)
  test(`words for a photo that cannot be read stay with it, ${what}`, async ({
    page,
    setupUrl,
  }) => {
    test.setTimeout(90_000);
    const { ids, go } = await begin(page, setupUrl, [{}, {}]);
    let isBroken = true;
    let sayTyped = () => {};
    const isTyped = new Promise<void>((resolve) => (sayTyped = resolve));
    await page.route(`**/api/photos/${ids[0]}`, async (route) => {
      // The answer closes the field, so it must not come between two letters.
      await isTyped;
      if (isBroken) await route.fulfill({ status, json: { error: "bad_photo" } });
      else await route.continue();
    });
    await go();
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("For the first");
    await expect(field(page)).toHaveText("For the first");
    sayTyped();
    await expect(page.getByRole("button", { name: "Go on without it" })).toBeVisible();
    await expect(field(page)).toHaveAttribute("aria-readonly", "true");
    await expect(field(page)).toHaveText("For the first");
    await page.getByRole("button", { name: "Go on without it" }).click();
    await expect(page.getByRole("button", { name: /^Skip/ })).toBeVisible();
    await expect(field(page)).toHaveText("");
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("For the second");
    await page.keyboard.press("Enter");
    await expect.poll(() => wordsOf(page, ids[1] ?? 0)).toBe("For the second");
    await expect(page.getByText("1 caption is not saved")).toBeVisible();
    isBroken = false;
    if (status === 422) {
      await page.getByRole("button", { name: "Go to it" }).click();
      await expect(field(page)).toHaveText("For the first");
      await page.getByRole("button", { name: "Save and next" }).click();
    }
    await expect.poll(() => wordsOf(page, ids[0] ?? 0), { timeout: 40_000 }).toBe("For the first");
  });

test("from anywhere on the page Ctrl+Enter and Ctrl+S save and go on", async ({
  page,
  setupUrl,
}) => {
  const { ids, go } = await begin(page, setupUrl, [{}, {}, {}, {}]);
  const people = await addPeople(page);
  await go();
  await isReady(page);
  await page.keyboard.type("One");
  const add = page.getByRole("button", { name: "Add a person" });
  await add.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("combobox").fill("a");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Add another" })).toBeFocused();
  await page.keyboard.press("Control+Enter");
  await expect.poll(() => wordsOf(page, ids[0] ?? 0)).toBe("One");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("Two");
  await page.keyboard.press("Control+s");
  await expect.poll(() => wordsOf(page, ids[1] ?? 0)).toBe("Two");
  await expect(field(page)).toHaveText("");
  expect(people.length).toBeGreaterThan(0);
});

test("what is not saved leaves room for the photo and the button above the keys of a phone", async ({
  page,
  setupUrl,
}) => {
  test.setTimeout(60_000);
  const { ids, go } = await begin(page, setupUrl, [{}, {}, {}]);
  await slow(page, { fails: ids[0] });
  await page.setViewportSize({ width: 390, height: 470 });
  await go();
  await isReady(page);
  await page.keyboard.type("One");
  await page.keyboard.press("Enter");
  await expect(page.getByText("1 caption is not saved")).toBeVisible();
  const picture = page.locator(".captions-photo img");
  const button = page.getByRole("button", { name: /^Skip/ });
  for (const [width, height] of [
    [390, 470],
    [390, 844],
    [820, 1180],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const one of [picture, field(page), button])
      await expect(one).toBeInViewport({ ratio: 1 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    for (const scheme of ["dark", "contrast", "light"]) {
      await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
      expect(await axeViolations(page), `${scheme} at ${width}`).toEqual([]);
      if (process.env.SHOTS_DIR)
        await page.screenshot({
          path: `${process.env.SHOTS_DIR}/unsaved-${scheme}-${width}-${height}.png`,
        });
    }
  }
});
