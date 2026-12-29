import type { Editor } from "@tiptap/core";
import type { Page } from "@playwright/test";
import { block, cited, footnote, heading, line, words } from "../src/writing/sampleText";
import { smallBook, writeBook } from "./books";
import { expect, setUp, test, watchFor } from "./fixtures";
import { isPhone, without } from "./screen";
import { addSources, mixedSources } from "./sources";

/** Where a footnote goes that Cite makes, and what becomes of one that is only begun. */

type Dom = HTMLElement & { editor: Editor };
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const field = (page: Page) => page.getByRole("textbox", { name: "Words of the footnote" });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();

const filler = (index: number) =>
  line(words(`Filler number ${index} with some words in it. `.repeat(6).trim()));
const long = (id: number) =>
  block(
    "doc",
    heading(1, "Head", "head"),
    line(words("Alpha beta gamma.")),
    line(words("Second line."), footnote("two", cited(id, "12"))),
    ...Array.from({ length: 30 }, (_, index) => filler(index)),
    heading(1, "Late", "late"),
    line(words("Last words here.")),
  );

test.beforeEach(async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  const [id = 0] = await addSources(page, mixedSources);
  const doc = long(id);
  const book = smallBook.map((piece) =>
    piece.id === 3 ? { ...piece, text: doc, words: 45, sections: [] } : piece,
  );
  await writeBook(stack.database, book);
  await open(page);
});
const open = async (page: Page) => {
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await page.waitForTimeout(500);
};
/** All paragraphs but those that only make it long. */
const reads = async (page: Page) => {
  const all = await text(page).evaluate((dom) =>
    (dom as Dom).editor.state.doc.children.map((node) =>
      node.textBetween(0, node.content.size, "", ({ type }) =>
        type.name === "footnote" ? "[*]" : type.name === "sourceNeeded" ? "[?]" : "",
      ),
    ),
  );
  return all.filter((one) => !/^Filler[^[]*$/.test(one)).join(" | ");
};
const START = "Head | Alpha beta gamma. | Second line.[*] | Late | Last words here.";
const NOTED = START.replace("beta", "beta[*]");
const goAfter = (page: Page, words: string, isSelected = false) =>
  text(page).evaluate(
    (dom, [words, isSelected]) => {
      const { editor } = dom as Dom;
      let at = 0;
      editor.state.doc.descendants((node, pos) => {
        const index = (node.text ?? "").indexOf(words);
        if (index !== -1) at = pos + index;
      });
      const to = at + words.length;
      // Its command would take the focus a moment later, and from whatever has it by then.
      editor.view.focus();
      editor.commands.setTextSelection({ from: isSelected ? at : to, to });
    },
    [words, isSelected] as const,
  );
const cite = async (page: Page, what: string) => {
  await page.getByRole("button", { name: "Cite", exact: true }).click();
  await page.getByRole("menuitem", { name: what }).click();
};
/** As a key that is held down comes again and again. */
const hold = async (page: Page, key: string, times: number) => {
  for (let index = 0; index < times; index++) {
    await page.keyboard.down(key);
    await page.waitForTimeout(33);
  }
};

test("a press far away from a begun note stays there, and so does what is typed", async ({
  page,
}) => {
  test.skip(isPhone(page), without.sides);
  for (const typed of ["", "Mine."]) {
    await open(page);
    await goAfter(page, "Alpha beta");
    await cite(page, "Explanatory note");
    await expect(field(page)).toBeFocused();
    await page.keyboard.type(typed);
    const last = text(page).getByText("Last words here.");
    await last.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => scrollY);
    expect(before).toBeGreaterThan(500);
    await last.click();
    await expect(field(page)).toHaveCount(0);
    await page.keyboard.press("End");
    await page.keyboard.type("Q");
    expect(await reads(page)).toBe(`${typed === "" ? START : NOTED}Q`);
    await expect(last).toBeInViewport();
    expect(Math.abs((await page.evaluate(() => scrollY)) - before)).toBeLessThan(100);
    await saved(page);
    await page.keyboard.press("Backspace");
    if (typed === "") await saved(page);
  }
});

test("another section that is gone to leaves the place of a begun note", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  await goAfter(page, "Alpha beta");
  await cite(page, "Explanatory note");
  // As a link to a section does where there is a finger: it leaves the keys where they are.
  await text(page).evaluate((dom) => {
    const { editor } = dom as Dom;
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  });
  await page.keyboard.type("Mine.");
  expect(await reads(page)).toBe(NOTED);
});

test("a begun note ends when the details are hidden", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  await goAfter(page, "Alpha beta");
  await cite(page, "Explanatory note");
  await page.keyboard.type("Mine.");
  await page.getByRole("button", { name: "Hide details" }).click();
  await text(page).getByText("Second line.").click();
  await page.getByRole("button", { name: "Show details" }).click();
  await expect(field(page)).toHaveCount(0);
  await goAfter(page, "Alpha beta");
  await cite(page, "Explanatory note");
  await page.getByRole("button", { name: "Hide details" }).click();
  await page.getByRole("button", { name: "Show details" }).click();
  await expect(field(page)).toHaveCount(0);
  expect(await reads(page)).toBe(NOTED);
});

for (const typed of ["", "My long explanation."])
  test(`a text that is read again, with ${typed === "" ? "a note only begun" : "words in a new note"}`, async ({
    page,
    context,
  }) => {
    test.skip(isPhone(page), without.sides);
    await goAfter(page, "Last words");
    await page.keyboard.type("x");
    await saved(page);
    const other = await context.newPage();
    await other.goto("/write/3");
    await other.getByRole("button", { name: "Continue here" }).click();
    await expect(text(other)).toHaveAttribute("contenteditable", "true");
    await goAfter(other, "Alpha beta");
    await other.keyboard.type("two");
    await saved(other);
    await page.bringToFront();
    await goAfter(page, "Alpha beta");
    if (typed === "") await page.keyboard.type("y");
    await cite(page, "Explanatory note");
    await page.keyboard.type(typed);
    await page.getByRole("button", { name: "Continue here" }).click({ timeout: 20_000 });
    await expect(text(page)).toHaveAttribute("contenteditable", "true");
    await expect(text(page)).toContainText("betatwo");
    await page.waitForTimeout(500);
    await page.keyboard.type("Late.");
    const now = await reads(page);
    expect(now.match(/\[\*\]/g)).toHaveLength(1);
    await expect(field(page)).toHaveCount(0);
    await expect(page.getByText("This is not in the text any more")).toHaveCount(0);
  });

test("Enter that is held goes no further than one step", async ({ page }) => {
  await goAfter(page, "Alpha beta");
  const button = page.getByRole("button", { name: "Cite", exact: true });
  await button.focus();
  await hold(page, "Enter", 8);
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.up("Enter");
  await hold(page, "Enter", 8);
  await expect(page.getByRole("combobox", { name: "Find a source" })).toBeVisible();
  await page.keyboard.up("Enter");
  await hold(page, "Enter", 8);
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Page" })).toBeVisible();
  await page.keyboard.up("Enter");
  await hold(page, "Enter", 8);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await reads(page)).toBe(NOTED);
  await page.keyboard.up("Enter");
  // From then on it is held for its own sake.
  await hold(page, "Enter", 3);
  await page.keyboard.up("Enter");
  expect(await reads(page)).toBe(
    "Head | Alpha beta[*] |  |  |  gamma. | Second line.[*] | Late | Last words here.",
  );
});

test("Source needed by an Enter that is held makes no new lines", async ({ page }) => {
  await goAfter(page, "Alpha beta");
  await page.getByRole("button", { name: "Cite", exact: true }).click();
  await page.keyboard.press("ArrowDown");
  await hold(page, "Enter", 8);
  await page.keyboard.up("Enter");
  expect(await reads(page)).toBe(START.replace("beta", "beta[?]"));
});

test("the Escape that ends a word in a new note does not leave it", async ({ page }) => {
  await goAfter(page, "Alpha beta");
  await cite(page, "Explanatory note");
  await field(page).evaluate((dom) => {
    const init = { key: "Escape", isComposing: true, bubbles: true, cancelable: true };
    dom.dispatchEvent(new KeyboardEvent("keydown", init));
  });
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveCount(0);
  await expect(text(page)).toBeFocused();
});

test("the Escape that ends a word in a new source does not leave its form", async ({ page }) => {
  await goAfter(page, "Alpha beta");
  await cite(page, "Cite a source");
  await page.getByRole("button", { name: "Add a new source" }).click();
  const title = page.getByRole("textbox", { name: "Title of the book" });
  await title.evaluate((dom) => {
    const init = { key: "Escape", isComposing: true, bubbles: true, cancelable: true };
    dom.dispatchEvent(new KeyboardEvent("keydown", init));
  });
  await expect(title).toBeVisible();
  await title.press("Escape");
  await expect(title).toHaveCount(0);
});

test("a word that is selected with its space gets the note at the word", async ({ page }) => {
  await goAfter(page, "beta ", true);
  await cite(page, "Source needed");
  expect(await reads(page)).toBe(START.replace("beta", "beta[?]"));
  await goAfter(page, "gamma.", true);
  await cite(page, "Source needed");
  expect(await reads(page)).toBe(START.replace("beta gamma.", "beta[?] gamma.[?]"));
});

test("the Enter that ends a word in Safari chooses nothing", async ({ page }) => {
  await goAfter(page, "Alpha beta");
  await cite(page, "Cite a source");
  const search = page.getByRole("combobox", { name: "Find a source" });
  const enter = (keyCode: number) =>
    search.evaluate((dom, keyCode) => {
      const init = { key: "Enter", keyCode, isComposing: false, bubbles: true, cancelable: true };
      dom.dispatchEvent(new KeyboardEvent("keydown", init));
    }, keyCode);
  await enter(229);
  await expect(search).toBeVisible();
  await enter(13);
  await expect(search).toHaveCount(0);
});

test("the keys on the screen of an iPhone cover no button of a dialog or a sheet", async ({
  page,
  browser,
}) => {
  const problems: string[] = [];
  const context = await browser.newContext({
    ...{ storageState: await page.context().storageState(), hasTouch: true, isMobile: true },
    ...{ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 740 } },
  });
  watchFor(context, problems);
  const phone = await context.newPage();
  await page.goto("/sources"); // or it would be open in two places
  await open(phone);
  // The window stays as high as it is in Safari, and only this tells of the keys.
  const KEYS = 330;
  await goAfter(phone, "Alpha beta");
  await cite(phone, "Cite a source");
  await phone.evaluate((keys) => {
    const view = window.visualViewport;
    if (view === null) throw new Error("no visualViewport");
    Object.defineProperty(view, "height", { value: window.innerHeight - keys });
    view.dispatchEvent(new Event("resize"));
  }, KEYS);
  const dialog = phone.getByRole("dialog");
  const isClear = async (name: string) => {
    const button = dialog.getByRole("button", { name, exact: true });
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    expect((box?.y ?? 999) + (box?.height ?? 0)).toBeLessThanOrEqual(740 - KEYS);
    expect(box?.y).toBeGreaterThanOrEqual(0);
  };
  await isClear("Cancel");
  await phone.keyboard.press("Enter");
  await isClear("Put the footnote in");
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await expect(dialog).toHaveCount(0);
  await cite(phone, "Explanatory note");
  await expect(field(phone)).toBeFocused();
  const box = await dialog.boundingBox();
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 999) + (box?.height ?? 0)).toBeLessThanOrEqual(740 - KEYS + 1);
  await context.close();
  expect(problems).toEqual([]);
});

test("a kind of place that is not filled in stays when another part is added", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  await text(page).getByRole("img", { name: "Footnote 1", exact: true }).click();
  const place = page.getByRole("textbox", { name: "Page" });
  await place.fill("");
  await expect(page.getByText("Such as 12 or 45–47")).toBeVisible();
  const kind = page.getByRole("combobox", { name: "Kind of place" });
  await kind.selectOption("time");
  await page.getByRole("button", { name: "Add words" }).click();
  await expect(page.getByRole("textbox", { name: /part 2/ })).toBeFocused();
  await expect(kind).toHaveValue("time");
});

test("a text that was taken over says so in the dialog, with a way out", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await other.goto("/write/3");
  await other.getByRole("button", { name: "Continue here" }).click();
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  await goAfter(other, "Alpha beta");
  await other.keyboard.type("two");
  await saved(other);
  await page.bringToFront();
  await goAfter(page, "Alpha beta");
  await page.keyboard.type("y");
  await cite(page, "Cite a source");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("textbox", { name: "Page" })).toBeFocused();
  await expect(text(page)).toHaveAttribute("contenteditable", "false", { timeout: 20_000 });
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("Press Cancel");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(text(page)).toBeFocused();
});
