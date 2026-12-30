import type { Editor } from "@tiptap/core";
import type { Locator, Page } from "@playwright/test";
import { block, footnote, heading, line, said, words } from "../src/writing/sampleText";
import { smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { addPeople } from "./people";
import { intoText, isPhone, pressForApp, toVersions, without } from "./screen";

/** Tagging people, places, and things in the text. */

/** Where to put pictures of it, to be looked at by hand. */
const folder = process.env.SHOTS_DIR ?? "";

type Dom = HTMLElement & { editor: Editor };
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
const dialog = (page: Page) => page.getByRole("dialog");
const find = (page: Page) => page.getByRole("combobox", { name: "Find a person, place, or thing" });
const region = (page: Page, name: string | RegExp) => page.getByRole("region", { name });

const tagged = (text: string, id: string, subject_id: number, sub = "") => ({
  ...{ type: "text", text },
  marks: [{ type: "tag", attrs: { id: id.padEnd(12, "0"), subject_id, sub, listed: true } }],
});
const people = [
  {
    ...{ kind: "person", name: "Avery, Thomas" },
    others: [
      { name: "Tom", points: false },
      { name: "Brother Avery", points: false },
    ],
  },
  { kind: "person", name: "Avery, Ruth" },
  { kind: "person", name: "Šimek, Zoë" },
  { kind: "place", name: "Hill Street Hall" },
  { kind: "thing", thing: "publication", name: "The Lantern" },
];
let ids: number[] = [];
const chapter = () => {
  const [thomas = 0, , zoe = 0] = ids;
  return block(
    "doc",
    heading(1, "The first gathering", "gathering"),
    line(words("Then Thomas Avery came with the piano, and Ruth sang.")),
    line(tagged("Tom", "tom", thomas), words(" tuned it at Hill Street Hall.")),
    line(words("Nobody knew who had paid for it.")),
    line(words("They sang until dark.")),
    heading(1, "Afterward", "afterward"),
    line(
      words("The end."),
      footnote("fn", said(words("So says "), tagged("Zoë Šimek", "zoe", zoe, "letters"))),
    ),
  );
};

test.beforeEach(async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  ids = await addPeople(page, people);
  await writeBook(
    stack.database,
    smallBook.map((piece) =>
      piece.id === 3 ? { ...piece, text: chapter(), words: 40, sections: [] } : piece,
    ),
  );
  await open(page);
});
const open = async (page: Page, piece = 3) => {
  await page.goto(`/write/${piece}`);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
};
/** Puts the cursor before or after these words, or selects them. */
const go = async (page: Page, given: string, how: "before" | "after" | "over" = "over") => {
  await text(page).evaluate(
    (dom, [given, how]) => {
      const { editor } = dom as Dom;
      let from = -1;
      editor.state.doc.descendants((node, pos) => {
        const index = (node.text ?? "").indexOf(given);
        if (index !== -1 && from === -1) from = pos + index;
      });
      const to = from + given.length;
      editor.view.focus();
      editor.commands.setTextSelection({
        ...{ from: how === "after" ? to : from, to: how === "before" ? from : to },
      });
    },
    [given, how] as const,
  );
  await page.waitForTimeout(50);
};
/** For each tag in the text its record and its words, with a stroke between its places. */
const tags = (page: Page) =>
  text(page).evaluate((dom) => {
    const found = new Map<string, string>();
    (dom as Dom).editor.state.doc.descendants((node) => {
      for (const { type, attrs } of node.marks) {
        if (type.name !== "tag") continue;
        const { id, subject_id } = attrs as { id: string; subject_id: number };
        found.set(id, `${found.get(id) ?? `${subject_id}:`}${node.text ?? "*"}|`);
      }
    });
    return [...found.values()];
  });
/** As the server has them. */
const stored = async (page: Page, piece = 3) => {
  const response = await page.request.get("/api/tags");
  const { pieces } = (await response.json()) as {
    pieces: { piece_id: number; tags: { id: string; subject_id: number; excerpt: string }[] }[];
  };
  return pieces.find(({ piece_id }) => piece_id === piece)?.tags ?? [];
};
const pressTag = async (page: Page) => {
  const button = page.getByRole("button", { name: "Tag", exact: true });
  // Where there is no room for it, it is in the menu of styles.
  if (!(await button.isVisible())) {
    await page.getByRole("button", { name: /^Style/ }).click();
    const item = page.getByRole("menuitem", { name: /^Tag/ });
    expect((await item.boundingBox())?.x).toBeGreaterThanOrEqual(0);
    await item.click();
  } else await button.click();
  await expect(find(page)).toBeFocused();
};
const showDetails = async (page: Page) => {
  if ((page.viewportSize()?.width ?? 1280) >= 1088) return;
  await page
    .getByRole("button", { name: isPhone(page) ? "Details" : "Show details", exact: true })
    .click();
};

test("a name is tagged with the record that fits it, and it stays after the page is read again", async ({
  page,
}) => {
  const [thomas = 0] = ids;
  await go(page, "Thomas Avery");
  await pressTag(page);
  await expect(find(page)).toHaveValue("Thomas Avery");
  await expect(dialog(page).getByRole("option")).toHaveText([
    "Avery, ThomasPerson. Also Tom, Brother Avery",
  ]);
  expect(await axeViolations(page)).toEqual([]);
  expect(await overflow(page)).toBe(0);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(text(page)).toBeFocused();
  expect(await tags(page)).toEqual([`${thomas}:Thomas Avery|`, `${thomas}:Tom|`]);
  await saved(page);
  expect(await stored(page)).toMatchObject([
    { subject_id: thomas, excerpt: "Thomas Avery" },
    { subject_id: thomas, excerpt: "Tom" },
    { subject_id: ids[2], excerpt: "Zoë Šimek" },
  ]);
  await open(page);
  expect(await tags(page)).toHaveLength(2);
  await go(page, "Thomas", "after");
  await showDetails(page);
  const tag = region(page, "Tag: Avery, Thomas");
  await expect(tag.getByText("Tagged here: “Thomas Avery”")).toBeVisible();
  await expect(tag.getByText("1 other place in this chapter")).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  expect(await overflow(page)).toBe(0);
  await tag.getByRole("button", { name: /Tom tuned it/ }).click();
  // Over the page the details make way for the place.
  await expect(dialog(page)).toHaveCount(0);
  await showDetails(page);
  await expect(tag.getByText("Tagged here: “Tom”")).toBeVisible();
});

test("someone new is made and tagged from the keyboard alone", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has no such keys");
  await go(page, "Ruth", "before");
  await pressForApp(page, "t");
  await expect(find(page)).toHaveValue("Ruth");
  await page.keyboard.type("Ruth Ellison");
  await expect(page.getByText("No name has these words.")).toBeVisible();
  await page.getByRole("button", { name: "New person" }).press("Enter");
  const name = dialog(page).getByLabel("Name");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("Ellison, Ruth");
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(text(page)).toBeFocused();
  await saved(page);
  const all = (await (await page.request.get("/api/subjects")).json()) as {
    subjects: { id: number; name: string }[];
  };
  const made = all.subjects.find((one) => one.name === "Ellison, Ruth");
  expect(await stored(page)).toContainEqual(
    expect.objectContaining({ subject_id: made?.id, excerpt: "Ruth" }),
  );
  await page.keyboard.press("ControlOrMeta+z");
  expect(await tags(page)).toHaveLength(1);
});

test("typing at the edges of a tag does not make it longer, and typing inside does", async ({
  page,
}) => {
  const [thomas] = ids;
  // At the start of a paragraph and after the last letter.
  await go(page, "Tom", "before");
  await page.keyboard.type("Old ");
  await go(page, "Tom", "after");
  await page.keyboard.type("s");
  expect(await tags(page)).toEqual([`${thomas}:Tom|`]);
  await go(page, "Tom", "before");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("h");
  expect(await tags(page)).toEqual([`${thomas}:Thom|`]);
  await page.keyboard.press("Backspace");
  expect(await tags(page)).toEqual([`${thomas}:Tom|`]);
  await saved(page);
  await expect(text(page)).toContainText("Old Toms tuned it");
});

test("a word that is put together letter by letter at an edge is not in the tag", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told to put a word together.");
  const [thomas] = ids;
  const cdp = await page.context().newCDPSession(page);
  const compose = async (word: string) => {
    for (let length = 1; length <= word.length; length++) {
      await cdp.send("Input.imeSetComposition", {
        ...{ text: word.slice(0, length), selectionStart: length, selectionEnd: length },
      });
      await page.waitForTimeout(30);
    }
    await cdp.send("Input.insertText", { text: word });
    await page.waitForTimeout(100);
  };
  await go(page, "Tom", "before");
  await compose("Old");
  await go(page, "Tom", "after");
  await compose("my");
  await expect(text(page)).toContainText("OldTommy tuned it");
  expect(await tags(page)).toEqual([`${thomas}:Tom|`]);
  await go(page, "Tom", "before");
  await page.keyboard.press("ArrowRight");
  await compose("h");
  expect(await tags(page)).toEqual([`${thomas}:Thom|`]);
});

test("a word that is put together in the place of a tagged name", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told to put a word together.");
  const [thomas] = ids;
  const cdp = await page.context().newCDPSession(page);
  const compose = async (word: string) => {
    for (let length = 1; length <= word.length; length++) {
      await cdp.send("Input.imeSetComposition", {
        ...{ text: word.slice(0, length), selectionStart: length, selectionEnd: length },
      });
      await page.waitForTimeout(30);
    }
    await cdp.send("Input.insertText", { text: word });
    await page.waitForTimeout(100);
  };
  await go(page, "Tom", "before");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await compose("im");
  await expect(text(page)).toContainText("Tim tuned it");
  expect(await tags(page)).toEqual([`${thomas}:Tim|`]);
  await go(page, "Tim");
  await compose("Nobody");
  await expect(text(page)).toContainText("Nobody tuned it");
  expect(await tags(page)).toEqual([]);
});

test("typed over with the keys, a tag goes with the last of its words, and undo brings it back", async ({
  page,
}) => {
  const [thomas] = ids;
  await go(page, "To");
  await page.keyboard.type("Ti");
  expect(await tags(page)).toEqual([`${thomas}:Tim|`]);
  // So that what follows is a step of its own to undo.
  await page.waitForTimeout(600);
  await go(page, "Tim");
  await page.keyboard.type("They");
  await expect(text(page)).toContainText("They tuned it");
  expect(await tags(page)).toEqual([]);
  await page.keyboard.press("ControlOrMeta+z");
  expect(await tags(page)).toEqual([`${thomas}:Tim|`]);
});

test("a note after a tagged name that is selected leaves its tag, and all deleted leaves none", async ({
  page,
}) => {
  const [thomas] = ids;
  await go(page, "Tom");
  await page.getByRole("button", { name: "Cite", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Source needed/ }).click();
  await expect(text(page).getByRole("img", { name: /^Source needed/ })).toBeVisible();
  expect((await tags(page))[0]).toMatch(new RegExp(`^${thomas}:Tom\\|`));
  await saved(page);
  expect(await stored(page)).toContainEqual(
    expect.objectContaining({ subject_id: thomas, excerpt: "Tom" }),
  );
  // The key for it is another one on what Apple makes.
  await text(page).evaluate((dom) => (dom as Dom).editor.chain().focus().selectAll().run());
  await page.waitForTimeout(50);
  await page.keyboard.press("Backspace");
  await page.keyboard.type("New");
  await expect(text(page)).toHaveText("New");
  expect(await tags(page)).toEqual([]);
});

test("a name that the browser puts right keeps its tag, and what is typed over it next does not", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "The browsers do not all take words from a script alike.");
  const [thomas] = ids;
  // No test can press the browser's own suggestion. This is what the page hears of it.
  const putIn = (word: string, isRight: boolean) =>
    text(page).evaluate(
      (dom, [word, isRight]) => {
        const inputType = isRight ? "insertReplacementText" : "insertText";
        dom.dispatchEvent(new InputEvent("beforeinput", { inputType, bubbles: true }));
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- no other way is as a key is
        document.execCommand("insertText", false, word);
      },
      [word, isRight] as const,
    );
  for (const word of ["Tomm", "Stomm", "Stom"]) {
    await go(page, (await tags(page))[0]?.replace(/^\d+:|\|$/g, "") ?? "");
    await putIn(word, true);
    await expect(text(page)).toContainText(`${word} tuned it`);
    expect(await tags(page)).toEqual([`${thomas}:${word}|`]);
  }
  await go(page, "Stom");
  await putIn("Nobody", false);
  await expect(text(page)).toContainText("Nobody tuned it");
  expect(await tags(page)).toEqual([]);
});

test("plain words that are pasted beside a tagged name are not tagged", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.clipboard);
  const [thomas] = ids;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText(" and Ruth\nThey"));
  await go(page, "Tom", "after");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(text(page)).toContainText("Tom and Ruth");
  expect(await tags(page)).toEqual([`${thomas}:Tom|`]);
});

test("the first letters in a chapter that begins with a tagged name are not tagged", async ({
  page,
  stack,
  isMobile,
}) => {
  const [thomas = 0] = ids;
  await page.goto("/outline");
  const first = block("doc", line(tagged("Tom", "first", thomas), words(" was early.")));
  await writeBook(stack.database, [
    { id: 90, kind: "chapter", title: "All of it", words: 3, text: first },
  ]);
  await open(page, 90);
  await intoText(page, isMobile);
  await page.keyboard.type("Old ");
  await expect(text(page)).toContainText("Old Tom was early.");
  expect(await tags(page)).toEqual([`${thomas}:Tom|`]);
});

test("20,000 words with 2,000 tags open soon, and a key stays under 50 ms", async ({
  page,
  stack,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.speed);
  test.setTimeout(120_000);
  await page.goto("/outline");
  let number = 0;
  const name = () => tagged("Tom", `t${number}x`, ids[number++ % ids.length] ?? 0);
  const long = Array.from({ length: 20 }, (_, section) => [
    heading(1, `Part ${section + 1}`, `part${section}`),
    ...Array.from({ length: 20 }, () =>
      line(
        ...Array.from({ length: 5 }, () => [
          name(),
          words(" carried all the chairs in and out again. "),
        ]).flat(),
      ),
    ),
  ]).flat();
  await writeBook(stack.database, [
    { id: 90, kind: "chapter", title: "All of it", words: 20_000, text: block("doc", ...long) },
  ]);
  const from = Date.now();
  await open(page, 90);
  const opened = Date.now() - from;
  await text(page).locator("p").nth(120).locator("[data-tag]").first().click();
  await expect(region(page, /^Tag: /).first()).toBeVisible();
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
    `opened in ${opened} ms, a key: middle ${at(0.5)} ms, 95 in 100 ${at(0.95)} ms\n`,
  );
  expect(opened).toBeLessThan(5_000);
  expect(times.length).toBeGreaterThan(200);
  expect(at(0.95)).toBeLessThan(50);
});

test("two tags on the same words, and one over three paragraphs: one off leaves the other", async ({
  page,
}) => {
  const [thomas = 0, , , hall = 0, lantern = 0] = ids;
  const choose = async (words: string) => {
    await find(page).fill(words);
    await dialog(page).getByRole("option").first().click();
    await expect(dialog(page)).toHaveCount(0);
  };
  await go(page, "Hill Street Hall");
  await pressTag(page);
  await expect(dialog(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await go(page, "Hill Street");
  await pressTag(page);
  await choose("lantern");
  await text(page).evaluate((dom) => {
    const { editor } = dom as Dom;
    const { doc } = editor.state;
    let end = 0;
    doc.descendants((node, pos) => {
      if (node.text?.startsWith("They sang until") === true) end = pos + 9;
    });
    editor.chain().focus().setTextSelection({ from: 22, to: end }).run();
  });
  await pressTag(page);
  await choose("thomas");
  const passage =
    "Then Thomas Avery came with the piano, and Ruth sang.|Tom| tuned it at |Hill Street| Hall|.|Nobody knew who had paid for it.|They sang|";
  expect(await tags(page)).toEqual([
    `${thomas}:${passage}`,
    `${thomas}:Tom|`,
    `${hall}:Hill Street| Hall|`,
    `${lantern}:Hill Street|`,
  ]);
  await go(page, "Street", "after");
  await showDetails(page);
  await expect(region(page, /^Tag: /)).toHaveCount(3);
  await region(page, "Tag: The Lantern").getByRole("button", { name: "Take the tag off" }).click();
  await expect(region(page, /^Tag: /)).toHaveCount(2);
  await region(page, "Tag: Avery, Thomas")
    .getByRole("button", { name: "Take the tag off" })
    .click();
  expect(await tags(page)).toEqual([`${thomas}:Tom|`, `${hall}:Hill Street Hall|`]);
  await saved(page);
  expect(await stored(page)).toHaveLength(3);
});

test("the details: a passing mention, a subheading, one used before, and another record", async ({
  page,
}) => {
  const [thomas = 0, ruth = 0] = ids;
  await go(page, "Tom", "after");
  await showDetails(page);
  const tag = region(page, "Tag: Avery, Thomas");
  await tag.getByLabel("Passing mention").check();
  await tag.getByLabel("Subheading").fill("his piano");
  await saved(page);
  expect(await stored(page)).toContainEqual(
    expect.objectContaining({ subject_id: thomas, sub: "his piano", listed: false }),
  );
  await tag.getByRole("button", { name: "Another person or place" }).click();
  await find(page).fill("ruth");
  await expect(dialog(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(region(page, "Tag: Avery, Ruth")).toBeVisible();
  await expect(find(page)).toHaveCount(0);
  await saved(page);
  expect(await stored(page)).toContainEqual(
    expect.objectContaining({ subject_id: ruth, sub: "his piano", listed: false }),
  );
});

test("cut and pasted it is the same tag, also in another chapter, and a copy is another", async ({
  page,
}) => {
  const [thomas] = ids;
  await go(page, "Tom");
  await page.keyboard.press("ControlOrMeta+x");
  expect(await tags(page)).toEqual([]);
  await saved(page);
  await open(page, 4);
  await text(page).click();
  await page.keyboard.press("ControlOrMeta+v");
  await page.keyboard.type(" ");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await tags(page)).toEqual([`${thomas}:Tom|`, `${thomas}:Tom|`]);
  await saved(page);
  const [first, second] = await stored(page, 4);
  expect(first?.id).toBe("tom000000000");
  expect(second?.id).not.toBe(first?.id);
});

test("another program gets no tag", async ({ page, context, browserName }) => {
  test.skip(browserName === "webkit", without.clipboard);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await text(page).evaluate((dom) => (dom as Dom).editor.chain().focus().selectAll().run());
  await page.keyboard.press("ControlOrMeta+c");
  const html = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return item === undefined ? "" : (await item.getType("text/html")).text();
  });
  expect(html).toContain("Zoë Šimek");
  expect(html).not.toMatch(/data-subject|data-sub|subject_id&quot;:[1-9]|letters/);
});

test("words of a footnote are tagged in its details, and keep their tags", async ({ page }) => {
  const [thomas = 0, , zoe = 0] = ids;
  await text(page).getByRole("img", { name: "Footnote 1" }).click();
  const field = page.getByRole("textbox", { name: "Words of the footnote" });
  await expect(region(page, "Tag: Šimek, Zoë")).toBeVisible();
  await field.click();
  await field.press("End");
  await page.keyboard.type(", as told by Tom");
  await saved(page);
  expect(await stored(page)).toContainEqual(
    expect.objectContaining({ subject_id: zoe, excerpt: "Zoë Šimek" }),
  );
  await page
    .getByRole("group", { name: "Look of: Words of the footnote" })
    .getByRole("button", { name: "Tag" })
    .click();
  await expect(find(page)).toHaveValue("Tom");
  await expect(dialog(page).getByRole("option", { name: /Thomas/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(find(page)).toHaveCount(0);
  await expect(region(page, "Tag: Avery, Thomas")).toBeVisible();
  await saved(page);
  expect(await stored(page)).toContainEqual(
    expect.objectContaining({ subject_id: thomas, excerpt: "Tom", note_id: "fn0000000000" }),
  );
  expect(await axeViolations(page)).toEqual([]);
});

test("the line is in Writing and Editing, and there is none in Focus", async ({
  page,
  isMobile,
}) => {
  const lineUnder = () =>
    text(page)
      .locator("[data-tag]")
      .first()
      .evaluate((one) => getComputedStyle(one).textDecorationLine);
  expect(await lineUnder()).toBe("underline");
  await page.getByRole("button", { name: "Editing", exact: true }).click();
  expect(await lineUnder()).toBe("underline");
  await page.getByRole("button", { name: "Focus", exact: true }).click();
  expect(await lineUnder()).toBe("none");
  if (!isMobile) await intoText(page, isMobile);
});

test("split off and combined again, each is one tag for the same record", async ({ page }) => {
  const [thomas = 0, , zoe = 0] = ids;
  const before = await stored(page);
  expect(before.map(({ subject_id }) => subject_id)).toEqual([thomas, zoe]);
  const reshape = async (data: object) => {
    const response = await page.request.post("/api/outline/reshape", {
      ...{ data, headers: { Origin: new URL(page.url()).origin } },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as { made: { piece_id: number } | null };
  };
  const { made } = await reshape({ item: { piece_id: 3 }, split_before: "afterward000" });
  const piece = made?.piece_id ?? 0;
  expect(await stored(page)).toMatchObject([{ subject_id: thomas, id: "tom000000000" }]);
  expect(await stored(page, piece)).toMatchObject([{ subject_id: zoe, id: "zoe000000000" }]);
  await open(page, piece);
  await expect(text(page)).toContainText("The end.");
  await reshape({ item: { piece_id: piece }, combine_with_previous: true });
  await open(page);
  await expect(text(page)).toContainText("Afterward");
  expect(await tags(page)).toEqual([`${thomas}:Tom|`]);
  expect((await stored(page)).map(({ id }) => id)).toEqual(before.map(({ id }) => id));
});

test("a comparison names no tag, and an earlier version brings its tags back", async ({ page }) => {
  const [thomas] = ids;
  const before = await stored(page);
  await toVersions(page);
  await page.getByRole("button", { name: "Name the text as it is now" }).click();
  await dialog(page).getByRole("textbox").fill("Before");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Kept as “Before”.")).toBeVisible();
  await open(page);
  await go(page, "Tom", "after");
  await showDetails(page);
  await region(page, /^Tag: /)
    .getByRole("button", { name: "Take the tag off" })
    .click();
  expect(await tags(page)).toEqual([]);
  await saved(page);
  expect(await stored(page)).toHaveLength(1);
  await page.goto("/write/3/versions");
  await page
    .getByRole("link", { name: /Before/ })
    .first()
    .click();
  await page.getByRole("link", { name: "Compare with now" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^What changed since/ })).toBeVisible();
  await expect(page.locator(".words-removed, .words-added, .diff-note")).toHaveCount(0);
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(page.getByText(/^This is the text from /)).toBeVisible();
  expect(await tags(page)).toEqual([`${thomas}:Tom|`]);
  expect(await stored(page)).toEqual(before);
});

for (const width of [390, 820, 1280])
  test(`tagging at ${width}: large enough, no sideways scroll, in every scheme`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const [thomas = 0, , , hall = 0] = ids;
    const problems: string[] = [];
    const context = await browser.newContext({
      ...{ storageState: await page.context().storageState(), hasTouch: width < 1280 },
      ...{ baseURL: new URL(page.url()).origin, viewport: { width, height: 844 } },
    });
    watchFor(context, problems);
    // Or the chapter would be open in two windows.
    await page.goto("/outline");
    const hand = await context.newPage();
    const scheme = (chosen: string) =>
      hand.evaluate((chosen) => {
        document.documentElement.dataset.scheme = chosen;
      }, chosen);
    const look = async (name: string, within: Locator) => {
      const small = await within
        .locator("button, input:not([type=checkbox]), a")
        .evaluateAll((all) =>
          all
            .map((one) => ({ name: one.textContent, box: one.getBoundingClientRect() }))
            .filter(({ box }) => box.height > 0 && box.height < 44)
            .map(({ name, box }) => `${name} ${box.height}`),
        );
      if (width < 1280) expect(small, name).toEqual([]);
      for (const chosen of ["light", "dark", "contrast"]) {
        await scheme(chosen);
        expect(await axeViolations(hand), `${name} ${chosen}`).toEqual([]);
        expect(await overflow(hand), `${name} ${chosen}`).toBe(0);
        if (folder !== "")
          await hand.screenshot({ path: `${folder}/tag-${name}-${chosen}-${width}.png` });
      }
    };
    await open(hand);
    await go(hand, "Hill Street Hall");
    await pressTag(hand);
    await look("find", dialog(hand));
    await find(hand).fill("Ruth Ellison");
    await look("nobody", dialog(hand));
    await dialog(hand).getByRole("button", { name: "New person" }).click();
    await look("new", dialog(hand));
    await dialog(hand).getByRole("button", { name: "Back to the list" }).click();
    await find(hand).fill("Hill Street");
    await dialog(hand).getByRole("option").first().click();
    await expect(dialog(hand)).toHaveCount(0);
    expect(await tags(hand)).toEqual([`${thomas}:Tom|`, `${hall}:Hill Street Hall|`]);
    await go(hand, "Hill Street Hall");
    await pressTag(hand);
    await find(hand).fill("lantern");
    await dialog(hand).getByRole("option").first().click();
    await expect(dialog(hand)).toHaveCount(0);
    await look("text", text(hand));
    if (width > 390)
      for (const view of ["Editing", "Writing"]) {
        await hand.getByRole("button", { name: view, exact: true }).click();
        const bar = await hand.locator(".tools").boundingBox();
        expect(bar?.height, `one row in ${view}`).toBeLessThan(70);
      }
    await go(hand, "Street Hall", "before");
    await showDetails(hand);
    await expect(region(hand, /^Tag: /)).toHaveCount(2);
    await look("details", region(hand, /^Tag: /));
    await saved(hand);
    await context.close();
    expect(problems).toEqual([]);
  });
