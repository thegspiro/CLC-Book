import type { Browser, Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { sql } from "./run";
import { addPassword, HALL, HOME, looks, publish, wearing, writeNames } from "./sharing";

/** The author reads what guests wrote, and answers, against the real server. */

const password = "maple river stone lamp";
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string | RegExp) => page.getByRole("link", { name, exact: true });
const card = (page: Page, name: string) => page.getByRole("article", { name, exact: true });
const inCard = (page: Page, name: string, which: string) =>
  card(page, name).getByRole("button", { name: new RegExp(`^${which} ?\\(comment of`) });

/** In every scheme, and as it was chosen at the end. */
async function isFine(page: Page, name: string) {
  expect(await overflow(page), name).toBeLessThanOrEqual(0);
  for (const look of [...looks].reverse()) {
    await wearing(page, look);
    expect(await axeViolations(page), `${name}, ${look}`).toEqual([]);
  }
  const small = await page
    .locator(":is(main, dialog) :is(.guest-comments, .share-head) :is(button, a)")
    .evaluateAll((all) =>
      all.flatMap((one) => {
        const { height } = one.getBoundingClientRect();
        return one.checkVisibility() && height < 43.5 ? [one.textContent] : [];
      }),
    );
  expect(small, `${name}: too small for a finger`).toEqual([]);
}

/** Someone with the password, who sends what the page for readers sends. */
async function guest(browser: Browser, origin: string, slug: string) {
  const context = await browser.newContext({ baseURL: origin });
  const headers = { Origin: origin };
  const entered = await context.request.post("/api/read/enter", { data: { password }, headers });
  expect(entered.ok()).toBe(true);
  const comments = `/api/read/${slug}/comments`;
  return {
    write: async (name: string, said: string, words = "", before = "", after = "") => {
      const about = { words, before, after, place: words === "" ? null : 0 };
      const data = { key: crypto.randomUUID(), name, said, ...about };
      const answer = await context.request.post(comments, { data, headers });
      expect(answer.ok(), await answer.text()).toBe(true);
    },
    reads: async () => (await context.request.get(comments)).text(),
    leave: () => context.close(),
  };
}

for (const [width, height] of [
  [320, 700],
  [1280, 800],
] as const)
  test(`the author answers, deals with, and deletes comments, at ${width}`, async ({
    page,
    browser,
    setupUrl,
    stack,
  }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await writeNames(page, stack.database);
    await page.setViewportSize({ width, height });
    const slug = await publish(page, HALL, null, "guests");
    const home = await publish(page, HALL, HOME, "guests");
    await page.goto("/sharing");
    await expect(page.getByText(/^Published/)).toHaveCount(2);
    await expect(page.getByText(/comment/i)).toHaveCount(0);
    await addPassword(page, "Reading group", password);

    const ann = await guest(browser, stack.origin, slug);
    await ann.write("Ann Lee", "Was it in tune?\nI was there too.", "Bert had borrowed", "hall. ");
    await ann.write("Ann Lee", "I liked all of it.");
    const ben = await guest(browser, stack.origin, home);
    await ben.write("Ben Ode", "Which were the others?", "four houses", "looked at ", ", and");
    await ben.write("B".repeat(80), `${"long".repeat(200)} <b>words</b>`, "fifth", "the ", ".");

    await page.reload();
    await expect(link(page, "4 comments wait for you")).toBeVisible();
    await isFine(page, "sharing");
    await link(page, "2 comments wait on Finding a home").click();
    await expect(page.getByRole("heading", { name: "Comments", exact: true })).toBeFocused();
    await expect(page.getByRole("article")).toHaveCount(2);
    await link(page, "All comments").click();
    await expect(page.getByRole("article")).toHaveCount(4);
    await expect(page.getByText("<b>words</b>")).toBeVisible();
    await isFine(page, "list");

    // The connection is lost, and what was typed is not.
    const first = card(page, "Ann Lee").filter({ hasText: "Was it in tune?" });
    await first.getByRole("button", { name: /^Reply/ }).click();
    const field = page.getByLabel("Your reply", { exact: true });
    await expect(field).toBeFocused();
    await field.fill("Nearly.\nIt took an hour.");
    const replies = "**/api/sharing/comments/*/replies";
    await page.route(replies, (route) => route.abort());
    await button(page, "Send").click();
    await expect(first.getByRole("alert")).toContainText("No answer came");
    await expect(field).toHaveValue("Nearly.\nIt took an hour.");
    await isFine(page, "not sent");
    await page.unroute(replies);
    await page.reload();
    await expect(field).toHaveValue("Nearly.\nIt took an hour.");
    await button(page, "Send").click();
    await expect(first.getByText(/^You replied/)).toHaveCount(1);
    await expect(first.getByRole("button", { name: /^Reply/ })).toBeFocused();
    await isFine(page, "replied");
    expect(await ann.reads()).toContain("It took an hour.");

    await inCard(page, "B".repeat(80), "Delete").click();
    await expect(button(page, "Keep it")).toBeFocused();
    await isFine(page, "delete?");
    await button(page, "Delete").click();
    await expect(page.getByRole("article")).toHaveCount(3);
    expect(await ben.reads()).not.toContain("longlong");
    await card(page, "Ann Lee")
      .filter({ hasText: "I liked" })
      .getByRole("button", { name: /^Dealt with/ })
      .click();
    await expect(page.getByRole("article")).toHaveCount(2);
    await expect(page.locator("article h3:focus")).toHaveCount(1);
    await button(page, "1 comment dealt with").click();
    await expect(page.getByRole("article")).toHaveCount(3);
    await isFine(page, "with those dealt with");

    // Beside the chapter, whose text has changed since
    await sql(
      `USE ${stack.database}; UPDATE pieces SET text = JSON_SET(text, '$.content[3].content[0].text', 'In fall they moved.'), revision = revision + 1 WHERE id = ${HALL};`,
    );
    let asked = 0;
    page.on("request", (request) => {
      if (request.url().includes("/sharing/comments?piece_id=")) asked += 1;
    });
    await page.goto(`/write/${HALL}`);
    const text = page.getByRole("textbox", { name: /^Text of/ });
    await expect(text).toBeVisible();
    const show = async () => {
      if (width < 768) await page.getByRole("button", { name: /^Details/ }).click();
    };
    await show();
    const beside = page.getByRole("region", { name: "2 comments from guests" });
    await expect(beside).toBeVisible();
    await isFine(page, "beside the chapter");
    await beside.getByRole("button", { name: /four houses/ }).click();
    await expect(beside.getByText(/^These words were not found in the chapter/)).toBeVisible();
    await beside.getByRole("button", { name: /Bert had borrowed/ }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(text.locator(".found").first()).toBeInViewport();
    expect((await text.locator(".found").allTextContents()).join("")).toBe("Tom had borrowed");
    await show();
    await isFine(page, "words found");
    await inCard(page, "Ben Ode", "Dealt with").click();
    await expect(page.getByRole("region", { name: "1 comment from guests" })).toBeVisible();
    await inCard(page, "Ann Lee", "Dealt with").click();
    await expect(page.getByRole("article")).toHaveCount(0);
    expect(asked).toBe(1);

    await page.goto("/sharing");
    await expect(link(page, "Comments that are dealt with")).toBeVisible();
    await ann.leave();
    await ben.leave();
  });
