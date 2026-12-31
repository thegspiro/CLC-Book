import type { Page } from "@playwright/test";
import { block, footnote, heading, line, said, words } from "../src/writing/sampleText";
import { writeBook, type Piece } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { isPhone, toOutline } from "./screen";

/** Finding who and what the book names, and tagging it. */

/** Where to put pictures of it, to be looked at by hand. */
const folder = process.env.SHOTS_DIR ?? "";

const people = [
  {
    ...{ kind: "person", name: "Avery, Thomas" },
    others: [
      { name: "Tom", points: false },
      { name: "Avery", points: false },
    ],
  },
  { kind: "person", name: "Avery, Ruth", others: [{ name: "Avery", points: false }] },
  { kind: "place", name: "Hill Street Hall" },
];
const book: Piece[] = [
  {
    ...{ id: 1, kind: "chapter", title: "The Averys", words: 60 },
    text: block(
      "doc",
      heading(1, "The first gathering", "gathering"),
      line(
        words("It rained all day. Then Tho"),
        words("mas Av", "bold"),
        words("ery’s piano came to Hill Street Hall, and Tom played. It was late."),
      ),
      line(words("“Ask Avery,” they said. Nobody knew which one was meant.")),
      line(words("Tommy and the tomcat stayed at home.")),
    ),
  },
  {
    ...{ id: 2, kind: "chapter", title: "A quiet year", words: 20 },
    text: block(
      "doc",
      line(words("A storm came"), footnote("storm", said(words("So Tom wrote."))), words(".")),
    ),
  },
];
let ids: number[] = [];

const count = (page: Page) => page.locator(".find-count");
const place = (page: Page, name: string | RegExp) =>
  page.locator(".mention").filter({ has: page.getByRole("link", { name }) });
const yes = (page: Page, name: string | RegExp) =>
  place(page, name).getByRole("button", { name: /^Yes/ });
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });

test.beforeEach(async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  ids = await addPeople(page, people);
  await writeBook(stack.database, book);
});

for (const [width, height] of [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const)
  test(`names are found, and answered one after another, at ${width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    let number = 0;
    /** In every scheme. With SHOTS_DIR it is also there to look at. */
    const isFine = async (name: string) => {
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      number += 1;
      const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
      for (const scheme of ["dark", "contrast", chosen]) {
        await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
        expect(await axeViolations(page), `${name}, ${scheme}`).toEqual([]);
        if (folder)
          await page.screenshot({
            path: `${folder}/${number}-${name}-${scheme}-${width}.png`,
            fullPage: !(await page.getByRole("dialog").isVisible()),
          });
      }
    };
    await page.goto("/people");
    await expect(page.getByText("3 in the list")).toBeVisible();
    await isFine("people");
    await page.getByRole("link", { name: "Find mentions" }).click();
    await expect(count(page)).toHaveText("5 places in 2 chapters");
    await isFine("list");

    // By the keys alone, and an Enter held too long answers one place only.
    await yes(page, /piano came to Hill Street Hall/)
      .first()
      .focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(count(page)).toHaveText("4 places in 2 chapters");
    await expect(page.getByText("“Thomas Avery” is tagged for “Avery, Thomas”.")).toBeVisible();
    await expect(page.locator("[data-answer]").first()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("“Hill Street Hall” is tagged for “Hill Street Hall”."),
    ).toBeVisible();
    await isFine("tagged");
    // Which of the two it is, nobody knows.
    const asked = place(page, /Ask Avery/);
    await expect(asked.getByRole("button")).toHaveText([
      ...["Yes, it is Avery, Thomas", "Yes, it is Avery, Ruth", "No, none of these"],
    ]);
    await asked.getByRole("button", { name: "No, none of these" }).click();
    await expect(page.getByText("You said no to “Avery”.")).toBeVisible();
    await expect(count(page)).toHaveText("2 places in 2 chapters");
    await page.reload();
    await expect(count(page)).toHaveText("2 places in 2 chapters");
    await page.getByLabel("Show those that were said no to").check();
    await expect(count(page)).toHaveText("1 place in 1 chapter");
    await isFine("said-no");
    await page.getByRole("button", { name: "Ask me again" }).click();
    await expect(count(page)).toHaveText("There is no place that was said no to.");
    await isFine("none");
    await page.getByLabel("Show those that were said no to").uncheck();
    await expect(count(page)).toHaveText("3 places in 2 chapters");

    // Into the text, and back to the same place.
    await page.getByRole("link", { name: /Ask Avery/ }).click();
    await expect(text(page).locator(".found")).toHaveText("Avery");
    await page.goBack();
    await expect(page.getByRole("link", { name: /Ask Avery/ })).toBeFocused();
    await page.goto("/write/1");
    await expect(text(page).locator("[data-tag], .tag").first()).toBeVisible();
    await expect(text(page)).toContainText("Then Thomas Avery’s piano came to Hill Street Hall");
  });

for (const width of [390, 1280])
  test(`all places of one name are tagged at once, and taken back, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/people/${ids[0]}`);
    await page.getByRole("link", { name: "Find mentions" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Find mentions of “Avery, Thomas”",
    );
    await expect(count(page)).toHaveText("4 places in 2 chapters");
    await expect(place(page, /Ask Avery/)).toContainText("It could also be “Avery, Ruth”.");
    await page.getByLabel("Only this name").selectOption("Tom (2 places)");
    await expect(count(page)).toHaveText("2 of 4 places");
    if (folder)
      await page.screenshot({ path: `${folder}/9-one-name-${width}.png`, fullPage: true });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Yes to all 2 places with “Tom”" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toBeFocused();
    expect(await axeViolations(page)).toEqual([]);
    if (folder) await page.screenshot({ path: `${folder}/9-question-${width}.png` });
    await dialog.getByRole("button", { name: "Tag 2 places" }).click();
    await expect(page.getByText("2 places are tagged.")).toBeVisible();
    await expect(count(page)).toHaveText("2 places in 1 chapter");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("That is taken back.")).toBeVisible();
    await expect(count(page)).toHaveText("4 places in 2 chapters");
    await expect(count(page)).toBeFocused();
  });

test("the outline can undo it too, and a chapter that was written in since keeps its words", async ({
  page,
}) => {
  await page.goto("/people/mentions");
  await yes(page, /So Tom wrote/).click();
  await expect(page.getByText("“Tom” is tagged for “Avery, Thomas”.")).toBeVisible();
  await page.goto("/write/2");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).getByText("A storm came").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" It passed.");
  await expect(page.getByText("All changes saved")).toBeVisible();
  await toOutline(page);
  await page.getByRole("button", { name: "Undo tags" }).click();
  await expect(page.getByRole("button", { name: "Undo tags" })).toHaveCount(0);
  await page.goto("/write/2");
  await expect(text(page)).toContainText("It passed.");
  await page.goto("/people/mentions");
  await expect(yes(page, /So Tom wrote/)).toBeVisible();
});

test("a tag that was changed since stays when the others are taken off", async ({ page }) => {
  await page.goto("/people/mentions");
  await yes(page, /piano came to Hill Street Hall/)
    .nth(1)
    .click();
  await expect(page.getByText(/^“Hill Street Hall” is tagged for/)).toBeVisible();
  await page.goto("/write/1");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).getByText("Hill Street Hall", { exact: true }).click();
  if ((page.viewportSize()?.width ?? 1280) < 1088)
    await page
      .getByRole("button", { name: isPhone(page) ? "Details" : "Show details", exact: true })
      .click();
  await page
    .getByRole("region", { name: "Tag: Hill Street Hall" })
    .getByLabel("Subheading")
    .fill("the piano");
  await expect(page.getByText("All changes saved")).toBeVisible();
  if (isPhone(page)) await page.keyboard.press("Escape"); // the details are a dialog there
  await toOutline(page);
  await page.getByRole("button", { name: "Undo tags" }).click();
  await expect(
    page.getByText("1 tag stays, because it was changed since. Any others are off again."),
  ).toBeVisible();
  if (folder) await page.screenshot({ path: `${folder}/10-one-stays.png` });
  await expect(page.getByRole("button", { name: "Undo tags" })).toHaveCount(0);
});

test("a chapter that is open in another window is named before a yes", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000); // the page asks again only every 15 s, and that is waited for
  const other = await context.newPage();
  await other.goto("/write/2");
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/people/mentions?of=${ids[1]}`);
    await expect(count(page)).toHaveText("1 place in 1 chapter");
    await expect(page.getByText(/open for writing/)).toHaveCount(0);
    await page.goto(`/people/mentions?of=${ids[0]}`);
    await expect(page.getByText(/^You have “A quiet year” open for writing/)).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    for (const scheme of ["light", "dark", "contrast"]) {
      await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
      expect(await axeViolations(page), scheme).toEqual([]);
      if (folder)
        await page.screenshot({
          path: `${folder}/11-open-${scheme}-${width}.png`,
          fullPage: true,
        });
    }
  }
  await other.goto("/people");
  // It is asked again by itself.
  await expect(page.getByText(/open for writing/)).toHaveCount(0, { timeout: 25_000 });
  await yes(page, /So Tom wrote/).click();
  await expect(page.getByText("“Tom” is tagged for “Avery, Thomas”.")).toBeVisible();
});

test("places that wait for a longer name are counted on the page of a record", async ({ page }) => {
  await addPeople(page, [...people, { kind: "person", name: "Ask Avery" }]);
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/people/mentions?of=${ids[1]}`);
    await expect(count(page)).toHaveText("There is no place to ask about now for “Avery, Ruth”.");
    await expect(page.getByText(/^2 places wait, because/)).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await axeViolations(page)).toEqual([]);
    if (folder) await page.screenshot({ path: `${folder}/12-waits-${width}.png` });
  }
  await page.getByRole("link", { name: "Go to all mentions" }).click();
  await expect(count(page)).toHaveText("5 places in 2 chapters");
});

test("words that were not sent yet are named, as a chapter without them is looked through", async ({
  page,
}) => {
  await page.route("**/api/pieces/*/text", (route) => route.abort());
  await page.goto("/write/2");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).getByText("A storm came").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Thomas Avery said so.");
  await expect(page.getByText(isPhone(page) ? /kept here$/ : /^Not saved yet: /)).toBeVisible();
  await page.goto("/people/mentions");
  await expect(
    page.getByText(/^Words you wrote on this device in “A quiet year” have not been sent yet/),
  ).toBeVisible();
});
