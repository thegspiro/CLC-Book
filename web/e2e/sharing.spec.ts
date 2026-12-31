import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { addPassword, HALL, HOME, looks, publish, wearing, writeNames } from "./sharing";
import { sql } from "./run";

/** Publishing parts of the book, against the real server, and reading them without an account. */

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

/** In every scheme, and as it was chosen at the end. */
async function isFine(page: Page, name: string) {
  expect(await overflow(page), name).toBeLessThanOrEqual(0);
  for (const look of [...looks].reverse()) {
    await wearing(page, look);
    expect(await axeViolations(page), `${name}, ${look}`).toEqual([]);
  }
  const small = await page
    .locator("main :is(button, input, a:not(p a, .reader-text a))")
    .evaluateAll((all) =>
      all
        .map((one) => ({ one: one.closest("label") ?? one, name: one.textContent }))
        .filter(({ one }) => one.checkVisibility() && one.getBoundingClientRect().height < 43.5)
        .map(({ name }) => name),
    );
  expect(small, `${name}: too small for a finger`).toEqual([]);
}

for (const [width, height] of [
  [320, 700],
  [768, 1024],
  [1280, 800],
] as const)
  test(`from private to published and back, at ${width}`, async ({
    page,
    browser,
    setupUrl,
    stack,
  }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await writeNames(page, stack.database);
    await page.setViewportSize({ width, height });

    // On a phone the bar has no room for it.
    if (width < 768) {
      await button(page, "Account").click();
      await page.getByRole("menuitem", { name: "Sharing" }).click();
    } else await page.getByRole("link", { name: "Sharing", exact: true }).click();
    await expect(heading(page, "Sharing")).toBeFocused();
    await expect(button(page, "Private: who can read 1. A rented hall")).toBeVisible();
    await isFine(page, "all private");

    // A password for guests
    await button(page, "Add a password").click();
    const password = page.getByLabel("Password", { exact: true });
    await expect(password).toHaveValue(/^[a-z]+( [a-z]+){3}$/);
    await page.getByLabel("Who it is for").fill("Reading group");
    await isFine(page, "new password");
    const words = await password.inputValue();
    await button(page, "Add").and(page.locator("[type=submit]")).click();
    await expect(page.locator(".code-box")).toHaveText(words);
    await isFine(page, "the password, once");
    await button(page, "Done").click();
    await expect(page.getByText(words)).toHaveCount(0);
    await expect(page.getByText(/Not used yet/)).toBeVisible();

    // The preview, and what could give a name away
    await button(page, "Private: who can read 1. A rented hall").click();
    await isFine(page, "the settings");
    await page.getByRole("menuitemradio", { name: /^Guests/ }).click();
    await expect(heading(page, "Before you publish")).toBeFocused();
    const paper = page.locator(".share-paper");
    await expect(paper).toContainText("Bert had borrowed a piano");
    await expect(paper).toContainText("Lind, Rooms for Rent");
    await expect(page.getByText(/Ruth Ellison\./)).toBeVisible();
    const release = button(page, "Publish for guests");
    await expect(release).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByText(/^1 thing is left to look at/)).toBeVisible();
    await isFine(page, "preview");

    // The way to where it can be fixed leads there and back, and the tick stays.
    const fix = page.getByRole("link", { name: "Find mentions" });
    await expect(fix).toHaveAttribute("href", /^\/people\/mentions\?of=\d+$/);
    await page.getByRole("checkbox", { name: "This is fine" }).check();
    await fix.click();
    await expect(page).toHaveURL(/mentions/);
    await page.goBack();
    await expect(page.getByRole("checkbox", { name: "This is fine" })).toBeChecked();

    // It changes under him.
    await sql(
      `USE ${stack.database}; UPDATE pieces SET text = JSON_SET(text, '$.content[3].content[0].text', 'In fall they moved.'), revision = revision + 1 WHERE id = ${HALL};`,
    );
    await expect(release).not.toHaveAttribute("aria-disabled", "true");
    await release.click();
    await expect(page.getByRole("alert")).toContainText("nothing was published");
    await expect(paper).toContainText("In fall they moved.");
    await expect(page.getByRole("checkbox", { name: "This is fine" })).toBeChecked();
    await isFine(page, "changed since");
    await release.click();
    await expect(heading(page, "Sharing")).toBeFocused();
    await expect(page.getByText("“A rented hall” is published for guests.")).toBeVisible();
    await isFine(page, "published");

    // Its link, on the clipboard
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await button(page, /^Copy link/).click();
    await expect(page.getByText("Copied.")).toBeVisible();
    const address = await page.evaluate(() => navigator.clipboard.readText());
    expect(address).toMatch(new RegExp(`^${stack.origin}/read/[\\w-]{20,}$`));

    // Somebody else, in a browser of their own
    const guests = await browser.newContext({ viewport: { width, height } });
    const problems: string[] = [];
    watchFor(guests, problems);
    const guest = await guests.newPage();
    await guest.goto(address);
    await expect(heading(guest, "This part is for guests")).toBeVisible();
    await guest.getByLabel("Guest password").fill(`  ${words.toUpperCase().replaceAll(" ", "-")} `);
    await button(guest, "Open").click();
    await expect(guest.getByText("Bert had borrowed a piano", { exact: false })).toBeVisible();
    const seen = await guest.content();
    expect(seen).not.toMatch(/\bTom\b|subject|needed/);

    // How much it was used, and then no more
    await page.goto("/sharing");
    await expect(page.getByText(/Entered once, on about 1 device/)).toBeVisible();
    await button(page, "Cancel Reading group").click();
    await isFine(page, "cancel?");
    await button(page, "Cancel the password").click();
    await expect(page.getByText(/^“Reading group” is canceled/)).toBeVisible();
    await expect(button(page, "Cancel Reading group")).toHaveCount(0);
    await guest.reload();
    await expect(heading(guest, "This part is for guests")).toBeVisible();
    await expect(guest.getByText("borrowed a piano")).toHaveCount(0);
    await button(page, "Close").click();

    // A section for anyone, and then nothing at all
    await button(page, /^1 section that is open with the chapter/).click();
    await expect(
      page.getByText("Guests can read it in the chapter, which is for guests."),
    ).toBeVisible();
    await button(page, "Private: who can read Finding a home").click();
    await page.getByRole("menuitemradio", { name: /^Public/ }).click();
    await button(page, "Publish for anyone").click();
    await expect(page.getByText("“Finding a home” is published for anyone.")).toBeVisible();
    await guest.goto(`${stack.origin}/read`);
    await guest.getByRole("link", { name: "Finding a home" }).click();
    await expect(guest.getByText(/In fall they moved/)).toBeVisible();
    const open = guest.url();
    await page.getByRole("button", { name: /^Take down ?Finding a home/ }).click();
    await expect(
      page.getByText(/^The link of “Finding a home” no longer opens it, but guests can still/),
    ).toBeVisible();
    await isFine(page, "taken down");
    await guest.goto(open);
    await expect(heading(guest, "This page is not here")).toBeVisible();
    expect(problems).toEqual([]);
    await guests.close();
  });

test("the list says what readers do not have yet, and what is gone", async ({
  page,
  setupUrl,
  stack,
}) => {
  await setUp(page, setupUrl);
  const { thomas } = await writeNames(page, stack.database);
  await publish(page, HALL, null, "public");
  await publish(page, HALL, HOME, "guests");
  await page.goto("/sharing");
  await expect(page.getByText(/^A published name in it/)).toHaveCount(0);

  await page.goto(`/people/${thomas}`);
  await page.getByLabel("Published name").fill("Hale, Conrad");
  await button(page, "Save").click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.goto("/sharing");
  await expect(page.getByText("1 shared part still has an old name")).toBeVisible();
  await isFine(page, "old names");

  // Its own setting is for guests only, but the chapter around it is for anyone.
  await expect(page.getByText("Anyone can read it in the chapter, which is public.")).toBeVisible();

  // What was ticked is ticked.
  await page.getByRole("link", { name: /^Publish again/ }).click();
  await expect(page.locator(".share-paper")).toContainText("Bert had borrowed");
  await expect(page.getByRole("checkbox", { name: "This is fine" }).first()).toBeChecked();
  await expect(page.getByText(/is for guests only/)).toBeVisible();

  await sql(
    `USE ${stack.database}; UPDATE pieces SET text = JSON_REMOVE(text, '$.content[2]'), revision = revision + 1 WHERE id = ${HALL};`,
  );
  await page.goto("/sharing");
  const below = page.getByRole("region", { name: "Not in the outline" });
  await expect(below.getByText(/no longer in the book/)).toBeVisible();
  await expect(below.getByRole("button", { name: /^Copy link/ })).toHaveCount(0);
  await isFine(page, "gone");
  await below.getByRole("button", { name: /^Take off the list/ }).click();
  await expect(below).toHaveCount(0);
  await expect(page.getByText("“Finding a home” is off the list.")).toBeVisible();
});

test("what was left while it went on is told later, and leads nobody away", async ({
  page,
  setupUrl,
  stack,
}) => {
  await setUp(page, setupUrl);
  await writeNames(page, stack.database);
  await publish(page, HALL, null, "guests");
  let go: () => void = () => undefined;
  const slow = () => new Promise<void>((done) => (go = done));

  // A part is published, and another screen is opened.
  let waits = slow();
  await page.route("**/api/sharing/publish", async (route) => {
    await waits;
    await route.continue();
  });
  await page.goto(`/sharing/${HALL}/${HOME}?for=public`);
  await button(page, "Publish for anyone").click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Viewing" })).toBeVisible();
  const answered = page.waitForResponse("**/api/sharing/publish");
  go();
  await answered;
  await page.waitForTimeout(300);
  await expect(page).toHaveURL(/\/settings$/);
  await page.getByRole("link", { name: "Sharing", exact: true }).click();
  await expect(page.getByText("“Finding a home” is published for anyone.")).toBeVisible();

  // Two are taken down at once. One of them fails after the screen was left.
  waits = slow();
  const asked: string[] = [];
  await page.route("**/api/sharing/*/take-down", async (route) => {
    asked.push(route.request().url());
    const isFirst = asked.length === 1;
    await waits;
    if (isFirst) await route.fulfill({ status: 503, json: { error: "unavailable" } });
    else await route.continue();
  });
  await button(page, /^Take down ?1\. A rented hall/).click();
  await expect.poll(() => asked).toHaveLength(1);
  await button(page, /^Take down ?Finding a home/).click();
  await expect.poll(() => asked).toHaveLength(2);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Viewing" })).toBeVisible();
  go();
  await expect(page.getByRole("alert")).toContainText("“1. A rented hall” may still be open");
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole("link", { name: "Open Sharing" }).click();
  await expect(page.getByRole("alert")).toContainText("“1. A rented hall” may still be open");
  await expect(button(page, "Guests: who can read 1. A rented hall")).toBeVisible();
  await expect(button(page, /^Take down ?Finding a home/)).toHaveCount(0);
  await isFine(page, "one still open");
});

test("passwords that will not do are said at their field", async ({ page, setupUrl }) => {
  await setUp(page, setupUrl);
  await addPassword(page, "Choir", "maple river stone lamp");
  await page.goto("/sharing");
  await button(page, "Add a password").click();
  const password = page.getByLabel("Password", { exact: true });
  await expect(password).toHaveValue(/ /);
  const add = button(page, "Add").and(page.locator("[type=submit]"));
  await add.click();
  await expect(page.getByLabel("Who it is for")).toBeFocused();
  await page.getByLabel("Who it is for").fill("Cousins");
  await password.fill("a b c d e f");
  await add.click();
  await expect(page.getByRole("alert")).toContainText("at least 12 characters");
  await password.fill("Maple-River  stone lamp");
  await add.click();
  await expect(page.getByRole("alert")).toContainText("You have this password already");
  await isFine(page, "refused");
});
