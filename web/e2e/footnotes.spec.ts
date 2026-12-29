import type { Editor } from "@tiptap/core";
import type { Page } from "@playwright/test";
import {
  block,
  cited,
  footnote,
  heading,
  line,
  needed,
  said,
  words,
} from "../src/writing/sampleText";
import { smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";

/** Pictures to look at: SHOTS_DIR=somewhere npx playwright test footnotes */
const folder = process.env.SHOTS_DIR ?? "";

type Dom = HTMLElement & { editor: Editor };
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();

const long =
  "On a wet Sunday in October, eleven people carried folding chairs into a hall they had rented for the morning.";
const noted = block(
  "doc",
  heading(1, "The first gathering", "gathering"),
  line(words(long), footnote("first", said(words("A family could be one person.")))),
  line(
    words("Nobody expected it to last the winter."),
    needed("winter", "Heard this from Ruth."),
    words(" By spring there was a list of families"),
    footnote("second", cited(1, "12")),
    words(" who wanted to come."),
    {
      ...footnote("third", cited(2)),
      attrs: { ...footnote("third", cited(2)).attrs, unsure: true },
    },
  ),
  line(words("They sang.")),
);
const book = smallBook.map((piece) =>
  piece.id === 3 ? { ...piece, text: noted, words: 45, sections: [] } : piece,
);

test.beforeEach(async ({ page, setupUrl, stack }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setUp(page, setupUrl);
  await writeBook(stack.database, book);
});

const open = async (page: Page, path = "/write/3") => {
  await page.goto(path);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await page.evaluate(() => document.fonts.ready);
};
/** The paragraphs as they read, with the notes in them. */
const reads = (page: Page) =>
  text(page).evaluate((dom) => {
    const { doc } = (dom as Dom).editor.state;
    return doc.children.map((node) =>
      node.textBetween(0, node.content.size, " / ", ({ type }) =>
        type.name === "footnote" ? "[*]" : type.name === "sourceNeeded" ? "[?]" : "",
      ),
    );
  });
/** What the browser has drawn for a number, which is in no text. */
const heights = (page: Page) =>
  text(page).evaluate((dom) =>
    Array.from(dom.querySelectorAll("p"), (one) => one.getBoundingClientRect().height),
  );

for (const width of [390, 820, 1280])
  test(`the cursor stands on both sides of a note at the end of a line, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const note = text(page).getByRole("img", { name: "Footnote 1", exact: true });
    const caret = () =>
      page.evaluate(() => {
        const range = document.getSelection()?.getRangeAt(0);
        const dom = document.querySelector(".text") as Dom;
        const { selection } = dom.editor.state;
        const { left, bottom } = dom.editor.view.coordsAtPos(selection.head);
        return { left, bottom, isIn: range !== undefined && dom.contains(range.startContainer) };
      });
    await text(page).getByText("eleven people").click();
    await page.keyboard.press("ControlOrMeta+ArrowDown");
    await text(page).evaluate((dom) => {
      const { editor } = dom as Dom;
      const line = editor.state.doc.child(1);
      const end = editor.state.doc.child(0).nodeSize + 1 + line.content.size;
      editor.commands.setTextSelection(end);
    });
    const box = await note.boundingBox();
    if (box === null) throw new Error("no note");
    const after = await caret();
    expect(after.isIn).toBe(true);
    expect(after.left).toBeGreaterThanOrEqual(box.x + box.width - 2);
    await page.keyboard.press("ArrowLeft");
    const before = await caret();
    expect(before.left).toBeLessThanOrEqual(box.x + 2);
    // On the line of the number, and not on one of its own.
    expect(Math.abs(before.bottom - after.bottom)).toBeLessThan(15); // half a line
    await page.keyboard.type("x");
    expect((await reads(page))[1]).toBe(`${long}x[*]`);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("y");
    expect((await reads(page))[1]).toBe(`${long}x[*]y`);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("End");
    await page.keyboard.type("z");
    expect((await reads(page))[1]).toBe(`${long}x[*]z`);
    await page.keyboard.press("Backspace");
    // The first press selects it, and the second takes it out. Undo brings it back.
    await page.keyboard.press("Backspace");
    await expect(note).toHaveClass(/ProseMirror-selectednode/);
    expect(await axeViolations(page)).toEqual([]);
    if (folder !== "") await page.screenshot({ path: `${folder}/footnotes-${width}.png` });
    await page.keyboard.press("Backspace");
    expect((await reads(page))[1]).toBe(`${long}x`);
    await page.keyboard.press("ControlOrMeta+z");
    expect((await reads(page))[1]).toBe(`${long}x[*]`);
    expect(await overflow(page)).toBe(0);
    await saved(page);
  });

test("the numbers are drawn in order, and take no height of their own", async ({ page }) => {
  await open(page);
  const drawn = () =>
    text(page).evaluate((dom) =>
      Array.from(dom.querySelectorAll("[role=img]"), (one) => one.getAttribute("aria-label")),
    );
  expect(await drawn()).toEqual([
    ...["Footnote 1", "Source needed", "Footnote 2", "Footnote 3, not checked yet"],
  ]);
  const withNotes = await heights(page);
  await text(page).evaluate((dom) => {
    const { editor } = dom as Dom;
    const { tr, doc } = editor.state;
    doc.descendants((node, pos) => {
      if (node.type.name === "footnote" || node.type.name === "sourceNeeded")
        tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + 1));
    });
    editor.view.dispatch(tr);
  });
  const without = await heights(page);
  expect(withNotes).toEqual(without);
});

test("a press on a number selects it, and what is typed then comes after it", async ({ page }) => {
  await open(page);
  await text(page).getByRole("img", { name: "Footnote 2", exact: true }).click();
  await expect(page.locator(".ProseMirror-selectednode")).toHaveCount(1);
  await page.keyboard.type(" too");
  expect((await reads(page))[2]).toBe(
    "Nobody expected it to last the winter.[?] By spring there was a list of families[*] too who wanted to come.[*]",
  );
  await saved(page);
});

test("a link to a note brings it into the window, also in a long paragraph", async ({ page }) => {
  const more = Array.from({ length: 30 }, () => long).join(" ");
  const far = block("doc", line(words(more), footnote("far", cited(1)), words(` ${more}`)));
  await page.route("**/api/pieces/3/editing", async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as { piece: object };
    await route.fulfill({ json: { ...answer, piece: { ...answer.piece, text: far } } });
  });
  await page.setViewportSize({ width: 390, height: 600 });
  await open(page, "/write/3#far000000000");
  await expect(text(page).getByRole("img", { name: "Footnote 1" })).toBeInViewport();
  await page.keyboard.type("x");
  expect((await reads(page))[0]).toContain("morning.[*]x");
});

test("cut here and pasted into another chapter, a footnote is there whole, and numbered", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await expect(page.getByText("[source missing], 12.")).toBeVisible();
  await text(page).getByText("By spring there").click({ clickCount: 3 });
  await page.keyboard.press("ControlOrMeta+x");
  const plain = await page.evaluate(() => navigator.clipboard.readText());
  expect(plain).toBe(
    "Nobody expected it to last the winter. By spring there was a list of families[2] who wanted to come.[3]\n\n[2] [source missing], 12.\n[3] [source missing].",
  );
  await expect(text(page).getByRole("img")).toHaveCount(1);
  await saved(page);
  await open(page, "/write/4");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(text(page).getByRole("img")).toHaveCount(3);
  await expect(text(page).getByRole("img", { name: "Footnote 1", exact: true })).toBeVisible();
  await saved(page);
  const response = await page.request.get("/api/pieces/4");
  const stored = JSON.stringify(((await response.json()) as { text: object }).text);
  expect(stored).toContain("Heard this from Ruth.");
  expect(stored).toContain('"value":"12"');
  expect(stored).not.toContain("[2]");
});

test("on paper the numbers are there, and nothing of what is still to be found", async ({
  page,
}) => {
  await open(page);
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".source-needed")).toBeHidden();
  const signs = await page
    .locator(".note-number")
    .evaluateAll((all) => all.map((one) => getComputedStyle(one, "::before").content));
  expect(signs).toHaveLength(3);
  expect(signs.join()).not.toContain("?");
  expect(signs.join()).toContain("counter(footnote)");
  if (folder !== "") await page.screenshot({ path: `${folder}/footnotes-print.png` });
});

test("a text with a note of a later kind is not shown, and nothing is saved over it", async ({
  page,
}) => {
  const strange = { type: "map", place: "The mill" };
  const later = block("doc", line(words("They met."), footnote("a", strange)));
  await page.route("**/api/pieces/3/editing", async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as { piece: object };
    await route.fulfill({ json: { ...answer, piece: { ...answer.piece, text: later } } });
  });
  let sent = 0;
  await page.route("**/api/pieces/3/text", (route) => {
    sent += 1;
    return route.abort();
  });
  await page.goto("/write/3");
  await expect(page.getByText(/cannot show/i).first()).toBeVisible();
  await expect(page.locator("[contenteditable=true]")).toHaveCount(0);
  await page.waitForTimeout(3_000);
  expect(sent).toBe(0);
});

test("on a phone a number is large enough for a finger, over the lines around it", async ({
  page,
  browser,
}) => {
  const problems: string[] = [];
  const context = await browser.newContext({
    ...{ storageState: await page.context().storageState(), hasTouch: true, isMobile: true },
    ...{ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 } },
  });
  watchFor(context, problems);
  const phone = await context.newPage();
  await open(phone);
  const note = text(phone).getByRole("img", { name: "Footnote 2", exact: true });
  const size = await note.evaluate((one) => {
    const { width, height } = getComputedStyle(one, "::after");
    return [width, height];
  });
  expect(size).toEqual(["44px", "44px"]);
  const box = await note.boundingBox();
  if (box === null) throw new Error("no note");
  await phone.touchscreen.tap(box.x + box.width / 2 + 15, box.y + box.height / 2 + 15);
  await expect(note).toHaveClass(/ProseMirror-selectednode/);
  if (folder !== "") await phone.screenshot({ path: `${folder}/footnotes-phone.png` });
  await context.close();
  expect(problems).toEqual([]);
});

test("a version with a footnote less shows which, in words and in the text", async ({ page }) => {
  await open(page);
  await page.getByRole("link", { name: "Earlier versions" }).click();
  await page.getByRole("button", { name: "Name the text as it is now" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Before");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Kept as “Before”.")).toBeVisible();
  await open(page);
  await text(page).getByRole("img", { name: "Footnote 1", exact: true }).click();
  await page.keyboard.press("Backspace");
  await saved(page);
  await page.getByRole("link", { name: "Earlier versions" }).click();
  await page
    .getByRole("link", { name: /Before/ })
    .first()
    .click();
  await page.getByRole("link", { name: "Compare with now" }).click();
  await expect(page.locator(".diff-note")).toHaveText([
    /^− Footnote 1 was taken out after “….*rented for the morning\.”\. It was “A family could be one person\.”$/,
  ]);
  await expect(page.locator(".compared sup")).not.toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  if (folder !== "") await page.screenshot({ path: `${folder}/footnotes-compared.png` });
});
