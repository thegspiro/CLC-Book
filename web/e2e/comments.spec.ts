import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { sql } from "./run";
import { addPassword, HALL, looks, publish, send, wearing, writeNames } from "./sharing";

/** Guests comment on words of a part, against the real server. */

const password = "maple river stone lamp";
const other = "cedar boat candle hill";
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const bar = (page: Page) => page.locator(".comment-bar");
const said = (page: Page) => page.getByLabel("Your comment", { exact: true });
const form = (page: Page) => page.getByRole("form", { name: "Write a comment" });
const list = (page: Page) => page.getByRole("region", { name: "Your comments" });

/** A browser of a guest, who is in and looks at the part. */
async function guest(browser: Browser, address: string, options: BrowserContextOptions) {
  const context = await browser.newContext(options);
  const problems: string[] = [];
  watchFor(context, problems);
  const page = await context.newPage();
  await page.goto(address);
  await enter(page, password);
  await expect(heading(page, "A rented hall")).toBeVisible();
  return {
    page,
    leave: async () => {
      expect(problems).toEqual([]);
      await context.close();
    },
  };
}

async function enter(page: Page, words: string) {
  await page.getByLabel("Guest password").fill(words);
  await button(page, "Open").click();
}

async function isFine(page: Page, name: string) {
  expect(await overflow(page), name).toBeLessThanOrEqual(0);
  for (const look of [...looks].reverse()) {
    await wearing(page, look);
    expect(await axeViolations(page), `${name}, ${look}`).toEqual([]);
  }
}

/** Selects the last of these words in the text, which stand in one run of it. */
const select = (page: Page, words: string) =>
  page.locator(".reader-text").evaluate((root, some) => {
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: [Node, number] | undefined;
    while (nodes.nextNode()) {
      const { currentNode: node } = nodes;
      if (node.parentElement?.closest(".reader-notes")) break;
      const at = node.textContent?.lastIndexOf(some) ?? -1;
      if (at >= 0) last = [node, at];
    }
    if (last === undefined) throw new Error(`no ${some}`);
    const [node, at] = last;
    node.parentElement?.scrollIntoView({ block: "end" }); // where the bar comes
    document.getSelection()?.setBaseAndExtent(node, at, node, at + some.length);
  }, words);

/** The same with the mouse. The bar comes once its button is up. */
async function drag(page: Page, words: string) {
  await select(page, words);
  const { left, right, y } = await page.evaluate(() => {
    const box = document.getSelection()?.getRangeAt(0).getBoundingClientRect() ?? new DOMRect();
    document.getSelection()?.removeAllRanges();
    return { left: box.left, right: box.right, y: box.top + box.height / 2 };
  });
  await expect(bar(page).getByRole("button", { name: /these words$/ })).toHaveCount(0);
  await page.mouse.move(left + 1, y);
  await page.mouse.down();
  await page.mouse.move(right - 1, y, { steps: 4 });
  await page.waitForTimeout(400);
  await expect(bar(page).getByRole("button", { name: /these words$/ })).toHaveCount(0);
  await page.mouse.up();
}

/** Where the bottom of the selection is, and the top of the bar. */
const edges = (page: Page) =>
  page.evaluate(() => ({
    selection: document.getSelection()?.getRangeAt(0).getBoundingClientRect().bottom ?? 0,
    bar: document.querySelector(".comment-bar")?.getBoundingClientRect().top ?? 0,
  }));

/** Writes something before the last paragraph and changes that one, then publishes. */
async function publishAgain(page: Page, database: string, last: string) {
  await sql(
    `USE ${database}; UPDATE pieces SET text = JSON_SET(text, '$.content[1].content[0].text', 'After the summer, nobody asked in the hall who had paid for it. 🌧', '$.content[3].content[0].text', '${last}'), revision = revision + 1 WHERE id = ${HALL};`,
  );
  await publish(page, HALL, null, "guests");
}

interface Listed {
  comments: { id: number; words: string; said: string; place: number | null; is_gone: boolean }[];
}
const comments = async (page: Page) =>
  ((await (await page.request.get("/api/sharing/comments")).json()) as Listed).comments;

for (const [width, height] of [
  [320, 700],
  [768, 1024],
  [1280, 800],
] as const)
  test(`a guest comments and reads the reply, at ${width}`, async ({
    page,
    browser,
    setupUrl,
    stack,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, setupUrl);
    await writeNames(page, stack.database);
    const slug = await publish(page, HALL, null, "guests");
    await addPassword(page, "Reading group", password);
    const address = `${stack.origin}/read/${slug}`;
    const { page: reader, leave } = await guest(browser, address, { viewport: { width, height } });

    await expect(button(reader, "Comment on the whole page")).toBeVisible();
    await select(reader, "the");
    const choose = button(reader, "Comment on these words");
    await expect(choose).toBeVisible();
    await expect(heading(reader, "A rented hall")).toBeFocused(); // as when the page opened
    const { selection, bar: top } = await edges(reader);
    expect(selection).toBeLessThanOrEqual(top);
    expect((await choose.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await isFine(reader, "bar");
    // With the keyboard, and the words stay selected on the way
    await reader.keyboard.press("Tab");
    await expect(choose).toBeFocused();
    expect(await reader.evaluate(() => document.getSelection()?.toString())).toBe("the");
    await reader.keyboard.press("Enter");
    await expect(said(reader)).toBeFocused();
    await expect(form(reader).locator("blockquote")).toHaveText("the");
    await isFine(reader, "form");
    await button(reader, "Send").click();
    await expect(form(reader).getByText("Type your comment first.")).toBeVisible();
    await isFine(reader, "faults");

    await said(reader).fill("The fifth of what?\nHouses?");
    await reader.getByLabel("Your name").fill("Ann Lee");
    await button(reader, "Send").click();
    const own = button(reader, /^Your comment on “the”/);
    await expect(own).toBeFocused();
    await expect(own).toBeInViewport();
    await expect(bar(reader).getByRole("status")).toHaveText("Your comment was sent.");
    await expect(reader.locator("mark")).toHaveText("the");
    await expect(reader.locator("p:has(mark)")).toHaveText(/took the\s*fifth\.$/);
    await isFine(reader, "sent");

    await button(reader, "Comment on the whole page").click();
    await expect(reader.getByLabel("Your name")).toHaveValue("Ann Lee");
    await said(reader).fill("I liked it.");
    await button(reader, "Send").click();
    await expect(list(reader).getByRole("listitem")).toHaveCount(2);
    await expect(button(reader, "Comment on the whole page")).toBeFocused();

    const [first] = (await comments(page)).filter((one) => one.words === "the");
    if (first === undefined) throw new Error("it did not arrive");
    expect(first.said).toBe("The fifth of what?\nHouses?");
    const reply = { key: crypto.randomUUID(), said: "Yes, houses." };
    await send(page, `/sharing/comments/${first.id}/replies`, reply);
    await reader.reload();
    await button(reader, "Your comment on “the”, with a reply").click();
    const sheet = reader.getByRole("dialog", { name: "Your comment" });
    await expect(sheet.getByRole("heading", { name: "The author replied" })).toBeVisible();
    await expect(sheet.getByText("Yes, houses.")).toBeVisible();
    await isFine(reader, "reply");
    await reader.keyboard.press("Escape");
    await expect(own).toBeFocused();
    await list(reader).scrollIntoViewIfNeeded();
    await isFine(reader, "list");
    await leave();

    // Whoever is signed in, and has no password, only reads.
    await page.goto(address);
    await expect(heading(page, "A rented hall")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await select(page, "the");
    await page.waitForTimeout(400);
    await expect(page.getByText(/comment/i)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  });

test("the part is published again while a guest writes", async ({
  page,
  browser,
  setupUrl,
  stack,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await writeNames(page, stack.database);
  const slug = await publish(page, HALL, null, "guests");
  await addPassword(page, "Reading group", password);
  const viewport = { width: 1280, height: 800 };
  const { page: reader, leave } = await guest(browser, `${stack.origin}/read/${slug}`, {
    viewport,
  });
  await expect(button(reader, "Comment on the whole page")).toBeVisible();

  // The words are still there, further down, and there are more like them before.
  await select(reader, "the");
  await button(reader, "Comment on these words").click();
  await said(reader).fill("Which one?");
  await reader.getByLabel("Your name").fill("Ann");
  await publishAgain(page, stack.database, "In spring they moved, and took the fifth of the four.");
  await button(reader, "Send").click();
  await expect(reader.getByText("After the summer")).toBeVisible();
  const own = button(reader, "Your comment on “the”");
  await expect(own).toBeVisible();
  await expect(reader.locator("mark")).toHaveCount(1);
  await expect(reader.locator("p:has(mark)")).toHaveText(/took the\s*fifth of the four\.$/);
  expect(
    await reader
      .locator("mark")
      .evaluate((mark) => mark.nextElementSibling?.nextSibling?.textContent),
  ).toBe(" fifth of the four.");

  // These are gone.
  await select(reader, "of the four");
  await button(reader, "Comment on these words").click();
  await said(reader).fill("Four or five?");
  await publishAgain(page, stack.database, "In spring they moved, and took the fifth.");
  await button(reader, "Send").click();
  await expect(form(reader).getByRole("alert")).toContainText("no longer in the text");
  await expect(form(reader).locator("blockquote")).toHaveText("of the four");
  await expect(said(reader)).toHaveValue("Four or five?");
  await isFine(reader, "gone");
  await drag(reader, "fifth");
  await button(reader, "Use these words").click();
  await expect(said(reader)).toHaveValue("Four or five?");
  await expect(form(reader).locator("blockquote")).toHaveText("fifth");
  await expect(form(reader).getByRole("alert")).toHaveCount(0);
  await button(reader, "Send").click();
  await expect(button(reader, "Your comment on “fifth”")).toBeFocused();

  // A comment that was sent stays, also once its words are gone.
  await publishAgain(page, stack.database, "In spring they moved.");
  await reader.reload();
  await expect(list(reader).getByText("These words are no longer in the text.")).toHaveCount(2);
  await expect(reader.locator("mark")).toHaveCount(0);
  expect((await comments(page)).map((one) => [one.said, one.is_gone])).toEqual([
    ["Which one?", true],
    ["Four or five?", true],
  ]);
  await leave();
});

test("a password is canceled while a guest writes, and nothing is lost", async ({
  page,
  browser,
  setupUrl,
  stack,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await writeNames(page, stack.database);
  const slug = await publish(page, HALL, null, "guests");
  const id = await addPassword(page, "Reading group", password);
  await addPassword(page, "Choir", other);
  const viewport = { width: 320, height: 700 };
  const { page: reader, leave } = await guest(browser, `${stack.origin}/read/${slug}`, {
    viewport,
  });
  await expect(button(reader, "Comment on the whole page")).toBeVisible();
  await select(reader, "fifth");
  await button(reader, "Comment on these words").click();
  await said(reader).fill("I was in the middle of this.");
  await reader.getByLabel("Your name").fill("Ann");
  await send(page, `/sharing/passwords/${id}/cancel`, {});
  await button(reader, "Send").click();
  await expect(heading(reader, "This part is for guests")).toBeVisible();
  await expect(reader.locator("body")).not.toContainText(/fifth|middle of this/);
  await reader.reload();
  await enter(reader, other);
  await expect(heading(reader, "A rented hall")).toBeVisible();
  await expect(bar(reader)).toContainText("Your comment is not sent yet.");
  await isFine(reader, "not sent yet");
  await button(reader, "Go on writing").click();
  await expect(said(reader)).toHaveValue("I was in the middle of this.");
  await expect(reader.getByLabel("Your name")).toHaveValue("Ann");
  await expect(form(reader).locator("blockquote")).toHaveText("fifth");
  await button(reader, "Send").click();
  await expect(button(reader, "Your comment on “fifth”")).toBeFocused();
  expect(await comments(page)).toHaveLength(1);
  await leave();
});

test("with a finger, on a phone, and after an answer that was lost", async ({
  page,
  browser,
  setupUrl,
  stack,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await writeNames(page, stack.database);
  const slug = await publish(page, HALL, null, "guests");
  await addPassword(page, "Reading group", password);
  const { page: reader, leave } = await guest(browser, `${stack.origin}/read/${slug}`, {
    ...{ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } },
  });
  await expect(button(reader, "Comment on the whole page")).toBeVisible();
  await select(reader, "tuning it");
  const choose = button(reader, "Comment on these words");
  await expect(choose).toBeVisible();
  // A phone may end the selection as the finger comes down.
  await reader.evaluate(() => {
    window.addEventListener("touchstart", () => document.getSelection()?.removeAllRanges(), {
      once: true,
    });
  });
  await choose.tap();
  await expect(form(reader).locator("blockquote")).toHaveText("tuning it");
  await said(reader).fill("With a fork?");
  await reader.getByLabel("Your name").fill("Ben");

  // It arrives, but the answer and the cookie that comes with it do not.
  const isPost = "**/api/read/*/comments";
  await reader.route(isPost, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const request = route.request();
    await page.request.fetch(request.url(), {
      method: "POST",
      data: request.postData() ?? "",
      headers: {
        "Content-Type": "application/json",
        Origin: stack.origin,
        Cookie: (await reader.context().cookies())
          .map((one) => `${one.name}=${one.value}`)
          .join("; "),
      },
    });
    return route.abort();
  });
  await button(reader, "Send").tap();
  await expect(form(reader).getByRole("alert")).toContainText("does not arrive twice");
  expect(await comments(page)).toHaveLength(1);
  await reader.unroute(isPost);
  await button(reader, "Send").tap();
  const own = button(reader, "Your comment on “tuning it”");
  await expect(own).toBeFocused();
  expect(await comments(page)).toHaveLength(1);

  // The number of the footnote is beside the button, and each has room of its own.
  const box = await own.boundingBox();
  if (box === null) throw new Error("no button");
  expect(box.width).toBeGreaterThanOrEqual(44);
  const isOwn = await own.evaluate((one) => {
    const { left, right, top, bottom } = one.getBoundingClientRect();
    const middle = (top + bottom) / 2;
    return [left + 2, right - 2].every((x) =>
      [middle - 20, middle + 20].every(
        (y) => document.elementFromPoint(x, y)?.closest("button") === one,
      ),
    );
  });
  expect(isOwn).toBe(true);
  await own.tap();
  await expect(reader.getByRole("dialog").getByText("With a fork?")).toBeVisible();
  await button(reader, "Close").last().tap();
  expect(await overflow(reader)).toBeLessThanOrEqual(0);
  await leave();
});

test("a key that was used, another tab, and a guest who leaves", async ({
  page,
  browser,
  setupUrl,
  stack,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await writeNames(page, stack.database);
  const slug = await publish(page, HALL, null, "guests");
  await addPassword(page, "Reading group", password);
  const address = `${stack.origin}/read/${slug}`;
  const viewport = { width: 320, height: 700 };
  const { page: reader, leave } = await guest(browser, address, { viewport });
  await button(reader, "Comment on the whole page").click();
  await said(reader).fill("The same in both.");
  await reader.getByLabel("Your name").fill("Ann");

  // Another tab opens the same draft, and sends it with other words.
  const tab = await reader.context().newPage();
  await tab.goto(address);
  await button(tab, "Go on writing").click();
  await said(tab).fill("The same in both, and more.");
  await button(reader, "Send").click();
  await expect(bar(reader)).toContainText("Your comment was sent.");
  await button(tab, "Send").click();
  await expect(bar(tab)).toContainText("Your comment was sent.");
  expect((await comments(page)).map((one) => one.said).sort()).toEqual([
    "The same in both, and more.",
    "The same in both.",
  ]);

  // The next guest on this device finds nothing of this one.
  await reader.reload();
  await expect(list(reader).getByRole("listitem")).toHaveCount(2);
  await button(reader, "Comment on the whole page").click();
  await said(reader).fill("Half of it");
  await button(reader, "Leave").click();
  const dialog = reader.getByRole("dialog");
  await expect(dialog).toContainText("Your comment is not sent yet, and this device");
  await expect(dialog.getByRole("button", { name: "Stay" })).toBeFocused();
  await isFine(reader, "leave");
  await dialog.getByRole("button", { name: "Leave" }).click();
  for (const one of [reader, tab]) {
    await expect(heading(one, "This part is for guests")).toBeVisible();
    await expect(one.locator("body")).not.toContainText(/comment|same in both|Half|Ann/i);
  }
  await enter(reader, password);
  await button(reader, "Comment on the whole page").click();
  await expect(said(reader)).toHaveValue("");
  await expect(reader.getByLabel("Your name")).toHaveValue("");
  await expect(list(reader)).toHaveCount(0);
  await leave();
});

test("the part becomes public while a guest writes, in a browser that keeps nothing", async ({
  page,
  browser,
  setupUrl,
  stack,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await writeNames(page, stack.database);
  const slug = await publish(page, HALL, null, "guests");
  await addPassword(page, "Reading group", password);
  const viewport = { width: 320, height: 700 };
  const { page: reader, leave } = await guest(browser, `${stack.origin}/read/${slug}`, {
    viewport,
  });
  await reader.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await expect(button(reader, "Comment on the whole page")).toBeVisible();
  await select(reader, "looked at four houses");
  await button(reader, "Comment on these words").click();
  await said(reader).fill("I was not done yet.");
  await reader.getByLabel("Your name").fill("Ann");
  await expect(form(reader)).toContainText("This browser cannot keep your comment.");
  await isFine(reader, "not kept");

  await sql(
    `USE ${stack.database}; UPDATE pieces SET text = JSON_SET(text, '$.content[3].content[0].text', 'In spring they moved.'), revision = revision + 1 WHERE id = ${HALL};`,
  );
  await publish(page, HALL, null, "guests");
  await reader.route(`**/api/read/${slug}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...((await response.json()) as object), audience: "public" },
    });
  });
  await button(reader, "Send").click();
  await expect(reader.getByText(/^Comments can no longer be sent for this page/)).toBeVisible();
  await expect(reader.getByText("I was not done yet.")).toBeVisible();
  await isFine(reader, "public now");
  await leave();
});
