import type { Browser, Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { addPassword, HALL, HOME, looks, publish, send, wearing, writeNames } from "./sharing";

/** What readers without an account get, against the real server. The author has published it. */

const password = "maple river stone lamp";
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

/** A browser in which nobody has ever signed in, and all that it asks the server for. */
async function visitor(browser: Browser, width: number, height: number) {
  const context = await browser.newContext({ viewport: { width, height } });
  const problems: string[] = [];
  const asked: string[] = [];
  watchFor(context, problems);
  const page = await context.newPage();
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/")) asked.push(pathname);
  });
  return {
    page,
    /** Nobody was asked who they are, and nothing went wrong. */
    leave: async () => {
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.filter((one) => !/^\/api\/(site$|read(\/|$))/.test(one))).toEqual([]);
      expect(problems).toEqual([]);
      await context.close();
    },
  };
}

async function isFine(page: Page, name: string) {
  expect(await overflow(page), name).toBeLessThanOrEqual(0);
  for (const look of [...looks].reverse()) {
    await wearing(page, look);
    expect(await axeViolations(page), `${name}, ${look}`).toEqual([]);
  }
}

async function enter(page: Page, words: string) {
  await page.getByLabel("Guest password").fill(words);
  await page.getByRole("button", { name: "Open" }).click();
}

for (const [width, height] of [
  [320, 700],
  [768, 1024],
  [1280, 800],
] as const)
  test(`the public and a guest read, at ${width}`, async ({ page, browser, setupUrl, stack }) => {
    test.setTimeout(90_000);
    await setUp(page, setupUrl);
    await writeNames(page, stack.database);
    const hall = await publish(page, HALL, null, "guests");
    await publish(page, HALL, HOME, "public");
    await addPassword(page, "Reading group", password);

    const { page: reader, leave } = await visitor(browser, width, height);
    await reader.goto(`${stack.origin}/read`);
    await expect(reader.getByRole("link", { name: "Finding a home" })).toBeVisible();
    await expect(reader.getByText("A rented hall")).toHaveCount(0);
    await isFine(reader, "front page");
    await enter(reader, "not the right words");
    await expect(reader.getByRole("alert")).toContainText("does not open anything here");
    await isFine(reader, "wrong password");

    await reader.goto(`${stack.origin}/read/${hall}`);
    await expect(heading(reader, "This part is for guests")).toBeVisible();
    await isFine(reader, "for guests");
    await enter(reader, password);
    await expect(heading(reader, "A rented hall")).toBeVisible();
    await expect(reader.getByText(/^Bert|Bert had borrowed/)).toBeVisible();
    await isFine(reader, "a part");

    // With the keyboard to a footnote, and back to where it stands
    const note = reader.getByRole("link", { name: "Footnote 2" });
    await note.focus();
    await reader.keyboard.press("Enter");
    const footnote = reader.locator("#part-note-2");
    await expect(footnote).toContainText("The receipt was never found.");
    await expect(footnote).toBeInViewport();
    await reader.keyboard.press("Tab");
    await expect(footnote.getByRole("link", { name: "Back to the text" })).toBeFocused();
    await reader.keyboard.press("Enter");
    await expect(note).toBeInViewport();
    await reader.keyboard.press("Tab");
    // From the number on, and not from the top of the page
    await expect(reader.locator("#part-note-1 a")).toBeFocused();

    await reader.getByRole("button", { name: "Leave" }).click();
    await expect(heading(reader, "This part is for guests")).toBeVisible();
    await expect(reader.getByText("borrowed a piano")).toHaveCount(0);
    await reader.goto(`${stack.origin}/read/nothing-here`);
    await expect(heading(reader, "This page is not here")).toBeVisible();
    await isFine(reader, "not here");
    await leave();
  });

test("a canceled password closes a page that is open, at the next step", async ({
  page,
  browser,
  setupUrl,
  stack,
}) => {
  await setUp(page, setupUrl);
  await writeNames(page, stack.database);
  const hall = await publish(page, HALL, null, "guests");
  await publish(page, HALL, HOME, "public");
  const id = await addPassword(page, "Reading group", password);
  await addPassword(page, "Choir", "cedar boat candle hill");

  const { page: reader, leave } = await visitor(browser, 1280, 800);
  await reader.goto(`${stack.origin}/read/${hall}`);
  await enter(reader, password);
  await expect(heading(reader, "A rented hall")).toBeVisible();
  await reader.getByRole("link", { name: "Finding a home" }).click();
  await expect(heading(reader, "Finding a home")).toBeVisible();
  await expect(reader.getByRole("link", { name: "A rented hall" })).toBeVisible();

  await send(page, `/sharing/passwords/${id}/cancel`, {});
  await reader.getByRole("link", { name: "A rented hall" }).click();
  await expect(heading(reader, "This part is for guests")).toBeVisible();
  await expect(reader.getByRole("button", { name: "Leave" })).toHaveCount(0);
  await expect(reader.locator("body")).not.toContainText(/rented hall|borrowed/);
  await enter(reader, password);
  await expect(reader.getByRole("alert")).toContainText("does not open anything here");
  await enter(reader, "Cedar-Boat Candle hill");
  await expect(heading(reader, "A rented hall")).toBeVisible();
  await leave();
});
