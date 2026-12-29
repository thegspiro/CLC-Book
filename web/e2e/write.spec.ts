import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Editor } from "@tiptap/core";
import type { Page } from "@playwright/test";
import { countWords } from "../src/writing/reading";
import { schema } from "../src/writing/schema";
import { longChapter, notedChapter, writeBook, writtenBook } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { run } from "./run";
import { deviceHere, intoText, isPhone, toChapter, without } from "./screen";

type Dom = HTMLElement & { editor: Editor };

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
const chapters = (page: Page) => page.getByRole("navigation", { name: "Chapters" });
const details = (page: Page) => page.getByRole("region", { name: "Details" });
const tool = (page: Page, name: string) =>
  page.getByRole("toolbar", { name: "Text" }).getByRole("button", { name, exact: true });

async function openPiece(page: Page, path = "/write/3") {
  await page.goto(path);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
}
/** The text on the server. */
async function stored(page: Page, id = 3) {
  const response = await page.request.get(`/api/pieces/${id}`);
  return (await response.json()) as { text: { content: { type: string }[] }; title: string };
}
const inEditor = (page: Page) =>
  text(page).evaluate((dom) => (dom as Dom).editor.getJSON() as { content: { type: string }[] });

/** As the browser does it, from a clipboard with these on it. */
const paste = (page: Page, data: Record<string, string>) =>
  text(page).evaluate((dom, data) => {
    const clipboardData = new DataTransfer();
    for (const [type, words] of Object.entries(data)) clipboardData.setData(type, words);
    dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  }, data);

/** What the server says of these texts: how many words, or why it would refuse it. */
async function checked(texts: object[]): Promise<(number | string)[]> {
  const folder = await mkdtemp(join(tmpdir(), "clcbook-texts-"));
  try {
    const file = join(folder, "texts.json");
    await writeFile(file, JSON.stringify(texts));
    const script = `
import json, sys, traceback
from clcbook.writing.document import DocumentError, check, count_words
def look(text):
    try:
        return count_words(check(text))
    except DocumentError as why:
        # The last two steps say which rule it was.
        return " ".join(step.line for step in traceback.extract_tb(why.__traceback__)[-3:])
print(json.dumps([look(text) for text in json.load(open(sys.argv[1]))]))`;
    const server = fileURLToPath(new URL("../../server", import.meta.url));
    const printed = await run(process.env.E2E_PYTHON ?? "", ["-c", script, file], { cwd: server });
    return JSON.parse(printed) as (number | string)[];
  } finally {
    await rm(folder, { recursive: true });
  }
}

test.beforeEach(async ({ page, setupUrl, stack, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 900 });
  await setUp(page, setupUrl);
  await writeBook(stack.database, writtenBook);
});

test("from the outline to a section, typing, and back where it was left", async ({
  page,
  isMobile,
}) => {
  test.skip(isPhone(page), without.sides);
  await page.goto("/");
  await expect(page).toHaveURL(/\/outline$/); // nothing was written here yet
  await page.getByRole("link", { name: "Finding a home", exact: true }).click();
  await intoText(page, isMobile);
  await expect(details(page).getByRole("heading", { name: "Finding a home" })).toBeVisible();
  await expect(page).toHaveURL(/\/write\/3$/);
  await page.keyboard.type("Slowly ");
  await expect(page.getByText("Not saved yet")).toBeVisible();
  await expect(chapters(page).getByRole("link", { name: "Slowly Finding a home" })).toBeVisible();
  await saved(page);
  expect(JSON.stringify((await stored(page)).text)).toContain("Slowly Finding a home");

  // Renaming does not end what the text is open with.
  await page.getByRole("textbox", { name: "Title of the chapter" }).fill("A hall of our own");
  await page.keyboard.press("Enter");
  await expect(text(page)).toBeFocused();
  await expect(chapters(page).getByRole("link", { name: "1. A hall of our own" })).toBeVisible();
  await expect.poll(async () => (await stored(page)).title).toBe("A hall of our own");
  await page.keyboard.type("At first, ");
  await saved(page);
  expect(JSON.stringify((await stored(page)).text)).toContain("At first, The first gathering");

  await text(page).getByText("The second winter").click();
  const place = () => text(page).evaluate((dom) => (dom as Dom).editor.state.selection.from);
  const left = await place();
  await page.waitForTimeout(1_000);
  await page.goto("/");
  await expect(text(page).getByText("The second winter")).toBeInViewport();
  await intoText(page, isMobile);
  await expect(details(page).getByRole("heading", { name: "What they carried" })).toBeVisible();
  await expect(text(page).getByText("The second winter")).toBeInViewport();
  expect(await place()).toBe(left);
});

test("a link saves the last words first, and lets go of the piece", async ({ page, isMobile }) => {
  await openPiece(page);
  await intoText(page, isMobile);
  await page.keyboard.type("Long ago. ");
  await toChapter(page, "2. Breaking ground");
  await expect(page.getByRole("textbox", { name: "Title of the chapter" })).toHaveValue(
    "Breaking ground",
  );
  await intoText(page, isMobile);
  expect(JSON.stringify((await stored(page)).text)).toContain("Long ago. ");
  // It was let go of, so it opens again without a question.
  await toChapter(page, "1. A rented hall");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
});

const sentence =
  "He came in the spring of that year, and nobody asked who had sent for him, or why it took so long to write it all down again.";
/** Ways to a chapter, each from its own page, up to the press itself. */
const waysIn: [string, number, (page: Page, isMobile: boolean) => Promise<() => Promise<void>>][] =
  [
    [
      "a click on a chapter",
      4,
      async (page) => {
        await openPiece(page);
        await page.keyboard.type("Long ago. "); // so that the link waits for the save
        return () => chapters(page).getByRole("link", { name: "2. Breaking ground" }).click();
      },
    ],
    [
      "Enter on a chapter",
      4,
      async (page) => {
        await openPiece(page);
        await chapters(page).getByRole("link", { name: "2. Breaking ground" }).focus();
        return () => page.keyboard.press("Enter");
      },
    ],
    [
      "the outline",
      4,
      async (page) => {
        await page.goto("/outline");
        const link = page.getByRole("link", { name: "Breaking ground", exact: true });
        await link.waitFor();
        return () => link.click();
      },
    ],
    [
      "Back",
      4,
      async (page, isMobile) => {
        await openPiece(page, "/write/4");
        await chapters(page).getByRole("link", { name: "1. A rented hall" }).click();
        await expect(text(page)).toContainText("The first gathering");
        await intoText(page, isMobile);
        // The browser takes a moment to go back, and until then this is still the first chapter,
        // whose text rightly gets what is typed.
        return () =>
          page.evaluate(
            () =>
              new Promise<void>((resolve) => {
                const gone = () => {
                  resolve();
                };
                window.addEventListener("popstate", gone, { once: true });
                history.back();
              }),
          );
      },
    ],
    [
      "a section of another chapter",
      3,
      async (page) => {
        await page.goto("/outline");
        const link = page.getByRole("link", { name: /Finding a home$/ });
        await link.waitFor();
        return () => link.click();
      },
    ],
  ];
for (const [way, id, prepare] of waysIn)
  test(`every letter typed after ${way} is in the text, however slowly it opens`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isPhone(page), without.keys);
    test.setTimeout(60_000);
    for (const late of [0, 200, 1_200]) {
      const go = await prepare(page, isMobile);
      await page.route(`**/api/pieces/${id}/editing`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, late));
        await route.continue();
      });
      const typed = `${late}: ${sentence} `;
      await go();
      await page.keyboard.type(typed, { delay: 15 });
      await expect(text(page)).toContainText(typed.trim());
      await expect(text(page)).toBeFocused();
      if (id === 3) await expect(text(page).locator("h2").last()).toContainText(typed.trim());
      await saved(page);
      expect(JSON.stringify((await stored(page, id)).text)).toContain(typed);
      await page.unroute(`**/api/pieces/${id}/editing`);
    }
  });

test("two lines typed while a chapter opens are one step back", async ({ page }) => {
  test.skip(isPhone(page), without.keys);
  await openPiece(page);
  await page.route("**/api/pieces/4/editing", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
  await chapters(page).getByRole("link", { name: "2. Breaking ground" }).click();
  await page.keyboard.type("They dug");
  await page.keyboard.press("Enter");
  await page.keyboard.type("all day");
  await expect(text(page).locator("> p")).toHaveText(["They dug", "all day"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(text(page)).toHaveText("");
});

test("what is typed for a chapter that is open elsewhere is shown, and goes on in it", async ({
  page,
}) => {
  test.skip(isPhone(page), without.keys);
  await openPiece(page, "/write/4");
  const second = await page.context().newPage();
  await openPiece(second);
  // Only a sentence that has begun by then is still listened to.
  let begin: () => void = () => undefined;
  const begun = new Promise<void>((resolve) => {
    begin = resolve;
  });
  await second.route("**/api/pieces/4/editing", async (route) => {
    await begun;
    await route.continue();
  });
  await chapters(second).getByRole("link", { name: "2. Breaking ground" }).click();
  await second.keyboard.type("Nothing");
  begin();
  await second.keyboard.type(" of this is lost.", { delay: 60 });
  await expect(second.getByText(`This is open on ${await deviceHere(page)}`)).toBeVisible();
  await expect(second.getByText("Nothing of this is lost.")).toBeVisible();
  await expect(text(second)).toHaveText("");
  expect(await axeViolations(second)).toEqual([]);
  await second.getByRole("button", { name: "Continue here" }).click();
  await expect(text(second)).toHaveText("Nothing of this is lost.");
  await saved(second);
});

test("letters for a chapter nobody goes to after all are shown, and go into no other", async ({
  page,
}) => {
  test.skip(isPhone(page), without.keys);
  await openPiece(page);
  await text(page).getByText("In spring they moved").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Long ago.");
  let answer: () => void = () => undefined;
  const waits = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/pieces/3/text", async (route) => {
    await waits;
    await route.continue();
  });
  const next = chapters(page).getByRole("link", { name: "2. Breaking ground" });
  await next.click();
  await page.keyboard.type("for two ");
  await chapters(page).getByRole("link", { name: "Finding a home" }).click();
  await page.keyboard.type("Here. ");
  await expect(text(page).locator("h2").last()).toHaveText("Here. Finding a home");
  await expect(page.getByText(/^You typed this for “2\. Breaking ground”/)).toBeVisible();
  await expect(page.locator(".held-words")).toHaveText("for two ");
  expect(await axeViolations(page)).toEqual([]);
  answer();
  await saved(page);
  expect(JSON.stringify((await stored(page, 3)).text)).not.toContain("for two");
  // There it goes in when it is asked to, as one step, and the keys go on in the text.
  await next.click();
  await expect(text(page)).toHaveText("");
  await page.getByRole("button", { name: "Put it in here" }).click();
  await expect(page.locator(".held-words")).toHaveCount(0);
  await page.keyboard.type("more");
  await expect(text(page)).toHaveText("for two more");
  await saved(page);
});

for (const [width, height] of [
  [1280, 800],
  [390, 780],
] as const)
  test(`the notice about such letters covers no line that is written in, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openPiece(page);
    await page.route("**/api/pieces/3/text", () => undefined);
    const caret = () =>
      page.evaluate(() => {
        const { editor } = document.querySelector(".text") as unknown as Dom;
        return editor.view.coordsAtPos(editor.state.selection.head).top;
      });
    const below = () =>
      page.evaluate(() =>
        Math.max(
          ...[...document.querySelectorAll(".called-off, .tools")].map(
            (one) => one.getBoundingClientRect().bottom,
          ),
        ),
      );
    const line = text(page).getByText("The second winter was harder");
    await line.click();
    // To the top, under the buttons, where the notice comes.
    await line.evaluate((one) => {
      window.scrollBy(0, one.getBoundingClientRect().top - (innerWidth > 768 ? 135 : 75));
    });
    await page.keyboard.type("Long ");
    await page.evaluate(() => {
      const link = document.createElement("a");
      link.href = "/write/4";
      document.querySelector(".app")?.append(link);
      link.click();
      link.remove();
    });
    await page.locator("h1").evaluate((one) => {
      one.focus({ preventScroll: true });
    });
    await page.keyboard.type("for two");
    // The browser tells of the last move of the cursor in its own time, which can be only now.
    // From then on the editor takes the text for left, and does not scroll by itself.
    await page.evaluate(() => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    await line.evaluate((one) => {
      one.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await expect(page.locator(".held-words")).toHaveText("for two");
    await expect.poll(async () => (await caret()) - (await below())).toBeGreaterThan(0);
    // And so while writing goes on, also upwards.
    await text(page).focus();
    for (let up = 0; up < 6; up++) {
      await page.keyboard.press("ArrowUp");
      expect((await caret()) - (await below())).toBeGreaterThan(0);
    }
    await page.getByRole("button", { name: "Close" }).click();
    await page.keyboard.type("q");
    await expect(text(page)).toContainText("q");
    await expect(text(page)).toBeFocused();
  });

test("a letter whose accent is typed first is held while a chapter opens", async ({
  page,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.devtools);
  test.skip(isPhone(page), without.keys);
  await openPiece(page);
  await page.route("**/api/pieces/4/editing", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
  await chapters(page).getByRole("link", { name: "2. Breaking ground" }).click();
  await page.keyboard.type("caf");
  // As Chromium on Linux tells of the two keys, when no field has the focus.
  const keys = await page.context().newCDPSession(page);
  const send = (type: "rawKeyDown" | "char" | "keyUp", key: string, more: object = {}) =>
    keys.send("Input.dispatchKeyEvent", { type, key, ...more });
  await send("rawKeyDown", "Dead", { code: "Quote" });
  await send("keyUp", "Dead", { code: "Quote" });
  await send("rawKeyDown", "e", { code: "KeyE" });
  await send("char", "é", { code: "KeyE", text: "é" });
  await send("keyUp", "e", { code: "KeyE" });
  await page.keyboard.type("s");
  await expect(text(page)).toHaveText("cafés");
  await saved(page);
});

test("Word and web pages are pasted clean, a table as paragraphs, and nothing is blocked", async ({
  page,
}) => {
  await openPiece(page, "/write/4");
  await paste(page, {
    "text/html": `<html><head><style>p.MsoNormal{color:red}</style></head><body style='color:blue'>
      <h1 style="font-size:20pt">Digging</h1>
      <p class=MsoNormal style='margin:0;font-family:Calibri'>They <b>dug</b> and <i style="color:red">dug</i>.
      <img src="https://example.org/x.png" style="width:1px" onerror="alert(1)"><a href="https://example.org">here</a></p>
      <p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>1.<span>&nbsp;</span></span>Dig</p>
      <blockquote style="border:1px">Deep</blockquote>
      <table style="width:100%"><tr><td>Year</td><td>1977–1980</td></tr></table></body></html>`,
    "text/plain": "no",
  });
  expect((await inEditor(page)).content.map(({ type }) => type)).toEqual([
    ...["heading", "paragraph", "orderedList", "blockquote", "paragraph", "paragraph"],
  ]);
  await expect(text(page).locator("strong")).toHaveText("dug");
  await expect(text(page).locator("em")).toHaveText("dug");
  // On an iPhone or iPad the editor itself leaves an empty one on each list.
  await expect(text(page).locator('[style]:not([style=""]), img, a')).toHaveCount(0);
  await saved(page);
  expect((await stored(page, 4)).text).toEqual(await inEditor(page));
});

test("a section that is cut and pasted keeps its status and note, and a copy gets its own id", async ({
  page,
}) => {
  await openPiece(page);
  const ids = () =>
    text(page)
      .locator("h2")
      .evaluateAll((all) => all.map((one) => one.getAttribute("data-id")));
  await text(page).getByText("The first gathering").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ControlOrMeta+x");
  await expect(text(page).locator("h2")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await ids()).toEqual(["home00000000", "gathering000"]);
  await page.keyboard.press("ControlOrMeta+v");
  await expect(text(page).locator("h2")).toHaveCount(3);
  expect(new Set(await ids()).size).toBe(3);
  await expect(text(page).locator('h2[data-status="ready"]')).toHaveCount(2);
  await saved(page);
});

test("a section is moved to another chapter with its status and note", async ({ page }) => {
  await openPiece(page);
  await text(page).getByText("The first gathering").click();
  await page.keyboard.press("Home");
  await text(page)
    .getByText("Finding a home")
    .click({ modifiers: ["Shift"], position: { x: 1, y: 9 } });
  await page.keyboard.press("ControlOrMeta+x");
  const ids = () =>
    text(page)
      .locator("h2")
      .evaluateAll((all) => all.map((one) => one.getAttribute("data-id")));
  expect(await ids()).toEqual(["home00000000"]);
  await toChapter(page, "2. Breaking ground");
  await expect(page).toHaveURL(/\/write\/4$/);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await ids()).toEqual(["gathering000"]);
  await saved(page);
  const there = JSON.stringify((await stored(page, 4)).text);
  expect(there).toContain("Ask who tuned the piano");
  expect(there).not.toContain("Finding a home");
});

test("typed over a title and more, no note is left on the wrong words", async ({ page }) => {
  await openPiece(page);
  const title = text(page).locator("h2");
  const noted = text(page).locator("h2[data-note], h3[data-note]");
  const start = { position: { x: 1, y: 9 } };
  await title.first().click(start);
  await page.keyboard.press("Home");
  await title.nth(1).click({ modifiers: ["Shift"], ...start });
  await page.keyboard.type("q");
  await expect(title).toHaveText(["qFinding a home"]);
  await expect(title).toHaveAttribute("data-id", "home00000000");
  await expect(noted).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(title).toHaveCount(2);
  await title.first().click(start);
  await page.keyboard.press("Home");
  for (let word = 0; word < 6; word++) await page.keyboard.press("ControlOrMeta+Shift+ArrowRight");
  await page.keyboard.type("q");
  await expect(title).toHaveText(["Finding a home"]);
  await expect(noted).toHaveCount(0);
  await expect(text(page).locator("> *").first()).toHaveText(/^q.*Sunday in October/);
});

test("a planning note is written to its end while a link waits for a save", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  await openPiece(page);
  await page.keyboard.type("Long ago. ");
  await page.route("**/api/pieces/3/text", () => undefined);
  await chapters(page).getByRole("link", { name: "2. Breaking ground" }).click();
  const note = details(page).getByLabel("Note");
  await note.click();
  await page.keyboard.press("ControlOrMeta+a");
  const words = "Ask who kept the keys, and who had them before.";
  await page.keyboard.type(words, { delay: 60 });
  await expect(note).toHaveValue(words);
  await expect(page).toHaveURL(/\/write\/3$/);
  expect(JSON.stringify((await stored(page, 4)).text)).not.toContain("Ask who");
});

test("the editor is loaded after signing in, and a page that is too old for it says so", async ({
  page,
  passkeys,
}) => {
  test.skip(!passkeys, without.passkeys);
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  const editorFile = /\/assets\/(Write|canShow)-/;
  await page.goto("/outline");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in" }).waitFor();
  asked.length = 0;
  await page.goto("/write/3");
  await page.getByRole("button", { name: "Sign in" }).waitFor();
  expect(asked.filter((path) => editorFile.test(path))).toEqual([]);
  // As after an update, when the server has other files.
  await page.route(editorFile, (route) => route.fulfill({ status: 404, body: "" }));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Reload the page" })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.unroute(editorFile);
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
});

test("whatever is done to a text, the server accepts it and counts the same words", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.route("**/api/pieces/3/text", (route) =>
    route.fulfill({ json: { revision: 2, words: 0, saved_at: "2026-03-01T09:00:00Z" } }),
  );
  await openPiece(page);
  const seed = Number(process.env.SEED ?? Date.now() % 1_000_000);
  process.stdout.write(`seed ${seed}\n`);
  const round = (seed: number) =>
    text(page).evaluate(async (dom, seed) => {
      const { editor } = dom as Dom;
      let state = seed;
      const random = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const below = (n: number) => Math.floor(random() * n);
      const one = <T>(all: readonly T[]) => all[below(all.length)] as T;
      const start = editor.getJSON();
      const pieces = [
        ...'a|1977|–|—| |\u00a0|\u2028|\ud83d\ude00|\ud83d|\ude00|\0|é|ש|٣|x²|.|"|-|\u200b|\u001c|\n'.split(
          "|",
        ),
      ];
      const words = () => Array.from({ length: 1 + below(5) }, () => one(pieces)).join("");
      // Some are of a kind that is not allowed.
      const footnote = () => ({
        id: one(["note00000000", "note00000001", "x"]),
        unsure: random() < 0.5,
        parts: Array.from({ length: below(4) }, () =>
          random() < 0.5
            ? { type: "words", content: [{ type: "text", text: words() }] }
            : {
                ...{ type: "source", source_id: below(4), prefix: words(), suffix: "" },
                locator: one([null, { type: "page", value: words() }]),
              },
        ),
      });
      const putNote = () => {
        const { tr, schema, selection } = editor.state;
        const parts = [{ type: "words", content: [{ type: "text", text: `${below(9)}` }] }];
        const id = one(["note00000000", "note00000001"]);
        const node =
          random() < 0.5
            ? schema.nodes.footnote?.create({ id, unsure: false, parts })
            : schema.nodes.sourceNeeded?.create({ id, note: "" });
        if (node !== undefined && selection.$to.parent.isTextblock)
          editor.view.dispatch(tr.insert(selection.to, node));
      };
      const html = (depth = 0): string => {
        const inner = () =>
          depth > 8
            ? words()
            : Array.from({ length: 1 + below(3) }, () => html(depth + 1)).join("");
        const id = one(["gathering000", "home00000000", "carried00000", "x", ""]);
        return one<() => string>([
          words,
          () => `<p style="font-weight:bold">${inner()}</p>`,
          () => `<b>${inner()}</b>`,
          () => `<em>${inner()}</em>`,
          () => one([1, 2, 3, 4, 5, 6].map((n) => `<h${n}>${inner()}</h${n}>`)),
          () => `<ul><li>${inner()}</li>${inner()}</ul>`,
          () => `<ol start="4" type="a"><li>${inner()}</li><li></li></ol>`,
          () => `<blockquote>${inner()}</blockquote>`,
          () => `<table><tr><td>${inner()}</td><th>${inner()}</th></tr></table>`,
          () => `<hr>${inner()}`,
          () => `${inner()}<br>`,
          () =>
            `<h2 data-level="${1 + below(3)}" data-id="${id}" data-status="${one(["done", "no"])}" data-note="${words()}" data-marks='[{"kind":"like","id":"like00000000","note":"${below(3)}"}]'>${words()}</h2>`,
          () =>
            `<span data-mark="reEdit" data-id="edit00000000" data-note="${below(3)}">${inner()}</span>`,
          () => `<span data-stop data-id="stop00000000" data-note="${below(3)}"></span>`,
          () =>
            `<span data-source-needed data-id="${one(["need00000000", "x"])}" data-note="${words()}"></span>`,
          () => {
            const note = document.createElement("sup");
            note.dataset.footnote = JSON.stringify(footnote());
            note.textContent = "[1]";
            return `${note.outerHTML}${one(["", "<p data-note-line>[1] So</p>"])}`;
          },
        ])();
      };
      const press = (key: string, more = {}) =>
        dom.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }),
        );
      const select = () => {
        const { size } = editor.state.doc.content;
        const from = below(size + 1);
        const to = random() < 0.4 ? from : Math.min(size, from + below(random() < 0.2 ? size : 40));
        // As a mouse does it: only at places where a cursor can stand.
        const { doc, selection, tr } = editor.state;
        const kind = selection.constructor as unknown as {
          between: (from: unknown, to: unknown) => typeof selection;
        };
        if (!("between" in kind)) return void editor.commands.setTextSelection(1);
        editor.view.dispatch(tr.setSelection(kind.between(doc.resolve(from), doc.resolve(to))));
      };
      const every = (which: string) => [...document.querySelectorAll<HTMLElement>(which)];
      const toolbar = async () => {
        one(every("[role=toolbar] button")).click();
        await Promise.resolve(); // until a menu is there
        const choices = every("[role=menu] button").filter(
          ({ textContent }) => textContent !== "Keyboard shortcuts",
        );
        if (choices.length > 0) one(choices).click();
      };
      const withShortcut = () => {
        dom.focus();
        press(one(["3", "4", "5", "6", "7", "9"]), { ctrlKey: true, altKey: true });
      };
      const note = () => {
        const field = one(every("textarea[data-mark-note]")) as HTMLTextAreaElement | undefined;
        if (field === undefined) return;
        field.focus();
        field.setRangeText(words(), 0, field.value.length);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const move = () => {
        const event = (type: string) =>
          dom.dispatchEvent(
            new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }),
          );
        const clipboardData = new DataTransfer();
        event(one(["cut", "copy"]));
        select();
        event("paste");
      };
      const result: string[] = [];
      // An error in a key or a paste does not come here by itself, but to the window.
      let doing = "";
      window.addEventListener("error", () => {
        console.error(`That was in ${doing}`);
      });
      for (let step = 0; step < 300; step++) {
        if (random() < 0.7) select();
        const what = below(21);
        const { from, to } = editor.state.selection;
        doing = `seed ${seed}, step ${step}, kind ${what}, selected ${from} to ${to} in ${result.at(-1) ?? "the start"}`;
        if (what < 5) await toolbar();
        else if (what < 6) press("Enter");
        else if (what < 7) press("Tab", { shiftKey: random() < 0.4 });
        else if (what < 8) press("Backspace");
        else if (what < 9) press("Delete");
        else if (what < 10) press("Enter", { shiftKey: true, ctrlKey: random() < 0.3 });
        else if (what < 11) editor.commands[one(["undo", "redo"] as const)]();
        else if (what < 12) editor.view.dispatch(editor.state.tr.insertText(words()));
        else if (what < 13) editor.view.pasteText(words() + "\n" + words());
        else if (what < 14) one([() => editor.commands.selectAll(), press.bind(null, "ArrowUp")])();
        else if (what < 16) withShortcut();
        else if (what < 17) note();
        else if (what < 18) move();
        else if (what < 19) putNote();
        else {
          const own = random() < 0.5;
          const pasted = html();
          editor.view.pasteHTML(own ? `<div data-pm-slice="0 0 []">${pasted}</div>` : pasted);
        }
        if (editor.state.doc.content.size > 8_000) editor.commands.setContent(start);
        try {
          editor.state.doc.check();
        } catch (cause) {
          throw new Error(`${String(cause)} after ${doing}`, { cause });
        }
        result.push(JSON.stringify(editor.getJSON()));
        if (step % 100 === 0) await new Promise((resolve) => setTimeout(resolve));
      }
      return result;
    }, seed);
  // In rounds, each a new start, since all of them at once are too much for one answer.
  const texts: object[] = [];
  for (let at = 0; at < Number(process.env.ROUNDS ?? 4); at++) {
    for (const one of await round(seed + at)) texts.push(JSON.parse(one) as object);
    await saved(page); // or it would still count as open there
    await page.reload();
    await expect(text(page)).toHaveAttribute("contenteditable", "true");
  }
  const counts = await checked(texts);
  const refused = counts.findIndex((count) => typeof count === "string");
  expect(refused, `${counts[refused]} ${JSON.stringify(texts[refused])}`).toBe(-1);
  expect(texts.map((one) => countWords(schema.nodeFromJSON(one)))).toEqual(counts);
});

test("the keys of a keyboard, as they come from the browser itself", async ({ page }) => {
  test.setTimeout(120_000);
  await openPiece(page);
  const keys = [
    ..."Enter Enter Backspace Backspace Delete Tab Shift+Tab ArrowUp ArrowDown ArrowLeft End Home".split(
      " ",
    ),
    ..."Shift+ArrowUp Shift+ArrowDown Shift+ArrowRight Control+b Control+i Control+Alt+1 Control+Alt+2".split(
      " ",
    ),
    ..."Control+Shift+7 Control+Shift+8 Control+Shift+9 Control+Shift+Enter Shift+Enter Control+z".split(
      " ",
    ),
    ..."Control+Shift+z Control+c Control+v Control+x a b 7 Space".split(" "),
    ..."Control+Alt+3 Control+Alt+4 Control+Alt+5 Control+Alt+6 Control+Alt+7 Control+Alt+9 Control+Alt+0".split(
      " ",
    ),
  ];
  let state = Number(process.env.SEED ?? 11);
  const texts: object[] = [];
  for (let step = 0; step < 400; step++) {
    state = (state * 48_271) % 2_147_483_647;
    await text(page).focus();
    await page.keyboard.press(keys[state % keys.length] ?? "a");
    if (step % 4 === 0) texts.push(await inEditor(page));
  }
  expect((await checked(texts)).filter((count) => typeof count === "string")).toEqual([]);
  await saved(page);
});

test("each side is hidden and comes back, also after another day", async ({ page }) => {
  test.skip(isPhone(page), without.sides);
  await openPiece(page);
  await page.getByRole("button", { name: "Hide chapters" }).click();
  await expect(page.getByRole("button", { name: "Show chapters" })).toBeFocused();
  await page.getByRole("button", { name: "Hide details" }).click();
  await page.reload();
  await expect(text(page)).toBeVisible();
  await expect(chapters(page)).toHaveCount(0);
  await expect(details(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Show details" }).click();
  await expect(details(page)).toBeVisible();
});

test("status and note of a section are saved with the text, and those of a chapter by themselves", async ({
  page,
}) => {
  test.skip(isPhone(page), without.sides);
  await openPiece(page);
  await text(page).getByText("In spring they moved").click();
  await details(page).getByLabel("Status").selectOption("Done");
  await details(page).getByLabel("Note").fill("Ask about the lease");
  await saved(page);
  await expect
    .poll(async () => JSON.stringify((await stored(page)).text))
    .toContain('"note": "Ask about the lease"'.replace(": ", ":"));
  await openPiece(page, "/write/6");
  await expect(details(page).getByRole("heading", { name: "The new building" })).toBeVisible();
  await details(page).getByLabel("Note").fill("Find the plans");
  await details(page).getByLabel("Status").selectOption("Ready for review");
  await page.getByRole("link", { name: "Open outline" }).click();
  await page.getByRole("button", { name: "Note for The new building" }).click();
  await expect(page.getByLabel("Planning note for The new building")).toHaveValue("Find the plans");
});

test("a late answer leaves the cursor and the words alone", async ({ page, isMobile }) => {
  await openPiece(page);
  await page.route("**/api/pieces/3/text", async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.fulfill({ response });
  });
  await intoText(page, isMobile);
  await page.keyboard.press("ControlOrMeta+End");
  const typed = " The good words went on and on, while each of them was being saved.";
  await page.keyboard.type(typed, { delay: 80 });
  await expect(text(page).locator("> p").last()).toHaveText(
    `Ἐν ἀρχῇ ἦν ὁ λόγος. In spring they moved.${typed}`,
  );
  await saved(page);
  expect((await stored(page)).text).toEqual(await inEditor(page));
});

for (const [what, chapter] of [
  ["20,000 words", longChapter],
  ["20,000 words with 60 footnotes", notedChapter],
] as const)
  test(`typing in ${what} stays under 50 ms a key`, async ({ page, stack, browserName }) => {
    test.skip(browserName === "webkit", without.speed);
    test.setTimeout(120_000);
    await page.goto("/settings");
    await run("true", []);
    await writeBook(stack.database, [{ ...(chapter[0] as (typeof chapter)[0]), id: 90 }]);
    await openPiece(page, "/write/90");
    await page.keyboard.press("ControlOrMeta+Home");
    await text(page).locator("p").nth(120).click();
    // From each key until the browser has drawn what it did.
    await page.evaluate(() => {
      const times: number[] = [];
      Object.assign(window, { times });
      document.addEventListener(
        "keydown",
        ({ timeStamp }) => {
          requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => times.push(performance.now() - timeStamp);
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
      `a key: middle ${at(0.5)} ms, 95 in 100 ${at(0.95)} ms, slowest ${at(0.999)} ms\n`,
    );
    expect(times.length).toBeGreaterThan(200);
    expect(at(0.95)).toBeLessThan(50);
  });

test("on a phone: sheets that give the focus back, the buttons at the bottom, undo at the top", async ({
  browser,
  page,
}) => {
  const context = await browser.newContext({
    ...{ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } },
    storageState: await page.context().storageState(),
  });
  const problems: string[] = [];
  watchFor(context, problems);
  const phone = await context.newPage();
  await openPiece(phone, new URL("/write/3", page.url()).href);
  const button = (name: string) => phone.getByRole("button", { name, exact: true });
  await button("Chapters").tap();
  const sheet = phone.getByRole("dialog", { name: "Chapters" });
  await sheet.getByRole("button", { name: "Close" }).tap();
  await expect(button("Chapters")).toBeFocused();
  await button("Chapters").tap();
  await sheet.getByRole("link", { name: "Finding a home" }).tap();
  await expect(sheet).toHaveCount(0);
  await expect(button("Chapters")).toBeFocused();
  await expect(text(phone).getByRole("heading", { name: "Finding a home" })).toBeInViewport();
  await button("Details").tap();
  await expect(
    phone
      .getByRole("dialog", { name: "This section" })
      .getByRole("heading", { name: "Finding a home" }),
  ).toBeVisible();
  await phone.mouse.click(200, 40); // on the page behind it
  await expect(phone.getByRole("dialog")).toHaveCount(0);
  await expect(button("Details")).toBeFocused();

  await text(phone).getByText("In spring they moved").tap();
  await expect(text(phone)).toBeFocused();
  await tool(phone, "Style: Body").tap();
  await phone.getByRole("menuitemradio", { name: "Quote" }).tap();
  await expect(tool(phone, "Style: Quote")).toBeVisible();
  await expect(text(phone)).toBeFocused();
  await button("Undo").tap();
  await expect(tool(phone, "Style: Body")).toBeVisible();
  const box = await phone.getByRole("toolbar", { name: "Text" }).boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(830);
  await context.close();
  expect(problems).toEqual([]);
});

for (const width of [390, 820, 1280])
  test(`no sideways scrolling, and nothing amiss for anyone, at ${width}`, async ({ page }) => {
    test.setTimeout(120_000);
    const check = async (what: string) => {
      expect(await overflow(page), what).toBe(0);
      expect(await axeViolations(page), what).toEqual([]);
    };
    for (const scheme of ["Light", "Dark", "High contrast"]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme }).check();
      await openPiece(page);
      await page.evaluate(() => document.fonts.ready);
      await check("the page");
      if (width < 1088) {
        await page.getByRole("button", { name: /details$/i }).click();
        await check("the details");
        await page.keyboard.press("Escape");
      }
      if (width < 768) {
        await page.getByRole("button", { name: "Chapters", exact: true }).click();
        await check("the chapters");
        await page.keyboard.press("Escape");
        const small = await page.locator("button:visible, a:visible").evaluateAll((all) =>
          all
            .map((one) => ({ box: one.getBoundingClientRect(), name: one.textContent }))
            .filter(({ box }) => box.width < 44 || box.height < 44)
            .map(({ name }) => name),
        );
        expect(small).toEqual([]);
      }
    }
  });

test("in a second window it is read only until it is taken over, and the first keeps its words", async ({
  page,
}) => {
  await openPiece(page);
  const second = await page.context().newPage();
  await second.goto(new URL("/write/3", page.url()).href);
  await expect(second.getByText(`This is open on ${await deviceHere(page)}`)).toBeVisible();
  await expect(text(second)).toHaveAttribute("contenteditable", "false");
  await second.getByRole("button", { name: "Continue here" }).click();
  await expect(text(second)).toHaveAttribute("contenteditable", "true");
  // On its first line. The middle of the paragraph is where one line ends and the next begins.
  const onFirstLine = { position: { x: 5, y: 8 } };
  await text(second).getByText("Nobody expected").click(onFirstLine);
  await second.keyboard.press("Home");
  await second.keyboard.type("Second. ");
  await saved(second);

  await text(page).getByText("Nobody expected").click(onFirstLine);
  await page.keyboard.press("Home");
  await page.keyboard.type("First. ");
  await expect(page.getByText(`You went on writing on ${await deviceHere(page)}`)).toBeVisible();
  await page.getByRole("button", { name: "Continue here" }).click();
  await expect(text(page).getByText("Second. Nobody expected")).toBeVisible();
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await expect(text(page)).not.toContainText("First. ");
  const versions = await page.request.get("/api/pieces/3/versions");
  expect(await versions.text()).toContain("unsent");
});
