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
import { intoText, without } from "./screen";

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
        // In the paragraph, so that a page that scrolls between two looks is no difference.
        const down = bottom - (dom.querySelectorAll("p")[0]?.getBoundingClientRect().top ?? 0);
        const isIn = range !== undefined && dom.contains(range.startContainer);
        return { left, down, isIn };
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
    expect(Math.abs(before.down - after.down)).toBeLessThan(15); // half a line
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

test("a press on a number marks it, and what is typed then comes after it", async ({ page }) => {
  await open(page);
  await text(page).getByRole("img", { name: "Footnote 2", exact: true }).click();
  await expect(page.locator(".text .note-current")).toHaveCount(1);
  await expect(page.locator(".ProseMirror-selectednode")).toHaveCount(0);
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
  browserName,
  isMobile,
}) => {
  test.skip(browserName === "webkit", without.clipboard);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await expect(page.getByText("[source missing], 12.")).toBeVisible();
  await text(page).evaluate((dom) => {
    const { commands, state } = (dom as Dom).editor;
    const from = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + 1;
    commands.focus();
    commands.setTextSelection({ from, to: from + state.doc.child(2).content.size });
  });
  await page.keyboard.press("ControlOrMeta+x");
  const plain = await page.evaluate(() => navigator.clipboard.readText());
  expect(plain).toBe(
    "Nobody expected it to last the winter. By spring there was a list of families[2] who wanted to come.[3]\n\n[2] [source missing], 12.\n[3] [source missing].",
  );
  await expect(text(page).getByRole("img")).toHaveCount(1);
  await saved(page);
  await open(page, "/write/4");
  await intoText(page, isMobile);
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
  await expect(note).toHaveClass(/note-current/);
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
  // The first press selects it.
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(text(page).getByRole("img", { name: "Footnote 3" })).toHaveCount(0);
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

// --- keyboards that do not say which key it was, and whole words

/** One of each at every place: in the middle, at the end, at the start, side by side, and alone. */
const places = [
  line(words("Alpha beta"), footnote("one", cited(1)), words(" gamma delta")),
  line(words("Second line"), footnote("two", cited(1))),
  line(footnote("three", cited(1)), words("Third line")),
  line(words("Fourth"), footnote("four", cited(1)), footnote("five", cited(1)), words("x end")),
  line(words("Need"), needed("six", "Ask Ruth."), words(" more")),
  line(footnote("seven", cited(1))),
  line(words("Stop here"), { type: "stop", attrs: { id: "stop00000000", note: "" } }, words(" go")),
];
const openPlaces = async (page: Page) => {
  await open(page);
  await text(page).getByText("They sang.").click();
  await text(page).evaluate(
    (dom, doc) => {
      (dom as Dom).editor.commands.setContent(doc);
    },
    block("doc", ...places),
  );
  // So that what follows is a step of its own to undo.
  await page.waitForTimeout(600);
};
/** The cursor to this place in a paragraph, where a note counts as one letter. */
const put = async (page: Page, paragraph: number, offset: number, how: "cursor" | "note") => {
  await text(page).evaluate(
    (dom, [paragraph, offset, how]) => {
      const { editor } = dom as Dom;
      let pos = 1 + offset;
      for (let index = 0; index < paragraph; index++) pos += editor.state.doc.child(index).nodeSize;
      if (how === "note") editor.commands.setNodeSelection(pos);
      else editor.commands.setTextSelection(pos);
    },
    [paragraph, offset, how] as const,
  );
  await page.waitForTimeout(50);
};

/** What the page hears of a key on most of the keyboards that are on a screen. */
const unnamedKey = (page: Page) =>
  text(page).evaluate((dom) => {
    const init = { key: "Unidentified", keyCode: 229, bubbles: true, cancelable: true };
    dom.dispatchEvent(new KeyboardEvent("keydown", init));
  });

test("a word that is put together letter by letter after a note stays that word", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told to put a word together.");
  await openPlaces(page);
  const cdp = await page.context().newCDPSession(page);
  const compose = async (word: string) => {
    for (let length = 1; length <= word.length; length++) {
      const text = word.slice(0, length);
      await cdp.send("Input.imeSetComposition", {
        ...{ text, selectionStart: length, selectionEnd: length },
      });
      await page.waitForTimeout(30);
    }
    await cdp.send("Input.insertText", { text: word });
    await page.waitForTimeout(100);
  };
  // As every keyboard on an Android phone types.
  const all: [number, number, "cursor" | "note", string][] = [
    [0, 11, "cursor", "Alpha beta[*]hello gamma delta"],
    [1, 12, "cursor", "Second line[*]hello"],
    [2, 0, "cursor", "hello[*]Third line"],
    [3, 7, "cursor", "Fourth[*]hello[*]x end"],
    [4, 5, "cursor", "Need[?]hello more"],
    [5, 0, "note", "[*]hello"],
  ];
  for (const [paragraph, offset, how, expected] of all) {
    await put(page, paragraph, offset, how);
    await unnamedKey(page);
    await compose("hello");
    expect((await reads(page))[paragraph]).toBe(expected);
  }
  await put(page, 2, 6, "cursor");
  await compose("we");
  expect((await reads(page))[2]).toBe("hello[*]weThird line");
  await page.keyboard.press("ControlOrMeta+z");
  expect((await reads(page))[2]).toBe("hello[*]Third line");
  // Some name no key at all before the first letter.
  await put(page, 0, 10, "note");
  await compose("so ");
  expect((await reads(page))[0]).toBe("Alpha beta[*]so hello gamma delta");
  await saved(page);
  const response = await page.request.get("/api/pieces/3");
  const stored = JSON.stringify(((await response.json()) as { text: object }).text);
  expect(stored).not.toMatch(/\u2060|\\u2060/);
});

test("a word goes right after a note that was pressed, if no key comes before it", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told to put a word together.");
  await openPlaces(page);
  const cdp = await page.context().newCDPSession(page);
  for (const [name, paragraph, expected] of [
    ["Footnote 6", 5, "[*]hello"],
    ["Footnote 1", 0, "Alpha beta[*]hello gamma delta"],
    ["Source needed", 4, "Need[?]hello more"],
  ] as const) {
    await text(page).getByRole("img", { name, exact: true }).click();
    for (const word of ["h", "he", "hello"]) {
      const selection = { selectionStart: word.length, selectionEnd: word.length };
      await cdp.send("Input.imeSetComposition", { text: word, ...selection });
      await page.waitForTimeout(30);
    }
    await cdp.send("Input.insertText", { text: "hello" });
    await page.waitForTimeout(100);
    expect((await reads(page))[paragraph]).toBe(expected);
  }
});

test("on a keyboard that names no key, a note is selected first and then taken out", async ({
  page,
}) => {
  await openPlaces(page);
  const backspace = async () => {
    await unnamedKey(page);
    return text(page).evaluate((dom) => {
      const init = { inputType: "deleteContentBackward", bubbles: true, cancelable: true };
      return !dom.dispatchEvent(new InputEvent("beforeinput", init));
    });
  };
  await put(page, 0, 11, "cursor");
  expect(await backspace()).toBe(true);
  await expect(page.locator(".ProseMirror-selectednode")).toHaveCount(1);
  expect(await backspace()).toBe(true);
  expect((await reads(page))[0]).toBe("Alpha beta gamma delta");
});

test("what is typed or pasted once Backspace has selected a note spares it", async ({ page }) => {
  await openPlaces(page);
  await put(page, 0, 11, "cursor");
  const selected = page.locator(".ProseMirror-selectednode");
  await page.keyboard.press("Backspace");
  await expect(selected).toHaveCount(1);
  await page.keyboard.type("x");
  expect((await reads(page))[0]).toBe("Alpha beta[*]x gamma delta");
  await put(page, 1, 12, "cursor");
  await page.keyboard.press("Backspace");
  await expect(selected).toHaveCount(1);
  await text(page).evaluate((dom) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "on");
    const init = { clipboardData, bubbles: true, cancelable: true };
    dom.dispatchEvent(new ClipboardEvent("paste", init));
  });
  expect((await reads(page))[1]).toBe("Second line[*]on");
});

test("a word taken away with one key takes no note with it", async ({ page }) => {
  await openPlaces(page);
  const word = process.platform === "darwin" ? "Alt" : "Control";
  const back = `${word}+Backspace`;
  await put(page, 0, 12, "cursor"); // after the space that is after the note
  await page.keyboard.press(back);
  expect((await reads(page))[0]).toBe("Alpha beta[*]gamma delta");
  await page.keyboard.press(back);
  await expect(page.locator(".ProseMirror-selectednode")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+z");
  expect((await reads(page))[0]).toBe("Alpha beta[*] gamma delta");
  await put(page, 3, 9, "cursor"); // after the x
  await page.keyboard.press(back);
  expect((await reads(page))[3]).toBe("Fourth[*][*] end");
  await put(page, 4, 6, "cursor");
  await page.keyboard.press(back);
  expect((await reads(page))[4]).toBe("Need[?]more");
  await put(page, 0, 6, "cursor"); // before the word that is before the note
  for (let times = 0; times < 2; times++) await page.keyboard.press(`${word}+Delete`);
  expect((await reads(page))[0]).toBe("Alpha [*] gamma delta");
  await expect(page.locator(".ProseMirror-selectednode")).toHaveCount(1);
  // Nor what holds a place to come back to.
  await put(page, 6, 11, "cursor");
  await page.keyboard.press(back);
  await expect(text(page).locator(".stop")).toHaveCount(1);
  expect((await reads(page))[6]).toBe("Stop herego");
});

test("words that come without a key are put after a selected note", async ({ page }) => {
  await openPlaces(page);
  // As from a list of emoji, or spoken.
  await put(page, 0, 10, "note");
  await page.keyboard.insertText("😀");
  expect((await reads(page))[0]).toBe("Alpha beta[*]😀 gamma delta");
  await put(page, 4, 4, "note");
  await page.keyboard.insertText("said aloud");
  expect((await reads(page))[4]).toBe("Need[?]said aloud more");
  await put(page, 5, 0, "note");
  await page.keyboard.insertText("on");
  expect((await reads(page))[5]).toBe("[*]on");
  // More than one line of it, and a line break.
  await put(page, 1, 11, "note");
  await page.keyboard.insertText("one\ntwo");
  expect((await reads(page)).slice(1, 3)).toEqual(["Second line[*]one", "two"]);
  await put(page, 3, 0, "note");
  await text(page).evaluate((dom) => {
    const init = { inputType: "insertLineBreak", bubbles: true, cancelable: true };
    dom.dispatchEvent(new InputEvent("beforeinput", init));
  });
  const line = text(page).locator("p").nth(3);
  await expect(line.getByRole("img")).toHaveCount(1);
  await expect(line.locator("br:not(.ProseMirror-trailingBreak)")).toHaveCount(1);
});

test("what is drawn for a number is in no text, no copy and no search", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.clipboard);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openPlaces(page);
  await text(page).evaluate((dom) => {
    (dom as Dom).editor.chain().focus().selectAll().run();
  });
  await page.keyboard.press("ControlOrMeta+c");
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const all = (item?.types ?? []).map(async (type) => (await item?.getType(type))?.text());
    return (await Promise.all(all)).join("\n");
  });
  expect(copied).toContain("Alpha beta");
  expect(copied).not.toContain("\u2060");
  // The browser's own search looks through what is drawn.
  const finds = (words: string) =>
    page.evaluate((words) => {
      document.getSelection()?.removeAllRanges();
      return (window as unknown as { find: (words: string) => boolean }).find(words);
    }, words);
  expect(await finds("Alpha beta gamma")).toBe(true);
  expect(await finds("Need more")).toBe(true);
});

test("two notes side by side are two numbers, each with room for a finger", async ({ page }) => {
  await openPlaces(page);
  const [four, five] = await Promise.all(
    [4, 5].map(async (number) => {
      const note = text(page).getByRole("img", { name: `Footnote ${number}`, exact: true });
      const box = await note.boundingBox();
      if (box === null) throw new Error("no note");
      return box;
    }),
  );
  expect(four && five && five.x - (four.x + four.width)).toBeGreaterThanOrEqual(3);
  if (folder !== "") await page.screenshot({ path: `${folder}/footnotes-beside.png` });
  // Only there, and not where words are between them.
  await put(page, 3, 7, "cursor");
  await page.keyboard.type("on");
  const margin = await text(page)
    .getByRole("img", { name: "Footnote 5", exact: true })
    .evaluate((one) => getComputedStyle(one).marginInlineStart);
  expect(margin).toBe("0px");
});
