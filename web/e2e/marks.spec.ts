import type { Editor } from "@tiptap/core";
import type { Page } from "@playwright/test";
import { block, heading, line, words } from "../src/writing/sampleText";
import { markedBook, writeBook, writtenBook } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { intoText, isPhone, pressForApp, toChapter, without } from "./screen";

type Dom = HTMLElement & { editor: Editor };

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
const chapters = (page: Page) => page.getByRole("navigation", { name: "Chapters" });
const details = (page: Page) => page.getByRole("region", { name: "Details" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const words_ = (page: Page, given: string) => text(page).getByText(given, { exact: true });
/** How far down the window something is. */
const down = async (page: Page, given: string) =>
  (await text(page).locator("p", { hasText: given }).first().boundingBox())?.y ?? NaN;

async function openPiece(page: Page, path = "/write/3") {
  await page.goto(path);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
}
async function stored(page: Page, id = 3): Promise<string> {
  return JSON.stringify(await (await page.request.get(`/api/pieces/${id}`)).json());
}
const inEditor = (page: Page) =>
  text(page).evaluate((dom) => JSON.stringify((dom as Dom).editor.getJSON()));
const cursor = (page: Page) =>
  text(page).evaluate((dom) => (dom as Dom).editor.state.selection.from);

test.beforeEach(async ({ page, setupUrl, stack, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
  await setUp(page, setupUrl);
  await writeBook(stack.database, markedBook);
});

test("another view keeps the cursor, the scroll, and the panels", async ({
  page,
  stack,
  browserName,
  isMobile,
}) => {
  test.skip(isPhone(page), without.sides);
  test.skip(browserName === "webkit" && isMobile, without.wheel);
  const long = Array.from({ length: 60 }, (_, at) =>
    line(words(`Line ${at}. ${"They carried the chairs in and out again. ".repeat(6)}`)),
  );
  await writeBook(stack.database, [
    {
      ...{ id: 90, kind: "chapter", title: "All of it", words: 3000 },
      text: block("doc", heading(1, "One", "one"), ...long),
    },
    // More than fits beside the page.
    ...Array.from({ length: 40 }, (_, at) => ({
      ...{ id: 100 + at, kind: "chapter" as const, title: `Another ${at}` },
    })),
  ]);
  await openPiece(page, "/write/90");
  await text(page).locator("p", { hasText: "Line 30." }).click();
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(200);
  await chapters(page).evaluate((side) => (side.scrollTop = 40));
  const place = await cursor(page);
  const at = await down(page, "Line 30.");
  const side = await chapters(page).evaluate((one) => one.scrollTop);
  expect(side).toBe(40);
  for (const key of ["9", "0", "Escape", "7", "0"]) {
    await (key === "Escape" ? page.keyboard.press(key) : pressForApp(page, key));
    await page.waitForTimeout(50);
    // Its lines may be divided at other places, but the one with the cursor stays.
    expect(Math.abs((await down(page, "Line 30.")) - at), key).toBeLessThan(40);
    expect(await cursor(page)).toBe(place);
    await expect(text(page)).toBeFocused();
  }
  await expect(page.locator("nav:visible, [role=toolbar], aside")).toHaveCount(0);
  await expect(details(page)).toHaveCount(0);
  await expect(page.getByText("All changes saved")).toBeVisible();
  await button(page, "Leave focus").click();
  expect(Math.abs((await down(page, "Line 30.")) - at)).toBeLessThan(2);
  expect(await chapters(page).evaluate((one) => one.scrollTop)).toBe(side);
  await button(page, "Editing").click();
  await pressForApp(page, "0");
  await page.reload();
  // The device remembers Editing, and not Focus.
  await expect(button(page, "Editing")).toHaveAttribute("aria-pressed", "true");
});

test("back after two weeks: what to come back to, here and in another chapter", async ({
  page,
  isMobile,
}) => {
  test.skip(isPhone(page), without.sides);
  await openPiece(page, "/write/4");
  const list = chapters(page).getByRole("region", { name: "Come back to" });
  await expect(list.getByRole("link")).toHaveText([
    /^The first gatheringTell how they got through/,
    /^Finding a homeAsk about the lease/,
    /^Finding a homeIn spring they moved/,
    /^Finding a homefour houses/,
    /^The roofLook up the final costIn 3\. The new building$/,
  ]);
  // The words typed just before go to the server first, as with any link.
  await text(page).click();
  await page.keyboard.type("Dug by hand.");
  await list.getByRole("link", { name: /second winter/ }).click();
  await expect(page).toHaveURL(/\/write\/3$/);
  await expect(details(page).getByRole("heading", { name: "Come back here" })).toBeVisible();
  await expect(details(page).getByLabel("What is left to do")).toHaveValue(/second winter/);
  await expect(text(page).locator(".stop-box")).toBeInViewport();
  await intoText(page, isMobile);
  expect(await stored(page, 4)).toContain("Dug by hand.");
  // The cursor is where the writing stopped.
  await page.keyboard.type(" They burned the chairs.");
  await saved(page);
  expect(await stored(page)).toContain(" They burned the chairs.");
  await list.getByRole("link", { name: /lease/ }).click();
  await expect(details(page).getByRole("heading", { name: "This section" })).toBeVisible();
  await expect(details(page).getByLabel("Come back: what is left to do")).toHaveValue(
    "Ask about the lease",
  );

  // Finished, it is gone from the list and from the outline.
  await details(page).getByRole("button", { name: "Finished" }).click();
  await expect(list.getByRole("link")).toHaveCount(4);
  await saved(page);
  await page.goto("/outline");
  await expect(page.getByText(/4 places to come back to/)).toBeVisible();
});

test("the counts are those of the outline, and of the server's own reading", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  await openPiece(page);
  await button(page, "Editing").click();
  const list = chapters(page).getByRole("region", { name: "Your marks" });
  await expect(list.getByRole("button")).toHaveText([
    "Re-edit4",
    "Come back to5",
    "I like this3",
    "Source needed0",
    "Suggested changes0",
  ]);
  await words_(page, "four houses").click();
  await pressForApp(page, "4");
  await expect(list.getByRole("button", { name: /Re-edit/ })).toHaveText("Re-edit5");
  await pressForApp(page, "6");
  await page.keyboard.press("Escape");
  await expect(list.getByRole("button", { name: /Come back/ })).toHaveText("Come back to6");
  await saved(page);
  const outline = await page.request.get("/api/outline");
  const { totals } = (await outline.json()) as { totals: { come_back: number } };
  expect(totals.come_back).toBe(6);
  await list.getByRole("button", { name: /Re-edit/ }).click();
  await list.getByRole("link", { name: /It leaked/ }).click();
  await expect(page).toHaveURL(/\/write\/6$/);
  await expect(details(page).getByRole("heading", { name: "Re-edit" })).toBeVisible();
});

test("Stop here in Focus: a note, saved, and the writing goes on", async ({ page }) => {
  await openPiece(page);
  await words_(page, "four houses").click();
  await page.keyboard.press("End");
  await button(page, "Focus").click();
  await button(page, "Stop here").click();
  const note = page.getByRole("region", { name: "Come back here" }).getByRole("textbox");
  await expect(note).toBeFocused();
  await page.keyboard.type("Which street?");
  await page.keyboard.press("Escape");
  await expect(note).toHaveCount(0);
  await expect(button(page, "Leave focus")).toBeVisible();
  await page.keyboard.type(" None had a porch.");
  await saved(page);
  const text_ = await stored(page);
  expect(text_).toContain("Which street?");
  expect(text_).toContain(" None had a porch.");
  // A second one, without a note: writing on closes it.
  await pressForApp(page, "6");
  await expect(note).toBeFocused();
  await text(page).focus();
  await page.keyboard.type(" Not one.");
  await expect(note).toHaveCount(0);
  // One step to undo for each thing.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("toolbar")).toBeVisible();
});

test("in Focus trouble with saving is said, and the way to sign in comes", async ({ page }) => {
  await openPiece(page);
  await words_(page, "four houses").click();
  await button(page, "Focus").click();
  await page.route("**/api/pieces/3/text", (route) => route.abort());
  await page.keyboard.type("x");
  await expect(page.getByText(/Not saved yet: no connection/)).toBeVisible();
  await page.unroute("**/api/pieces/3/text");
  await page.context().clearCookies();
  await page.keyboard.type("y");
  await expect(page.getByRole("dialog").getByRole("button", { name: /Sign in/ })).toBeVisible({
    timeout: 45_000,
  });
});

test("copied words leave their mark behind, and cut ones take it to another chapter", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.clipboard);
  test.skip(isPhone(page), without.sides);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openPiece(page);
  await button(page, "Editing").click();
  await words_(page, "came to hear it").dblclick();
  await text(page).evaluate((dom) => {
    const { editor } = dom as Dom;
    let at = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.text === "came to hear it") at = pos;
    });
    editor.commands.setTextSelection({ from: at, to: at + 15 });
  });
  await page.keyboard.press("ControlOrMeta+c");
  const html = () =>
    page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      return item === undefined ? "" : (await item.getType("text/html")).text();
    });
  expect(await html()).toContain("came to hear it");
  expect(await html()).not.toContain("data-mark");
  // A note to have in the clipboard, which it must not be.
  const field = details(page).getByLabel("Note to yourself");
  await field.fill("Nobody else reads this");
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+x");
  expect(await html()).toContain('data-id="again2000000"');
  expect(await html()).not.toContain("Nobody else");
  await saved(page);
  expect(await stored(page)).not.toContain("again2000000");
  await chapters(page).getByRole("link", { name: "2. Breaking ground" }).click();
  await expect(page).toHaveURL(/\/write\/4$/);
  await text(page).click();
  await page.keyboard.press("ControlOrMeta+v");
  await saved(page);
  expect(await stored(page, 4)).toContain("again2000000");
  await expect(details(page).getByRole("heading", { name: "Re-edit" })).toBeVisible();
  await expect(field).toHaveValue("Nobody else reads this");
  // Deleted by hand, and pasted again: nothing is lost.
  for (let at = 0; at < 15; at++) await page.keyboard.press("Backspace");
  await saved(page);
  expect(await stored(page, 4)).not.toContain("again2000000");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(field).toHaveValue("Nobody else reads this");
  await saved(page);
  // Pasted once more, in a third chapter and after the page was loaded again, it is a copy.
  await openPiece(page, "/write/3");
  await text(page).click();
  await page.keyboard.press("ControlOrMeta+v");
  await saved(page);
  expect((await stored(page)).match(/came to hear it/g)).toHaveLength(1);
  expect(await stored(page)).not.toContain("again2000000");
});

test("in another browser a cut has its marks, and says that the notes are missing", async ({
  page,
  context,
  browserName,
}) => {
  if (browserName !== "webkit")
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openPiece(page);
  // Not with keys: Ctrl+A is the beginning of the line for the text on what Apple makes.
  await text(page).evaluate((dom) => (dom as Dom).editor.chain().focus().selectAll().run());
  await page.keyboard.press("ControlOrMeta+x");
  await saved(page);
  await page.evaluate(() => {
    localStorage.clear();
  });
  await openPiece(page, "/write/4");
  await text(page).click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(
    page.getByText("The private notes stayed in the browser where you cut or copied this."),
  ).toBeVisible();
  await saved(page);
  expect(await stored(page, 4)).toContain("again2000000");
  expect(await axeViolations(page)).toEqual([]);
});

for (const late of [0, 1_200])
  test(`letters typed on the way to a mark in another chapter land there, ${late} ms`, async ({
    page,
  }) => {
    test.skip(isPhone(page), without.keys);
    await openPiece(page, "/write/4");
    const list = chapters(page).getByRole("region", { name: "Come back to" });
    const link = list.getByRole("link", { name: /second winter/ });
    await link.waitFor();
    await page.route("**/api/pieces/3/editing", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, late));
      await route.continue();
    });
    await link.click();
    await page.keyboard.type(" They burned the chairs.", { delay: 15 });
    await expect(text(page)).toContainText("The second winter was harder. They burned the chairs.");
    await expect(text(page).locator(".stop-box")).toHaveText(/second winter/);
    await saved(page);
    expect(await stored(page)).toContain(" They burned the chairs.");
  });

test("marked words written anew, letter by letter, stay marked", async ({ page }) => {
  await openPiece(page);
  await button(page, "Editing").click();
  const select = (words: string) =>
    text(page).evaluate((dom, words) => {
      const { editor } = dom as Dom;
      let at = 0;
      editor.state.doc.descendants((node, pos) => {
        const index = (node.text ?? "").indexOf(words);
        if (index !== -1) at = pos + index;
      });
      editor
        .chain()
        .focus()
        .setTextSelection({ from: at, to: at + words.length })
        .run();
    }, words);
  const mark = text(page).locator('[data-id="again2000000"]');
  await select("came to hear it");
  await page.keyboard.type("stopped by for tea");
  await expect(mark).toHaveText("stopped by for tea");
  await select("tea");
  await page.keyboard.type("x");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("bread and jam");
  await expect(mark).toHaveText("stopped by for bread and jam");
  if (!isPhone(page))
    await expect(details(page).getByRole("heading", { name: "Re-edit" })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" again");
  await expect(mark).toHaveText("stopped by for bread and jam");
  await saved(page);
  expect(await stored(page)).toContain("bread and jam");
});

test("the first Backspace where the writing stopped does not take the stop away", async ({
  page,
  isMobile,
}) => {
  await openPiece(page, "/write/4");
  await toChapter(page, /second winter/);
  await expect(text(page).locator(".stop-box")).toBeVisible();
  await intoText(page, isMobile);
  for (const key of ["Backspace", "Delete", "ControlOrMeta+Backspace"]) {
    await page.keyboard.press(key);
    await expect(text(page).locator(".stop-box")).toHaveText(/second winter/);
  }
  await page.keyboard.press("Backspace");
  await saved(page);
  expect(await stored(page)).toMatch(/second winter\./);
  expect(await stored(page)).not.toContain("was harder.");
});

test("on paper nothing is left of the room for the names", async ({ page }) => {
  await openPiece(page);
  const boxes = () =>
    text(page).evaluate((dom) =>
      [...dom.children]
        .filter((one) => /^(P|H2|H3)$/.test(one.tagName))
        .map((one) => {
          const style = getComputedStyle(one);
          const { x, y, height, width } = one.getBoundingClientRect();
          const left = x + parseFloat(style.paddingLeft);
          return [left, y - dom.getBoundingClientRect().y, height, width - (left - x)].map(
            Math.round,
          );
        }),
    );
  await page.emulateMedia({ media: "print" });
  const plain = await boxes();
  await page.emulateMedia({ media: "screen" });
  await button(page, "Editing").click();
  await page.emulateMedia({ media: "print" });
  expect(await boxes()).toEqual(plain);
});

test("only the title and the text are printed, and no note from anywhere", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  /** All words and boxes that would be on paper, but for the text itself. */
  const others = () =>
    page.evaluate(() => {
      const seen: string[] = [];
      for (const one of document.querySelectorAll<HTMLElement>("body *")) {
        if (one.closest(".text, .page-title h1") !== null) continue;
        const own = [...one.childNodes].some((n) => n.nodeType === 3 && n.nodeValue?.trim());
        const isShown = one.checkVisibility({ visibilityProperty: true });
        if (isShown && (own || one.matches("input, textarea, button, img, svg")))
          seen.push(`${one.className}: ${one.textContent.slice(0, 60)}`);
      }
      return seen;
    });
  const check = async (what: string) => {
    await page.emulateMedia({ media: "print" });
    expect(await others(), what).toEqual([]);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(text(page).getByText("In spring they moved.")).toBeVisible();
    await expect(text(page).locator(".mark-labels:visible, .stop-box:visible")).toHaveCount(0);
    await page.emulateMedia({ media: "screen" });
  };
  await openPiece(page);
  const list = chapters(page).getByRole("region", { name: "Come back to" });
  await expect(list.getByText("Look up the final cost")).toBeVisible();
  await check("Writing");
  await list.getByRole("link", { name: /second winter/ }).click();
  await expect(details(page).getByLabel("What is left to do")).toHaveValue(/second winter/);
  await check("the note beside the text");
  await button(page, "Editing").click();
  await chapters(page)
    .getByRole("button", { name: /^Come back to/ })
    .click();
  await check("Editing");
  await button(page, "Focus").click();
  await button(page, "Stop here").click();
  await expect(page.locator(".mark-strip")).toBeVisible();
  await check("Focus, with the note over the page");
  await button(page, "Leave focus").click();
  for (const [width, name] of [
    [390, "Chapters"],
    [820, "Show details"],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await button(page, name).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await check(`the panel over the page at ${width}`);
    await page.keyboard.press("Escape");
  }
});

test("the server reads the marks of a text as the page does", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  await openPiece(page);
  const answer = await page.request.get("/api/outline/marks");
  const { pieces } = (await answer.json()) as { pieces: { id: number; marks: object[] }[] };
  // The list in the page says of the open piece what it reads there, and of it from elsewhere
  // what the server says.
  const said = async () => {
    const list = chapters(page).getByRole("region", { name: "Your marks" });
    const all: string[][] = [];
    for (const name of [/^Re-edit/, /^Come back to/, /^I like this/]) {
      const kind = list.getByRole("button", { name });
      if ((await kind.getAttribute("aria-expanded")) !== "true") await kind.click();
      all.push(await list.locator(".place-marked b, .place-words:nth-child(2)").allTextContents());
      await kind.click();
    }
    return all.map((one) => one.map((words) => words.trim()));
  };
  await button(page, "Editing").click();
  await expect(chapters(page).locator('[aria-busy="true"]')).toHaveCount(0);
  const here = await said();
  await openPiece(page, "/write/4");
  await expect(chapters(page).locator('[aria-busy="true"]')).toHaveCount(0);
  await expect.poll(said).toEqual(here);
  expect(pieces.find(({ id }) => id === 3)?.marks.length).toBeGreaterThan(5);
});

test("marked words dragged to another place stay marked", async ({ page }) => {
  await openPiece(page);
  await button(page, "Editing").click();
  await words_(page, "four houses").dblclick();
  await page.keyboard.press("Home");
  for (let at = 0; at < 15; at++) await page.keyboard.press("ArrowRight");
  for (let at = 0; at < 11; at++) await page.keyboard.press("Shift+ArrowRight");
  await words_(page, "four houses").dragTo(words_(page, "In spring they moved."), {
    targetPosition: { x: 3, y: 12 },
  });
  await expect
    .poll(async () => (await inEditor(page)).match(/"id":"back30000000"/g)?.length)
    .toBe(1);
  await expect(words_(page, "four houses")).toHaveCount(1);
  await saved(page);
});

test("a mark cannot be seen where it is not for the view, and never on paper", async ({
  page,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.devtools);
  await openPiece(page);
  const reEdit = words_(page, "came to hear it");
  const line_ = () => reEdit.evaluate((one) => getComputedStyle(one).textDecorationLine);
  expect(await line_()).toBe("none");
  const seen = () =>
    text(page)
      .locator(".mark-name")
      .evaluateAll((all) => all.filter((one) => one.getBoundingClientRect().width > 1).length);
  /** The words in the browser's own accessibility tree, which is what a screen reader gets. */
  const tree = await page.context().newCDPSession(page);
  const heard = async () => {
    const { nodes } = await tree.send("Accessibility.getFullAXTree");
    return nodes
      .filter(({ ignored, role }) => !ignored && role?.value === "StaticText")
      .map(({ name }) => String(name?.value))
      .join("|");
  };
  expect(await seen()).toBe(0);
  await expect(text(page).locator(".mark-label:visible")).toHaveCount(3);
  // Nobody sees the names here, but whoever hears the page is told of them.
  expect(await heard()).toMatch(/Come back\|: the whole section/);
  expect(await heard()).toMatch(/Come back\|: “four houses”/);
  expect(await heard()).not.toMatch(/(Re-edit|I like this)\|[:,]/);
  await button(page, "Editing").click();
  expect(await heard()).toMatch(/Re-edit\|, 2 places/);
  expect(await line_()).toBe("underline");
  // By its name too, for whoever hears the page.
  await expect(text(page).getByText("Re-edit", { exact: true }).first()).toBeVisible();
  await page.emulateMedia({ media: "print" });
  expect(await line_()).toBe("none");
  await expect(
    text(page).locator(".mark-labels:visible, .stop-box:visible, .stop:visible"),
  ).toHaveCount(0);
  await page.emulateMedia({ media: "screen" });
  await button(page, "Focus").click();
  expect(await seen()).toBe(0);
  expect(await heard()).toMatch(/Come back\|: the whole section/);
  expect(await heard()).not.toMatch(/(Re-edit|I like this)\|[:,]/);
  await expect(text(page).locator(".mark-label:visible")).toHaveCount(3);
  await expect(text(page).locator(".stop-box:visible")).toHaveCount(1);
});

test("a first mark moves nothing in Writing", async ({ page, stack }) => {
  test.skip(isPhone(page), without.sides);
  await writeBook(stack.database, [{ ...writtenBook[2], id: 91 } as (typeof writtenBook)[0]]);
  await openPiece(page, "/write/91");
  const at = () => down(page, "Nobody expected");
  const before = await at();
  await text(page).getByText("Nobody expected").click();
  await pressForApp(page, "5");
  await expect(details(page).getByRole("heading", { name: "Come back" })).toBeVisible();
  expect(await at()).toBe(before);
  await text(page).getByText("The first gathering").click();
  await details(page).getByRole("button", { name: "Come back" }).click();
  await expect(text(page).locator("h2.marked-comeBack")).toHaveCount(1);
  expect(await at()).toBe(before);
});

for (const width of [390, 820, 1280])
  test(`a mark that is made right after a footnote is what the details show, at ${width}`, async ({
    page,
    stack,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await writeBook(stack.database, [{ ...writtenBook[2], id: 91 } as (typeof writtenBook)[0]]);
    await openPiece(page, "/write/91");
    await button(page, "Editing").click();
    const isBeside = width >= 1088;
    const shown = isBeside ? details(page) : page.getByRole("dialog");
    const show = async (name: string) => {
      if (!isBeside) await page.getByRole("button", { name: /details$/i }).click();
      await expect(shown.getByRole("heading", { name, level: 2 })).toBeVisible();
    };
    const close = async () => {
      if (!isBeside) await page.keyboard.press("Escape");
    };
    await text(page).evaluate((dom) => {
      const { editor } = dom as Dom;
      let after = 0;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "footnote") after = pos + 1;
      });
      editor.view.focus();
      editor.commands.setTextSelection(after);
    });
    await show("Footnote 1");
    await close();
    await page.getByRole("toolbar").getByRole("button", { name: "Re-edit" }).click();
    await show("Re-edit");
    await shown.getByRole("textbox", { name: "Note to yourself" }).fill("Look at this again");
    await expect(shown.getByRole("heading", { name: "Re-edit", level: 2 })).toBeVisible();
    await close();
    // A press shows what was pressed: the number its footnote, and the mark its note.
    await text(page).getByRole("img", { name: "Footnote 1" }).click();
    await expect(shown.getByRole("heading", { name: "Footnote 1", level: 2 })).toBeVisible();
    await close();
    await text(page).locator(".mark-label-reEdit").first().click();
    const note = isBeside ? shown : page.getByRole("region", { name: "Re-edit" });
    await expect(note.getByRole("textbox", { name: "Note to yourself" })).toHaveValue(
      "Look at this again",
    );
    await saved(page);
    expect(await stored(page, 91)).toContain("Look at this again");
  });

test("typing in 20,000 words with 300 marks stays under 50 ms a key", async ({
  page,
  stack,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.speed);
  test.setTimeout(120_000);
  const kinds = ["comeBack", "reEdit", "like"];
  let number = 0;
  const marked = (text: string) => {
    const type = kinds[number % 3] ?? "";
    const attrs = { id: `m${number++}`.padEnd(12, "x"), note: "Look at this again" };
    return { ...words(text), marks: [{ type, attrs }] };
  };
  const long = Array.from({ length: 20 }, (_, section) => [
    heading(1, `Part ${section + 1}`, `part${section}`),
    ...Array.from({ length: 15 }, (_, at) =>
      line(
        words(`Line ${at}. ${"They carried the chairs in and out again. ".repeat(4)}`),
        marked("They carried the chairs"),
        words(` in and out. ${"They carried the chairs in and out again. ".repeat(4)}`),
      ),
    ),
  ]).flat();
  await writeBook(stack.database, [
    { id: 90, kind: "chapter", title: "All of it", words: 20_000, text: block("doc", ...long) },
  ]);
  await openPiece(page, "/write/90");
  for (const view of ["Writing", "Editing"]) {
    await button(page, view).click();
    // In marked words, where the panel follows too.
    await text(page).locator("p").nth(140).locator("[data-mark]").click();
    await page.evaluate(() => {
      const times: number[] = [];
      Object.assign(window, { times });
      if ("timed" in window) return;
      Object.assign(window, { timed: true });
      document.addEventListener(
        "keydown",
        ({ timeStamp }) => {
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () =>
              (window as unknown as { times: number[] }).times.push(performance.now() - timeStamp);
            channel.port2.postMessage(null);
          });
        },
        { capture: true },
      );
    });
    await page.keyboard.type("They sang until it was dark, and then a while longer. ".repeat(4), {
      delay: 60,
    });
    const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
    times.sort((a, b) => a - b);
    const at = (part: number) => Math.round(times[Math.floor(times.length * part)] ?? 0);
    process.stdout.write(
      `${view}, a key: middle ${at(0.5)} ms, 95 in 100 ${at(0.95)} ms, slowest ${at(0.999)} ms\n`,
    );
    expect(times.length).toBeGreaterThan(200);
    expect(at(0.95)).toBeLessThan(50);
  }
});

// --- the text takes the focus

const bothKinds = ["reEdit", "comeBack"];
const wholly = (text: string) => ({
  ...words(text),
  marks: bothKinds.map((type) => ({ type, attrs: { id: type.padEnd(12, "0"), note: "" } })),
});
const placeToStop = (id: string) => ({
  type: "stop",
  attrs: { id: id.padEnd(12, "0"), note: "" },
});
const beginnings: Record<string, object[]> = {
  "a marked paragraph": [line(wholly("First words."))],
  "a marked section": [
    heading(1, "First words.", "first", {
      marks: bothKinds.map((kind) => ({ kind, id: kind.padEnd(12, "0"), note: "" })),
    }),
  ],
  "a marked line of a list": [block("bulletList", block("listItem", line(wholly("First words."))))],
  "a place to come back to": [line(placeToStop("begin"))],
  "an empty paragraph": [line()],
  "a scene break": [{ type: "sceneBreak" }],
};
const title = (page: Page) => page.getByRole("textbox", { name: /^Title of/ });
const allWords = (page: Page) =>
  text(page).evaluate((dom) => {
    const { doc } = (dom as Dom).editor.state;
    return doc.textBetween(0, doc.content.size, "|", "·");
  });
/** Presses Shift+Tab, as often as it takes, until the text has the focus. */
async function backToText(page: Page) {
  for (let at = 0; at < 12; at++) {
    await page.keyboard.press("Shift+Tab");
    if (await text(page).evaluate((dom) => document.activeElement === dom)) return;
  }
  throw new Error("the text never had the focus");
}

for (const [name, first] of Object.entries(beginnings))
  test(`Tab into a text that begins with ${name}: letters go where the cursor was`, async ({
    page,
    stack,
  }) => {
    test.skip(isPhone(page), without.sides);
    test.setTimeout(90_000);
    const content = [
      ...first,
      line(words("Middle words.")),
      line(words("Last."), placeToStop("end")),
    ];
    await writeBook(stack.database, [
      { id: 90, kind: "chapter", title: "All of it", text: block("doc", ...content), words: 5 },
    ]);
    await openPiece(page, "/write/90");
    const before = await allWords(page);
    /** Where the cursor is to be, and what the text says with a letter there. */
    const put = async (where: string) => {
      // On what comes first, which may be no line.
      if (where === "start") await title(page).press("Enter");
      return text(page).evaluate((dom, where) => {
        const { editor } = dom as Dom;
        const { doc } = editor.state;
        let at = where === "end" ? doc.content.size - 1 : -1;
        doc.descendants((node, pos) => {
          if (where === "start" && at === -1 && node.isTextblock) at = pos + 1;
          if (where === "middle" && node.text === "Middle words.") at = pos + 6;
        });
        if (where !== "start") editor.commands.setTextSelection(at);
        const [left, right] = [
          doc.textBetween(0, at, "|", "·"),
          doc.textBetween(at, doc.content.size, "|", "·"),
        ];
        const isAfterBreak = left !== "" && doc.resolve(at).parentOffset === 0;
        return `${left}${isAfterBreak && !left.endsWith("|") ? "|" : ""}Q${right}`;
      }, where);
    };
    const typed = async (what: string, expected: string) => {
      await expect(text(page), what).toBeFocused();
      await page.keyboard.type("Q");
      expect(await allWords(page), what).toBe(expected);
      await page.keyboard.press("ControlOrMeta+z");
      expect(await allWords(page), what).toBe(before);
    };
    for (const view of ["Writing", "Editing", "Focus"]) {
      await button(page, view).click();
      for (const where of ["start", "middle", "end"]) {
        const expected = await put(where);
        await title(page).click();
        await page.keyboard.press("Tab");
        await typed(`${view}, ${where}, Tab`, expected);
        if (view === "Focus") continue; // nothing comes after the text there
        await put(where);
        await details(page).getByRole("textbox").first().focus();
        await backToText(page);
        await typed(`${view}, ${where}, Shift+Tab`, expected);
      }
    }
  });

test("Shift+Tab from the note over the page in Focus", async ({ page, stack, isMobile }) => {
  const doc = block("doc", line(wholly("First words.")), line(words("Last.")));
  await writeBook(stack.database, [
    { id: 90, kind: "chapter", title: "All of it", text: doc, words: 3 },
  ]);
  await openPiece(page, "/write/90");
  await button(page, "Focus").click();
  await text(page).locator(".mark-label-comeBack").click();
  const note = page.getByRole("region", { name: "Come back" }).getByRole("textbox");
  await expect(note).toBeVisible();
  // With a finger it is only shown, or the keyboard would cover the words that were tapped.
  if (isMobile) await note.click();
  await expect(note).toBeFocused();
  await backToText(page);
  await page.keyboard.type("Q");
  expect(await allWords(page)).toBe("QFirst words.|Last.");
});

test("Tab, and at once Home: the letters go there", async ({ page, stack }) => {
  for (const [id, first] of [words("First words."), wholly("First words.")].entries()) {
    const doc = block("doc", line(first), line(words("Last.")));
    await writeBook(stack.database, [
      { id: 90 + id, kind: "chapter", title: "All of it", text: doc, words: 3 },
    ]);
    await openPiece(page, `/write/${90 + id}`);
    await text(page).getByText("First words.").click();
    await page.keyboard.press("End");
    await title(page).click();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Home");
    await page.keyboard.type("Q");
    await expect.poll(() => allWords(page)).toBe("QFirst words.|Last.");
  }
});

test("Tab into a long text shows the place where the cursor was", async ({ page, stack }) => {
  const long = Array.from({ length: 60 }, (_, at) =>
    line(words(`Line ${at}. ${"They carried the chairs in and out again. ".repeat(6)}`)),
  );
  for (const [id, first] of [line(words("First.")), line(wholly("First."))].entries()) {
    await writeBook(stack.database, [
      {
        ...{ id: 90 + id, kind: "chapter", title: "All of it", words: 3000 },
        text: block("doc", first, ...long),
      },
    ]);
    await openPiece(page, `/write/${90 + id}`);
    await text(page).locator("p", { hasText: "Line 40." }).click();
    await title(page).click();
    await expect(text(page).locator("p", { hasText: "Line 40." })).not.toBeInViewport();
    await page.keyboard.press("Tab");
    await expect(text(page).locator("p", { hasText: "Line 40." })).toBeInViewport();
    await page.keyboard.type("Q");
    await expect(text(page).locator("p", { hasText: "Line 40." })).toContainText("Q");
  }
});

test("a click or a drag into a text with labels goes where the pointer is", async ({
  page,
  stack,
}) => {
  const doc = block(
    "doc",
    line(wholly("First words.")),
    line(words("Middle words.")),
    line(words("Last."), placeToStop("end")),
  );
  await writeBook(stack.database, [
    { id: 90, kind: "chapter", title: "All of it", text: doc, words: 5 },
  ]);
  await openPiece(page, "/write/90");
  const chosen = () =>
    text(page).evaluate((dom) => {
      const { doc, selection } = (dom as Dom).editor.state;
      return doc.textBetween(selection.from, selection.to, "|", "·");
    });
  /** The edge of one letter in a line. */
  const point = async (given: string, letter: number) => {
    const { x, y } = await text(page).evaluate(
      (dom, [given, letter]) => {
        const walk = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) if (walk.currentNode.textContent === given) break;
        const range = document.createRange();
        range.setStart(walk.currentNode, letter);
        range.setEnd(walk.currentNode, letter + 1);
        const box = range.getBoundingClientRect();
        return { x: box.x + 1, y: box.y + box.height / 2 };
      },
      [given, letter] as const,
    );
    return [x, y] as const;
  };
  const drags: [from: [string, number], to: [string, number], chosen: string][] = [
    [["First words.", 0], ["Middle words.", 6], "First words.|Middle"],
    [["Middle words.", 6], ["First words.", 6], "words.|Middle"],
    [["First words.", 0], ["First words.", 5], "First"],
  ];
  for (const view of ["Writing", "Editing", "Focus"]) {
    await button(page, view).click();
    // The cursor was at the end, and must not hold anything there.
    await text(page).evaluate((dom) => (dom as Dom).editor.commands.setTextSelection(30));
    await title(page).click();
    await page.mouse.click(...(await point("Middle words.", 7)));
    await page.keyboard.type("Q");
    expect(await allWords(page), view).toBe("First words.|Middle Qwords.|Last.·");
    await page.keyboard.press("ControlOrMeta+z");
    for (const [from, to, result] of drags) {
      await title(page).click();
      await page.mouse.move(...(await point(...from)));
      await page.mouse.down();
      await page.mouse.move(...(await point(...to)), { steps: 5 });
      await page.mouse.up();
      expect(await chosen(), `${view}, ${result}`).toBe(result);
    }
    await page.mouse.dblclick(...(await point("Middle words.", 9)));
    expect(await chosen(), view).toBe("words");
  }
});

for (const width of [390, 820, 1280])
  test(`the views have no sideways scrolling, and nothing amiss for anyone, at ${width}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const check = async (what: string) => {
      expect(await overflow(page), what).toBe(0);
      expect(await axeViolations(page), what).toEqual([]);
      if (width > 820) return;
      const small = await page
        .locator("button:visible, .places-marked a:visible, .stop-box:visible")
        .evaluateAll((all) =>
          all
            .map((one) => ({ box: one.getBoundingClientRect(), name: one.textContent }))
            // The buttons for a view share an outline.
            .filter(({ box }) => box.width < 43.5 || box.height < 41.5)
            .map(({ name }) => name),
        );
      expect(small, what).toEqual([]);
    };
    for (const scheme of ["Light", "Dark", "High contrast"]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme }).check();
      await openPiece(page);
      if (scheme !== "Light") await button(page, "Writing").click();
      await page.evaluate(() => document.fonts.ready);
      await words_(page, "four houses").click();
      await check("Writing");
      await page.getByRole("button", { name: /^Style/ }).click();
      await check("the styles");
      await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
      await check("the keys");
      await page.keyboard.press("Escape");
      await button(page, "Editing").click();
      await words_(page, "never asked").click();
      await check("Editing");
      if (width < 1088) {
        await text(page).locator(".mark-label-reEdit").first().click();
        await check("the note");
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: /details$/i }).click();
        await check("the details");
        await page.keyboard.press("Escape");
      }
      if (width < 768) {
        await button(page, "Chapters").click();
        await page
          .getByRole("button", { name: /^Re-edit/ })
          .last()
          .click();
        await check("the list");
        await page.keyboard.press("Escape");
      }
      await button(page, "Focus").click();
      await check("Focus");
      // Not between two words that the next scheme looks for.
      await text(page).locator("p", { hasText: "Nobody expected" }).click();
      await button(page, "Stop here").click();
      await check("Focus with a note");
      await saved(page);
    }
  });
