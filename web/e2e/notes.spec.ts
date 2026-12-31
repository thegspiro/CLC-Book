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
import { sql } from "./run";
import { longChapter, notedChapter, smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { intoText, pressForApp, without } from "./screen";
import { addSources, mixedSources } from "./sources";

/** Pictures to look at: SHOTS_DIR=somewhere npx playwright test notes */
const folder = process.env.SHOTS_DIR ?? "";

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
const details = (page: Page) => page.getByRole("region", { name: "Details" });
const lines = (page: Page) => page.getByRole("region", { name: "Footnotes" }).getByRole("listitem");
const note = (page: Page, name: string) => text(page).getByRole("img", { name, exact: true });

const unsure = footnote("unsure", cited(3));
unsure.attrs.unsure = true;
const noted = block(
  "doc",
  heading(1, "The first gathering", "gathering"),
  line(
    words("On a wet Sunday in October, eleven people carried folding chairs into a hall they had "),
    words("rented for the morning."),
    footnote("hall", cited(1, "12")),
  ),
  line(
    words("Nobody expected it to last the winter."),
    needed("winter", "Ruth said so on the phone."),
    words(" By spring there was a list of families"),
    footnote("family", said(words("A family could be one person. The list counted households."))),
    words(" who wanted to come."),
    footnote(
      "both",
      cited(2, "45-47"),
      said(words("But see")),
      cited(1, "3"),
      said(words("on the winter, which was "), words("not", "italic"), words(" cold.")),
    ),
  ),
  line(words("They sang."), unsure),
);
const HALL = "Thomas Avery, A Hall of Our Own (Harbor Press, 1988)";

/** With the sources that are there, as they have other numbers in each test. */
const citing = <T extends object>(one: T, ids: number[]): T =>
  JSON.parse(
    JSON.stringify(one).replace(
      /"source_id":(\d+)/g,
      (_, id: string) => `"source_id":${ids[Number(id) - 1] ?? 0}`,
    ),
  ) as T;
const book = smallBook.map((piece) =>
  piece.id === 3 ? { ...piece, text: noted, words: 45, sections: [] } : piece,
);
let ids: number[] = [];
test.beforeEach(async ({ page, setupUrl, stack }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setUp(page, setupUrl);
  ids = await addSources(page, mixedSources);
  await writeBook(stack.database, citing(book, ids));
});
const open = async (page: Page, path = "/write/3") => {
  await page.goto(path);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await expect(lines(page).first()).toContainText(HALL);
  await page.evaluate(() => document.fonts.ready);
};

test("the list, the number in the text, and the details lead to one another", async ({
  page,
  isMobile,
}) => {
  await open(page);
  await expect(lines(page)).toHaveCount(4);
  await expect(lines(page).nth(1)).toHaveText(
    "2. A family could be one person. The list counted households.",
  );
  await note(page, "Footnote 1").click();
  await expect(details(page).getByRole("heading", { name: "Footnote 1" })).toBeVisible();
  await expect(details(page).getByRole("textbox", { name: "Page" })).toHaveValue("12");
  await page.getByRole("button", { name: "Footnote 3, go to it in the text" }).click();
  await expect(details(page).getByRole("heading", { name: "Footnote 3" })).toBeVisible();
  // The letters go there, right after it. With a finger the keys come only for a tap.
  if (isMobile) await intoText(page, isMobile);
  await page.keyboard.type(" Then");
  await expect(text(page)).toContainText(/who wanted to come\.\u2060 Then/);
  await saved(page);
});

test("a page that is typed prints, is saved, and is one step to undo", async ({ page }) => {
  await open(page);
  await note(page, "Footnote 1").click();
  const field = details(page).getByRole("textbox", { name: "Page" });
  await field.fill("");
  await field.pressSequentially("45-47");
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 45–47.`);
  await saved(page);
  await page.reload();
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 45–47.`);
  await note(page, "Footnote 1").click();
  await details(page).getByRole("textbox", { name: "Page" }).press("End");
  await page.keyboard.type(", 50");
  await page.keyboard.press("Escape");
  await expect(text(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(details(page).getByRole("textbox", { name: "Page" })).toHaveValue("45-47");
  await saved(page);
});

test("the words of a note are written, looked after, and pasted as one paragraph", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.clipboard);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await note(page, "Footnote 2").click();
  const field = details(page).getByRole("textbox", { name: "Words of the footnote" });
  await field.locator("p").click({ clickCount: 3 });
  await page.keyboard.type("One ");
  await page.keyboard.press("ControlOrMeta+i");
  await page.keyboard.type("person");
  await page.keyboard.press("ControlOrMeta+i");
  await page.keyboard.press("Enter");
  await page.keyboard.type(" alone");
  await expect(lines(page).nth(1)).toHaveText("2. One person alone");
  await expect(lines(page).nth(1).locator("i")).toHaveText("person");
  await page.evaluate(() =>
    navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob(["<p>. <b>Two</b> of</p><h2>them</h2>"], { type: "text/html" }),
      }),
    ]),
  );
  await page.keyboard.press("ControlOrMeta+v");
  await expect(lines(page).nth(1)).toHaveText("2. One person alone. Two of them");
  await expect(field.locator("p")).toHaveCount(1);
  // Undo in the field is for the field, and in the text for all that was done there.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(lines(page).nth(1)).toHaveText("2. One person alone");
  await field.locator("p").click({ clickCount: 3 });
  await page.keyboard.press("Backspace");
  await expect(details(page).getByRole("alert")).toContainText("A footnote cannot be empty");
  await page.keyboard.press("Escape");
  await expect(field).toHaveText("A family could be one person. The list counted households.");
  await saved(page);
  const response = await page.request.get("/api/pieces/3");
  expect(JSON.stringify(await response.json())).toContain("The list counted households.");
});

test("a source that is needed becomes a footnote, with the keyboard alone", async ({ page }) => {
  await open(page);
  await note(page, "Source needed").click();
  await expect(
    details(page).getByRole("heading", { name: "Nobody expected it to last the winter." }),
  ).toBeVisible();
  await details(page).getByRole("button", { name: "Choose source" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Find a source" })).toBeFocused();
  await page.keyboard.type("harb");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Page" })).toBeFocused();
  await page.keyboard.type("5");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(details(page).getByRole("heading", { name: "Footnote 2" })).toBeVisible();
  await expect(details(page).getByRole("textbox", { name: "Page" })).toBeFocused();
  await expect(lines(page).nth(1)).toHaveText("2. Avery, A Hall of Our Own, 5.");
  await saved(page);
});

test("parts are added, moved and taken out, and each is a step to undo", async ({ page }) => {
  await open(page);
  await note(page, "Footnote 1").click();
  await details(page).getByRole("button", { name: "Add words" }).click();
  await page.keyboard.type("Not so");
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 12. Not so.`);
  await details(page).getByRole("button", { name: "Move part 2 up" }).click();
  await expect(lines(page).first()).toHaveText(`1. Not so ${HALL}, 12.`);
  await expect(details(page).getByRole("button", { name: "Move part 1 down" })).toBeFocused();
  await details(page).getByRole("button", { name: "Take out part 1" }).click();
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 12.`);
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 12. Not so.`);
  await saved(page);
});

test("in two windows the one that only reads has the notes too, and changes nothing", async ({
  page,
  context,
}) => {
  await open(page);
  await note(page, "Footnote 1").click();
  const other = await context.newPage();
  await other.setViewportSize({ width: 1280, height: 900 });
  await other.goto("/write/3");
  await expect(lines(other).first()).toContainText(HALL);
  await expect(text(other)).toHaveAttribute("contenteditable", "false");
  await note(other, "Footnote 1").click();
  await expect(details(other).getByRole("textbox", { name: "Page" })).toHaveJSProperty(
    "readOnly",
    true,
  );
  await expect(details(other).getByRole("button", { name: "Change source" })).toHaveCount(0);
  await other.getByRole("button", { name: "Continue here" }).click();
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  // The first one hears of it with what is typed there next, and lets nothing be typed any more.
  await details(page).getByRole("textbox", { name: "Page" }).fill("13");
  await expect(details(page).getByRole("textbox", { name: "Page" })).toHaveJSProperty(
    "readOnly",
    true,
  );
});

test("on paper the notes stand under the text, and nothing about them", async ({ page }) => {
  await open(page);
  await note(page, "Footnote 1").click();
  await page.emulateMedia({ media: "print" });
  await expect(lines(page).first()).toBeVisible();
  await expect(page.getByText("Not checked yet")).toBeHidden();
  await expect(page.getByText("How it will print")).toBeHidden();
  await expect(page.getByText("Ruth said so on the phone.")).toBeHidden();
  if (folder !== "") await page.screenshot({ path: `${folder}/notes-print.png`, fullPage: true });
});

test("an earlier version has its notes under it too", async ({ page }) => {
  await open(page);
  await page.getByRole("link", { name: "Earlier versions" }).click();
  await page.getByRole("button", { name: "Name the text as it is now" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Before");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await page
    .getByRole("link", { name: /Before/ })
    .first()
    .click();
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 12.`);
  await page.getByRole("button", { name: "Footnote 3, go to it in the text" }).click();
  await expect(page.getByRole("img", { name: "Footnote 3", exact: true })).toBeInViewport();
  expect(await axeViolations(page)).toEqual([]);
});

test("on a phone the details are over the page, and all of it is large enough", async ({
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
  await note(phone, "Footnote 1").tap();
  const sheet = phone.getByRole("dialog", { name: "Footnote 1" });
  await expect(sheet.getByRole("textbox", { name: "Page" })).toBeVisible();
  const small = await sheet.locator("button, a, input, select, [role=textbox]").evaluateAll((all) =>
    all
      .map((one) => ({ name: one.textContent, box: one.getBoundingClientRect() }))
      .filter(({ box }) => box.height < 44 || box.width < 44)
      .map(({ name }) => name),
  );
  expect(small).toEqual([]);
  expect(await overflow(phone)).toBe(0);
  await sheet.getByRole("button", { name: "Change source" }).tap();
  await phone.getByRole("option", { name: /Lantern/ }).tap();
  await phone.getByRole("button", { name: "Put it in the footnote" }).tap();
  await expect(sheet.getByRole("heading", { name: "The Lantern" })).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).tap();
  await expect(lines(phone).first()).toHaveText("1. The Lantern, September 1977, 12.");
  await saved(phone);
  await context.close();
  expect(problems).toEqual([]);
});

for (const width of [390, 820, 1280])
  test(`the notes and their details at ${width}, in every scheme`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    for (const scheme of ["light", "dark", "contrast"]) {
      await open(page);
      await page.evaluate((chosen) => {
        document.documentElement.dataset.scheme = chosen;
      }, scheme);
      const look = async (name: string) => {
        expect(await axeViolations(page), `${name} ${scheme}`).toEqual([]);
        expect(await overflow(page), `${name} ${scheme}`).toBe(0);
        if (folder !== "")
          await page.screenshot({ path: `${folder}/${name}-${scheme}-${width}.png` });
      };
      await look("text");
      for (const [name, which] of [
        ["one", "Footnote 1"],
        ["words", "Footnote 2"],
        ["parts", "Footnote 3"],
        ["unsure", "Footnote 4, not checked yet"],
        ["needed", "Source needed"],
      ] as const) {
        await note(page, which).click();
        await expect(
          page.getByRole("heading", { name: which.replace(/,.*/, ""), level: 2 }),
        ).toBeVisible();
        await look(name);
        if (width < 1088) await page.keyboard.press("Escape");
      }
      if (width < 1088) await note(page, "Source needed").click();
      await page.getByRole("button", { name: "Choose source" }).click();
      await look("choose");
      await page.keyboard.press("Enter");
      await look("choose-place");
    }
  });

test("a key takes no longer with 60 notes in a long chapter that are listed", async ({
  page,
  stack,
  browserName,
}) => {
  test.setTimeout(120_000);
  const times: Record<string, number> = {};
  for (const [name, chapter] of [
    ["without", longChapter],
    ["with", notedChapter],
  ] as const) {
    await page.goto("about:blank");
    await sql(`USE ${stack.database}; DELETE FROM pieces;`);
    // Another one, as this browser remembers what it had of the first.
    const id = name === "with" ? 2 : 1;
    const pieces = citing(chapter, ids).map((piece) => ({ ...piece, id }));
    await writeBook(stack.database, pieces);
    await page.goto(`/write/${id}`);
    await expect(text(page)).toHaveAttribute("contenteditable", "true");
    if (name === "with") await expect(lines(page).first()).toContainText(HALL);
    await text(page).locator("p").nth(3).click();
    const all: number[] = [];
    await page.evaluate(() => {
      const seen: number[] = [];
      Object.assign(window, { seen });
      document.addEventListener(
        "keydown",
        () => {
          const start = performance.now();
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => seen.push(performance.now() - start);
            channel.port2.postMessage(null);
          });
        },
        true,
      );
    });
    for (let key = 0; key < 120; key++) await page.keyboard.type("a", { delay: 15 });
    all.push(...(await page.evaluate(() => (window as unknown as { seen: number[] }).seen)));
    all.sort((a, b) => a - b);
    const at = (part: number) => all[Math.floor(all.length * part)] ?? 0;
    times[name] = at(0.5);
    process.stdout.write(
      `${name} notes, a key: middle ${at(0.5).toFixed(0)} ms, 95 in 100 ${at(0.95).toFixed(0)} ms\n`,
    );
    // See without.speed. What the notes add to it is measured everywhere.
    if (browserName !== "webkit") expect(at(0.95)).toBeLessThan(50);
  }
  expect(times.with).toBeLessThan((times.without ?? 0) + 10);
});

// --- a field, and what comes into it from elsewhere

const stored = async (page: Page) =>
  JSON.stringify(
    ((await (await page.request.get("/api/pieces/3")).json()) as { text: object }).text,
  );

test("what another device wrote into a note is not lost under the words that were there", async ({
  page,
  context,
}) => {
  await open(page);
  await note(page, "Source needed").click();
  const field = details(page).getByLabel("What you suspect, and where to look");
  await field.click();
  await page.keyboard.press("End");
  const other = await context.newPage();
  await other.setViewportSize({ width: 1280, height: 900 });
  await other.goto("/write/3");
  await other.getByRole("button", { name: "Continue here" }).click();
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  await note(other, "Source needed").click();
  const written = "All of this was written on the tablet.";
  await details(other).getByLabel("What you suspect, and where to look").fill(written);
  await saved(other);
  await other.goto("/sources");
  await other.close();
  await page.bringToFront();
  await page.keyboard.type("x");
  await expect(field).toHaveValue(written, { timeout: 15_000 });
  // What is typed next is still private, so it may not go into the text.
  await expect(field).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Yes.");
  await expect(field).toHaveValue(`${written} Yes.`);
  await page.waitForTimeout(300);
  await saved(page);
  expect(await stored(page)).toContain(`"${written} Yes."`);
});

test("the Undo button reaches the field that the cursor is in", async ({ page, browser }) => {
  const problems: string[] = [];
  const context = await browser.newContext({
    ...{ storageState: await page.context().storageState(), hasTouch: true, isMobile: true },
    ...{ baseURL: new URL(page.url()).origin, viewport: { width: 1280, height: 900 } },
  });
  watchFor(context, problems);
  const tablet = await context.newPage();
  await open(tablet);
  const undo = tablet.getByRole("button", { name: "Undo", exact: true });
  await note(tablet, "Footnote 1").tap();
  const place = details(tablet).getByRole("textbox", { name: "Page" });
  await place.tap();
  await tablet.keyboard.press("Control+End");
  await tablet.keyboard.type("345", { delay: 60 });
  await expect(lines(tablet).first()).toHaveText(`1. ${HALL}, 12345.`);
  await undo.tap();
  await expect(place).toHaveValue("12");
  await expect(place).toBeFocused();
  await tablet.keyboard.press("Control+End");
  await tablet.keyboard.type("6");
  await expect(lines(tablet).first()).toHaveText(`1. ${HALL}, 126.`);
  await note(tablet, "Footnote 2").tap();
  const field = details(tablet).getByRole("textbox", { name: "Words of the footnote" });
  await field.tap();
  await tablet.keyboard.press("Control+End");
  await tablet.keyboard.type(" More.", { delay: 60 });
  await expect(lines(tablet).nth(1)).toContainText("households. More.");
  await undo.tap();
  await expect(field).toHaveText("A family could be one person. The list counted households.");
  await tablet.keyboard.press("Control+End");
  await tablet.keyboard.type(" So.");
  await expect(lines(tablet).nth(1)).toHaveText(/households\. So\.$/);
  // What was undone is not in the field's own steps any more.
  await saved(tablet);
  await context.close();
  expect(problems).toEqual([]);
});

test("words that a footnote has no room for are not put in, and never seem to be", async ({
  page,
}) => {
  await open(page);
  await note(page, "Footnote 3").click();
  const words = details(page).getByRole("textbox", { name: "Words of the footnote, part 2" });
  await words.click();
  await page.keyboard.press("End");
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", " long words".repeat(1_000));
    document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  await expect(details(page).getByRole("alert")).toContainText("There is no room for all of this");
  await expect(words).toHaveText("But see");
  await page.keyboard.type(" also");
  await expect(words).toHaveText("But see also");
  await expect(details(page).getByRole("alert")).toHaveCount(0);
  await details(page).getByRole("textbox", { name: "Page" }).first().fill("9");
  await text(page).locator("p").last().click();
  await note(page, "Footnote 3").click();
  await expect(words).toHaveText("But see also");
  await expect(lines(page).nth(2)).toContainText("But see also");
});

test("Escape in the words of a note closes the sheet over the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await note(page, "Footnote 2").click();
  await page.getByRole("dialog").getByRole("textbox", { name: "Words of the footnote" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(text(page)).toBeFocused();
});

test("a link to a claim that is gone says so", async ({ page }) => {
  await open(page, "/write/3#gone00000000");
  await expect(page.getByText(/is not in the text any more/)).toBeVisible();
});

test("the kind of place moves with its source", async ({ page }) => {
  await open(page);
  await note(page, "Footnote 1").click();
  await details(page).getByRole("button", { name: "Add another source" }).click();
  await page.getByRole("option", { name: /Lantern/ }).click();
  await page.getByRole("button", { name: "Put it in the footnote" }).click();
  const kinds = details(page).getByRole("combobox", { name: "Kind of place" });
  await kinds.nth(1).selectOption("time");
  await details(page).getByRole("button", { name: "Move part 2 up" }).click();
  await expect(kinds.first()).toHaveValue("time");
  await expect(kinds.nth(1)).toHaveValue("page");
});

test("the notes are made beside the page, and on it if that cannot be", async ({ page }) => {
  const beside: string[] = [];
  page.on("worker", (worker) => beside.push(worker.url()));
  await open(page);
  expect(beside).toHaveLength(1);
  await page.route(/worker/i, (route) => route.abort());
  await page.reload();
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 12.`);
});

// --- Cite

const found = (page: Page) => page.getByRole("listbox", { name: "Sources" }).getByRole("option");
const cite = async (page: Page, what: string) => {
  await page.getByRole("button", { name: "Cite", exact: true }).click();
  await page.getByRole("menuitem", { name: what }).click();
};
/** The cursor right before the full stop that ends these words. */
const goBefore = async (page: Page, words: string) => {
  await text(page).getByText(words).click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
};
const plain = block("doc", line(words("They met on a Sunday.")), line(words("They sang.")));
const openPlain = async (page: Page, path = "/write/4") => {
  await page.goto(path);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).evaluate((dom, doc) => {
    (dom as HTMLElement & { editor: Editor }).editor.commands.setContent(doc);
  }, plain);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600); // so that what follows is a step of its own to undo
};

test("a source is cited with the keyboard alone, and the letters go on after it", async ({
  page,
}) => {
  await openPlain(page);
  await goBefore(page, "They met");
  await pressForApp(page, "f");
  await expect(page.getByRole("combobox", { name: "Find a source" })).toBeFocused();
  await page.keyboard.type("harb");
  await expect(found(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Page" })).toBeFocused();
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(text(page)).toBeFocused();
  await page.keyboard.type(" It rained.");
  await expect(lines(page)).toHaveText([`1. ${HALL}, 12.`]);
  await expect(text(page).locator("p").first()).toHaveText(
    /^They met on a Sunday\.\u2060 It rained\.$/,
  );
  // The one that was used last is the first one now, and the note after it counts from it.
  await pressForApp(page, "f");
  await expect(found(page).first()).toContainText("A Hall of Our Own");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(lines(page)).toHaveCount(2);
  await saved(page);
  await page.reload();
  await expect(lines(page).first()).toHaveText(`1. ${HALL}, 12.`);
});

test("two sources go into one new footnote, and a third one is added from the text", async ({
  page,
}) => {
  await openPlain(page);
  await goBefore(page, "They met");
  await cite(page, "Cite a source");
  const dialog = page.getByRole("dialog");
  await page.keyboard.type("harb");
  await expect(found(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await dialog.getByRole("textbox", { name: "Page" }).fill("12");
  await dialog.getByRole("button", { name: "Also cite another source" }).click();
  await expect(page.getByRole("combobox", { name: "Find a source" })).toBeFocused();
  await expect(dialog.getByRole("listitem")).toHaveText([/^A Hall of Our Own, page 12/]);
  expect(await axeViolations(page)).toEqual([]);
  expect(await overflow(page)).toBe(0);
  if (folder !== "") await page.screenshot({ path: `${folder}/several-find.png` });
  await page.keyboard.type("lantern");
  await expect(found(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  if (folder !== "") await page.screenshot({ path: `${folder}/several-place.png` });
  await dialog.getByRole("button", { name: "Put the footnote in" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(lines(page)).toHaveText([/^1\. .*, 12; .*Lantern/]);
  await expect(details(page).getByRole("group", { name: "Part 2" })).toBeVisible();

  // The cursor is right after it now, so Cite offers to add to it.
  if (folder !== "") {
    await page.getByRole("button", { name: "Cite", exact: true }).click();
    await page.screenshot({ path: `${folder}/several-menu.png` });
    await page.keyboard.press("Escape");
  }
  await cite(page, "Add a source to footnote 1");
  await expect(page.getByRole("dialog", { name: "Add to footnote 1" })).toBeVisible();
  await expect(found(page).first()).toBeVisible();
  await page.keyboard.press("Enter");
  await dialog.getByRole("textbox", { name: "Page" }).fill("99");
  await dialog.getByRole("button", { name: "Put it in the footnote" }).click();
  await expect(lines(page)).toHaveCount(1);
  await expect(lines(page).first()).toHaveText(/99\.$/);
  await saved(page);
  await page.reload();
  await expect(lines(page).first()).toHaveText(/, 12; .*99\.$/);
});

test("the line drops while a new source is made from Cite: nothing is lost or made twice", async ({
  page,
  context,
}) => {
  await openPlain(page);
  await saved(page);
  await goBefore(page, "They met");
  await cite(page, "Cite a source");
  await page.getByRole("combobox", { name: "Find a source" }).fill("Lamp oil");
  await page.getByRole("button", { name: "Add “Lamp oil” as a new source" }).click();
  const title = page.getByRole("textbox", { name: "Title of the book" });
  await expect(title).toHaveValue("Lamp oil");
  await title.fill("Lamp oil and bread");
  // The server gets it, and the answer does not come back.
  await page.route("**/api/sources", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  const save = page.getByRole("dialog").getByRole("button", { name: "Save" });
  await save.click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await page.unroute("**/api/sources");
  await context.setOffline(true);
  await save.click();
  await expect(save).toBeEnabled();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(title).toHaveValue("Lamp oil and bread");
  await context.setOffline(false);
  await save.click();
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Page" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(text(page).locator("p").first()).toHaveText(/^They met on a Sunday\.\u2060$/);
  await expect(lines(page)).toHaveText([/^1\. Lamp Oil and Bread/i]);
  await saved(page);
  const response = await page.request.get("/api/sources");
  const { sources } = (await response.json()) as { sources: { fields: { title?: string } }[] };
  expect(sources.filter(({ fields }) => fields.title === "Lamp oil and bread")).toHaveLength(1);
});

test("a note in one's own words, and the place of a source, from the menu", async ({ page }) => {
  await openPlain(page);
  await goBefore(page, "They sang.");
  await cite(page, "Explanatory note");
  const field = details(page).getByRole("textbox", { name: "Words of the footnote" });
  await expect(field).toBeFocused();
  await expect(text(page).getByRole("img")).toHaveCount(0);
  await page.keyboard.type("Without a piano.");
  await expect(note(page, "Footnote 1")).toBeVisible();
  await expect(lines(page)).toHaveText(["1. Without a piano."]);
  await page.keyboard.press("Escape");
  await expect(text(page)).toBeFocused();
  await page.keyboard.type(" Loudly.");
  await expect(text(page).locator("p").nth(1)).toHaveText(/^They sang\.\u2060 Loudly\.$/);
  await cite(page, "Source needed");
  await page.keyboard.type(" Then");
  await expect(text(page).locator("p").nth(1)).toHaveText(/ Loudly\.\u2060 Then$/);
  await saved(page);
  // Left empty, it is not there.
  await cite(page, "Explanatory note");
  await page.keyboard.press("Escape");
  await expect(text(page)).toBeFocused();
  await expect(text(page).getByRole("img")).toHaveCount(2);
});

/** All of it but a pixel, as WebKit has it with places between two. */
const whole = { ratio: 0.98 };
test("on a phone with its keyboard open, all of Cite is in reach", async ({ page, browser }) => {
  const problems: string[] = [];
  const context = await browser.newContext({
    ...{ storageState: await page.context().storageState(), hasTouch: true, isMobile: true },
    ...{ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 } },
  });
  watchFor(context, problems);
  const phone = await context.newPage();
  await openPlain(phone);
  // So much is left above the keys.
  await phone.setViewportSize({ width: 390, height: 430 });
  await goBefore(phone, "They met");
  await phone.getByRole("button", { name: "Cite", exact: true }).tap();
  if (folder !== "") await phone.screenshot({ path: `${folder}/cite-phone-menu.png` });
  for (const item of await phone.getByRole("menuitem").all())
    await expect(item).toBeInViewport(whole);
  const small = () =>
    phone.locator("button:visible, [role=option]:visible, select:visible").evaluateAll((all) =>
      all
        .map((one) => ({ name: one.textContent, box: one.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 44 || box.height < 44)
        .map(({ name }) => name),
    );
  expect(await small()).toEqual([]);
  await phone.getByRole("menuitem", { name: "Cite a source" }).tap();
  const search = phone.getByRole("combobox", { name: "Find a source" });
  await expect(search).toBeFocused();
  await expect(search).toBeInViewport(whole);
  await search.fill("harb");
  await expect(found(phone)).toBeInViewport(whole);
  expect(await small()).toEqual([]);
  await found(phone).tap();
  const place = phone.getByRole("dialog").getByRole("textbox", { name: "Page" });
  await expect(place).toBeFocused();
  await place.fill("12");
  const done = phone.getByRole("button", { name: "Put the footnote in" });
  await done.scrollIntoViewIfNeeded();
  await expect(done).toBeInViewport(whole);
  expect(await overflow(phone)).toBe(0);
  await done.tap();
  await expect(note(phone, "Footnote 1")).toBeInViewport();
  await expect(text(phone)).toBeFocused();
  await context.close();
  expect(problems).toEqual([]);
});

for (const scheme of ["light", "dark", "contrast"])
  for (const [width, height] of [
    [390, 844],
    [820, 1180],
    [1280, 800],
  ] as const)
    test(`Cite in ${scheme} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((chosen) => {
        const viewing = JSON.stringify({ scheme: chosen, followDevice: false });
        localStorage.setItem("clc.viewing.last", viewing);
      }, scheme);
      await open(page);
      await page.evaluate((chosen) => {
        document.documentElement.dataset.scheme = chosen;
      }, scheme);
      let number = 0;
      const look = async (name: string) => {
        await page.waitForTimeout(50);
        expect(await axeViolations(page)).toEqual([]);
        expect(await overflow(page)).toBe(0);
        const path = `${folder}/cite-${++number}-${name}-${scheme}-${width}.png`;
        if (folder !== "") await page.screenshot({ path });
      };
      await goBefore(page, "They sang.");
      await page.getByRole("button", { name: "Cite", exact: true }).click();
      await look("menu");
      await page.getByRole("menuitem", { name: "Cite a source" }).click();
      await look("find");
      await page.getByRole("combobox", { name: "Find a source" }).fill("Lamp oil");
      await look("none");
      await page.getByRole("button", { name: /^Add “Lamp oil”/ }).click();
      await expect(page.getByRole("textbox", { name: "Title of the book" })).toBeVisible();
      await look("new");
      await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
      await expect(page.getByRole("dialog").getByRole("textbox", { name: "Page" })).toBeFocused();
      await look("page");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await cite(page, "Explanatory note");
      await look("words");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Editing", exact: true }).click();
      await look("editing");
      // All that is above the page is in one row.
      if (width !== 390)
        expect((await page.locator(".tools").boundingBox())?.height).toBeLessThan(70);
    });
