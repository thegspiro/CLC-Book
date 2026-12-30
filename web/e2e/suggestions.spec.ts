import type { Editor } from "@tiptap/core";
import type { Page } from "@playwright/test";
import { block, footnote, heading, line, said, words } from "../src/writing/sampleText";
import { longChapter, smallBook, writeBook, type Piece } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { isPhone, pressForApp, toVersions, without } from "./screen";

/** Suggested changes in the text, and the bar to accept or reject them with. */

/** Where to put pictures of it, to be looked at by hand. */
const folder = process.env.SHOTS_DIR ?? "";

type Dom = HTMLElement & { editor: Editor };
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
const bar = (page: Page) => page.getByRole("region", { name: "Suggested changes" });
const button = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });
const head = (page: Page, says: string) => expect(bar(page).getByText(says)).toBeVisible();
const gone = (page: Page) => text(page).locator(".suggested-gone");
const coming = (page: Page) => text(page).locator(".suggested-new");

const change = (was: string, now: string, id: string, by = "An Editor") => ({
  ...{ type: "text", text: was },
  marks: [
    {
      type: "suggestion",
      attrs: { id: id.padEnd(12, "0"), by, was, words: now === "" ? [] : [words(now)] },
    },
  ],
});
const filler = (count: number) =>
  Array.from({ length: count }, () =>
    line(words("They carried the chairs in and out again. ".repeat(6).trim())),
  );
const chapter = block(
  "doc",
  heading(1, "The first gathering", "gathering"),
  line(words("They "), change("recieve", "receive", "one"), words(" a piano, and Ruth sang.")),
  line(
    words("Nobody kne"),
    change("w", "w,", "two"),
    words(" who had paid"),
    change(" ", "", "three"),
    words(" for it."),
  ),
  ...filler(14),
  line(
    words("They sang until dark."),
    footnote("fn", said(words("So says "), change("Tom", "Thomas Avery", "four"), words("."))),
  ),
  ...filler(14),
  line(
    change(
      "This whole line was once here and is not needed any more. ".repeat(4).trim(),
      "",
      "five",
      "",
    ),
  ),
  line(words("The end.")),
);
/** The same letters without any, for what is stored after a decision. */
const book = smallBook.map((piece) =>
  piece.id === 3
    ? { ...piece, text: chapter, words: 1600, sections: [] }
    : piece.id === 6
      ? {
          ...{ ...piece, words: 670, sections: [] },
          text: block(
            "doc",
            ...filler(14),
            line(words("The "), change("rooof", "roof", "six"), words(" leaked.")),
          ),
        }
      : piece,
);

const inEditing = (page: Page) =>
  page.evaluate(async () => {
    const answer = (await (await fetch("/api/me")).json()) as { user_key: string };
    localStorage.setItem(`clc.write.view.${answer.user_key}`, '"editing"');
  });
const open = async (page: Page, piece = 3) => {
  await page.goto(`/write/${piece}`);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
};
test.beforeEach(async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, book);
  await inEditing(page);
  await open(page);
});

/** Puts the cursor before or after these words, or selects them. */
const go = async (page: Page, given: string, how: "before" | "after" | "over" = "over") => {
  await text(page).evaluate(
    (dom, [given, how]) => {
      const { editor } = dom as Dom;
      let from = -1;
      editor.state.doc.descendants((node, pos) => {
        // Each note is one letter, so that the places are right after it too.
        const index = node.isTextblock
          ? node.textBetween(0, node.content.size, "", "*").indexOf(given)
          : -1;
        if (index !== -1 && from === -1) from = pos + 1 + index;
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
/** The words of the text itself, without what is only suggested. */
const own = (page: Page, block: number) =>
  text(page).evaluate(
    (dom, block) => (dom as Dom).editor.state.doc.child(block).textContent,
    block,
  );
/** Which suggestions are in the text, by the first letters of their ids. */
const inText = (page: Page) =>
  text(page).evaluate((dom) => {
    const all = new Set<string>();
    const look = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      const { type, attrs } = value as { type?: unknown; attrs?: { id: string } };
      if (type === "suggestion" && attrs !== undefined) all.add(attrs.id.replace(/0+$/, ""));
      Object.values(value).forEach(look);
    };
    look((dom as Dom).editor.state.doc.toJSON());
    return [...all];
  });
/** How many the server counts in a chapter. */
const counted = async (page: Page, piece = 3) => {
  const { pieces } = (await (await page.request.get("/api/outline/marks")).json()) as {
    pieces: { id: number; suggestions: number }[];
  };
  return pieces.find(({ id }) => id === piece)?.suggestions;
};
/** The current one is on the screen, and nothing lies over it. */
const isClear = (page: Page) =>
  page.evaluate(() => {
    const now = [
      ...document.querySelectorAll(
        ".suggested-now:not(:empty), .suggested-now + .suggested ins, .note-suggested.suggested-now",
      ),
    ].map((one) => one.getBoundingClientRect());
    const [first] = now;
    if (first === undefined) return "nothing is current";
    const above = document.querySelector(".suggesting")?.getBoundingClientRect().bottom ?? 0;
    const below =
      document.querySelector(".tools-below")?.getBoundingClientRect().top ?? innerHeight;
    if (first.top < above) return `${first.top} is under the bar, which ends at ${above}`;
    if (first.bottom > below) return `${first.bottom} is below ${below}`;
    return "clear";
  });

test("what goes and what comes is seen in Editing, and in no other view", async ({ page }) => {
  await expect(gone(page).first()).toHaveText("recieve");
  await expect(coming(page).first()).toHaveText("receive");
  await expect(coming(page).first()).toBeVisible();
  await expect(gone(page).first()).toHaveCSS("text-decoration-line", "line-through");
  await expect(coming(page).first()).toHaveCSS("text-decoration-line", "underline");
  // Only a comma, and only a space, are in a box.
  await expect(coming(page).nth(1)).toHaveText(",");
  await expect(coming(page).nth(1)).not.toHaveCSS("box-shadow", "none");
  await expect(gone(page).nth(1)).toHaveText(" ");
  await expect(gone(page).nth(1)).not.toHaveCSS("box-shadow", "none");
  // What a screen reader is told is in the text itself.
  await expect(text(page)).toContainText("suggested to go");
  for (const digit of ["7", "0"]) {
    await go(page, "Ruth", "before");
    if (isPhone(page)) break;
    await pressForApp(page, digit);
    await expect(bar(page)).toHaveCount(0);
    await expect(coming(page).first()).toBeHidden();
    await expect(gone(page).first()).toHaveCSS("text-decoration-line", "none");
  }
});

test("from the keyboard alone, one after another to the end, and to the next chapter", async ({
  page,
}) => {
  await head(page, "Suggested change 1 of 5");
  expect(await isClear(page)).toBe("clear");
  await button(page, "Accept").focus();
  await page.keyboard.press("Enter");
  await head(page, "Suggested change 1 of 4");
  await expect(bar(page).getByText("Put in a comma")).toBeVisible();
  await expect(button(page, "Accept")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(bar(page).getByText("Take out a space")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(button(page, "Reject")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(bar(page).getByText("In footnote 1")).toBeVisible();
  // The page has gone on to it.
  expect(await isClear(page)).toBe("clear");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await head(page, "Suggested change 1 of 1");
  expect(await isClear(page)).toBe("clear");
  await page.keyboard.press("Enter");
  await expect(bar(page).getByText("No more suggested changes in this chapter")).toBeFocused();
  expect(await own(page, 1)).toBe("They receive a piano, and Ruth sang.");
  expect(await own(page, 2)).toBe("Nobody knew, who had paid  for it.");
  await expect(page.locator(".note-list")).toContainText("So says Thomas Avery.");
  await expect(text(page)).not.toContainText("This whole line");
  await saved(page);
  expect(await counted(page)).toBe(0);
  // Undone from where the focus is, and done again.
  await page.keyboard.press("ControlOrMeta+z");
  await head(page, "Suggested change 1 of 1");
  await expect(button(page, "Accept")).toBeFocused();
  expect(await isClear(page)).toBe("clear");
  await page.keyboard.press("Enter");
  await expect(bar(page).getByText("No more suggested changes in this chapter")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(bar(page).getByRole("link")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/write\/6$/);
  await head(page, "Suggested change 1 of 1");
  // It is far down there, and the chapter was never opened before.
  await expect(text(page).locator(".suggested-now").first()).toBeInViewport();
  expect(await isClear(page)).toBe("clear");
});

test("Next and Previous go to each, clear of the bar, and the cursor chooses too", async ({
  page,
}) => {
  for (const at of [2, 3, 4, 5, 1]) {
    await button(page, "Next").click();
    await head(page, `Suggested change ${at} of 5`);
    expect(await isClear(page), `Next to ${at}`).toBe("clear");
  }
  for (const at of [5, 4]) {
    await button(page, "Previous").click();
    await head(page, `Suggested change ${at} of 5`);
    expect(await isClear(page), `Previous to ${at}`).toBe("clear");
  }
  await go(page, "recieve", "after");
  await head(page, "Suggested change 1 of 5");
  await go(page, " who had paid", "after");
  await head(page, "Suggested change 3 of 5");
  // Pressed on the new words themselves.
  await coming(page).first().click();
  await head(page, "Suggested change 1 of 5");
});

test("out of sight, the next one after the cursor is shown before it is gone past", async ({
  page,
}) => {
  await go(page, "The end", "before");
  await text(page).evaluate((dom) => {
    (dom as Dom).editor.commands.setTextSelection(3);
  });
  await page.evaluate(() => {
    scrollTo(0, document.body.scrollHeight);
  });
  await head(page, "Suggested change 1 of 5");
  await button(page, "Next").click();
  await head(page, "Suggested change 1 of 5");
  expect(await isClear(page)).toBe("clear");
});

test("typing beside one leaves it, and within it takes it off, with undo to bring it back", async ({
  page,
}) => {
  await go(page, "recieve", "before");
  await page.keyboard.type("all ");
  await go(page, "recieve", "after");
  await page.keyboard.type("d");
  expect(await own(page, 1)).toBe("They all recieved a piano, and Ruth sang.");
  expect(await inText(page)).toHaveLength(5);
  await page.waitForTimeout(600);
  // Right before and right after the new words, which the cursor goes past in one step.
  await go(page, "recie", "after");
  await page.keyboard.type("x");
  expect(await own(page, 1)).toBe("They all reciexved a piano, and Ruth sang.");
  expect(await inText(page)).toEqual(["two", "three", "four", "five"]);
  await head(page, "Suggested change 1 of 4");
  await page.keyboard.press("ControlOrMeta+z");
  expect(await own(page, 1)).toBe("They all recieved a piano, and Ruth sang.");
  expect(await inText(page)).toHaveLength(5);
  await saved(page);
  expect(await counted(page)).toBe(5);
});

for (const view of ["Editing", "Writing"])
  test(`the keys go over the new words as if they were not there, in ${view}`, async ({ page }) => {
    if (view === "Writing") await page.getByRole("button", { name: view, exact: true }).click();
    const at = () =>
      text(page).evaluate((dom) => {
        const { head, $head } = (dom as Dom).editor.state.selection;
        return head - $head.start();
      });
    const line = "They recieve a piano, and Ruth sang.";
    await go(page, "They rec", "after");
    const seen = [await at()];
    for (let step = 0; step < 4; step++) {
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(30);
      seen.push(await at());
    }
    expect(seen).toEqual([8, 9, 10, 11, 12]);
    for (let step = 0; step < 4; step++) await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(50);
    expect(await at()).toBe(8);
    // After the new words Backspace takes the letter before them, and before them Delete the next.
    await go(page, "They recie", "after");
    await page.keyboard.press("Backspace");
    expect(await own(page, 1)).toBe(line.replace("recie", "reci"));
    await page.keyboard.press("ControlOrMeta+z");
    expect(await own(page, 1)).toBe(line);
    await go(page, "They recie", "after");
    await page.keyboard.press("Delete");
    expect(await own(page, 1)).toBe(line.replace("reciev", "recie"));
    await page.keyboard.press("ControlOrMeta+z");
    // A comma that only is to come, with nothing that goes.
    await go(page, "Nobody knew", "after");
    await page.keyboard.press("Backspace");
    expect(await own(page, 2)).toBe("Nobody kne who had paid  for it.");
    await page.keyboard.press("ControlOrMeta+z");
    await go(page, "Nobody knew", "after");
    await page.keyboard.press("Delete");
    expect(await own(page, 2)).toBe("Nobody knewwho had paid  for it.");
    await page.keyboard.press("ControlOrMeta+z");
    expect(await inText(page)).toHaveLength(5);
  });

test("a word that is put together beside and within one", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", without.devtools);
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
  await go(page, "recieve", "before");
  await compose("all");
  await go(page, "recieve", "after");
  await compose("rs");
  expect(await own(page, 1)).toBe("They allrecievers a piano, and Ruth sang.");
  expect(await inText(page)).toHaveLength(5);
  await go(page, "recie", "after");
  await compose("né");
  expect(await own(page, 1)).toBe("They allrecienévers a piano, and Ruth sang.");
  expect(await inText(page)).toEqual(["two", "three", "four", "five"]);
});

test("copied words have none, and cut and pasted ones keep theirs", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.clipboard);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await go(page, "They recieve a piano");
  await page.keyboard.press("ControlOrMeta+c");
  const html = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return (await item?.getType("text/html"))?.text() ?? "";
  });
  expect(html).toContain("recieve");
  expect(html).not.toMatch(/receive|suggest/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("They recieve a piano");
  await page.keyboard.press("ControlOrMeta+x");
  expect(await inText(page)).toHaveLength(4);
  await go(page, "The end.", "before");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await inText(page)).toHaveLength(5);
  await expect(coming(page).last()).toHaveText("receive");
  await saved(page);
  expect(await counted(page)).toBe(5);
});

test("a chapter that is only read here shows neither the bar nor what is suggested", async ({
  page,
  browser,
}) => {
  const context = await browser.newContext({
    ...{ storageState: await page.context().storageState() },
    ...{ baseURL: new URL(page.url()).origin },
  });
  const other = await context.newPage();
  await other.goto("/write/3");
  await expect(other.getByRole("button", { name: "Continue here" })).toBeVisible();
  await expect(text(other)).toHaveAttribute("contenteditable", "false");
  await expect(bar(other)).toHaveCount(0);
  await expect(coming(other).first()).toBeHidden();
  await expect(gone(other).first()).toHaveCSS("text-decoration-line", "none");
  await context.close();
});

test("after all are rejected and the page was left, an earlier version brings them back", async ({
  page,
}) => {
  await button(page, "More for suggested changes").click();
  await page.getByRole("menuitem", { name: /^Reject all/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reject all" }).click();
  await saved(page);
  expect(await counted(page)).toBe(0);
  await page.reload();
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await expect(bar(page)).toHaveCount(0);
  await toVersions(page);
  await page
    .getByRole("region", { name: /^Today/ })
    .getByRole("link")
    .last()
    .click();
  await page.getByRole("link", { name: "Compare with now" }).click();
  await expect(
    page.getByText(
      "No words are different. This version has 5 suggested changes, and the text now has none.",
    ),
  ).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(page).toHaveURL(/\/write\/3$/);
  await head(page, "Suggested change 1 of 5");
  expect(await counted(page)).toBe(5);
});

test("under the chapters each has its number, and leads to its text", async ({ page }) => {
  const list = page.getByRole("region", { name: "Your marks" });
  const row = list.getByRole("button", { name: /^Suggested changes/ });
  await expect(row).toHaveText("Suggested changes6");
  await row.click();
  await expect(list.getByRole("link")).toHaveCount(2);
  await button(page, "Reject").click();
  await expect(row).toHaveText("Suggested changes5");
  await list.getByRole("link", { name: /The new building/ }).click();
  await expect(page).toHaveURL(/\/write\/6$/);
  await head(page, "Suggested change 1 of 1");
  await expect(row).toHaveText("Suggested changes5");
});

// --- a chapter with 400 of them

/** The long chapter with so many, spread over it. */
const many = (count: number, id: number): Piece => {
  const doc = structuredClone(longChapter[0]?.text) as unknown as {
    content: { type: string; content: object[] }[];
  };
  const lines = doc.content.filter(({ type }) => type === "paragraph");
  const each = Math.ceil(count / lines.length);
  let made = 0;
  for (const one of lines) {
    const [{ text } = { text: "" }] = one.content as { text: string }[];
    const pieces = text.split("chairs");
    one.content = pieces.flatMap((piece, at) => {
      if (at === 0) return [words(piece)];
      const isOne = made < count && at <= each;
      if (isOne) made += 1;
      return [
        isOne ? change("chairs", "benches", `n${String(made)}x`) : words("chairs"),
        words(piece),
      ];
    });
  }
  return { id, kind: "chapter", title: "All of it", text: doc, words: 20_000 };
};

test("all 400 are accepted at once, quickly, and are one step to undo", async ({
  page,
  stack,
  browserName,
}) => {
  test.setTimeout(90_000);
  await writeBook(stack.database, [many(400, 90)]);
  await open(page, 90);
  await head(page, "Suggested change 1 of 400");
  for (const [name, says] of [
    ["Reject all", "Rejected 400 suggested changes"],
    ["Accept all", "Accepted 400 suggested changes"],
  ] as const) {
    await button(page, "More for suggested changes").click();
    await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toContainText("400 suggested changes");
    expect(await axeViolations(page)).toEqual([]);
    const ms = await dialog.getByRole("button", { name }).evaluate(async (one: HTMLElement) => {
      const start = performance.now();
      one.click();
      await new Promise((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve));
      });
      return Math.round(performance.now() - start);
    });
    process.stdout.write(`${name}, 400: ${ms} ms\n`);
    if (browserName === "chromium") expect(ms).toBeLessThan(1_000);
    await expect(page.getByRole("status").filter({ hasText: says })).toHaveCount(1);
    await expect(bar(page).getByText("No more suggested changes in this chapter")).toBeFocused();
    expect(await inText(page)).toEqual([]);
    if (name === "Accept all") break;
    await page.keyboard.press("ControlOrMeta+z");
    await expect(bar(page).getByText(/^Suggested change \d+ of 400$/)).toBeVisible();
  }
  await expect(text(page)).toContainText("They carried the benches in");
  await saved(page);
  expect(await counted(page, 90)).toBe(0);
});

test("with 400 of them a key takes hardly longer than with none", async ({
  page,
  stack,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.speed);
  test.setTimeout(180_000);
  const middle: Record<number, number> = {};
  await writeBook(stack.database, [many(0, 90), many(400, 91)]);
  for (const [piece, count] of [
    [90, 0],
    [91, 400],
  ] as const) {
    await open(page, piece);
    await expect(coming(page)).toHaveCount(count);
    await text(page).locator("p").nth(120).click();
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
    const at = (part: number) =>
      Math.round((times[Math.floor(times.length * part)] ?? 0) * 10) / 10;
    process.stdout.write(
      `a key with ${count}: middle ${at(0.5)} ms, 95 in 100 ${at(0.95)} ms, slowest ${at(0.999)} ms\n`,
    );
    expect(times.length).toBeGreaterThan(200);
    expect(at(0.95)).toBeLessThan(50);
    middle[count] = at(0.5);
  }
  expect((middle[400] ?? 0) - (middle[0] ?? 0)).toBeLessThan(16);
});

// --- for anyone, at each width

for (const width of [390, 820, 1280])
  test(`nothing is amiss for anyone, and nothing is too small, at ${width}`, async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const problems: string[] = [];
    const context = await browser.newContext({
      ...{ storageState: await page.context().storageState(), hasTouch: width < 1280 },
      ...{ baseURL: new URL(page.url()).origin, viewport: { width, height: 844 } },
    });
    watchFor(context, problems);
    // Or the chapter would be open in two windows.
    await page.goto("/outline");
    const hand = await context.newPage();
    const look = async (name: string) => {
      const small = await bar(hand)
        .locator("button, a")
        .evaluateAll((all) =>
          all
            .map((one) => ({ name: one.textContent, box: one.getBoundingClientRect() }))
            .filter(({ box }) => box.height > 0 && (box.height < 44 || box.width < 44))
            .map(({ name, box }) => `${name} ${box.width} × ${box.height}`),
        );
      expect(small, name).toEqual([]);
      for (const chosen of ["light", "dark", "contrast"]) {
        await hand.evaluate((chosen) => {
          document.documentElement.dataset.scheme = chosen;
        }, chosen);
        expect(await axeViolations(hand), `${name} ${chosen}`).toEqual([]);
        expect(await overflow(hand), `${name} ${chosen}`).toBe(0);
        if (folder !== "")
          await hand.screenshot({ path: `${folder}/${name}-${chosen}-${width}.png` });
      }
    };
    await open(hand);
    await head(hand, "Suggested change 1 of 5");
    await look("first");
    await button(hand, "Next").click();
    await button(hand, "Next").click();
    await look("space");
    await button(hand, "Next").click();
    await look("footnote");
    expect(await isClear(hand)).toBe("clear");
    await button(hand, "Next").click();
    await look("long");
    // There is as much of the page to be seen as the bar takes, and more.
    const height = (await bar(hand).boundingBox())?.height ?? 0;
    expect(height).toBeLessThan(170);
    await button(hand, "More for suggested changes").click();
    await look("menu");
    await hand.getByRole("menuitem", { name: /^Accept all/ }).click();
    await look("question");
    await hand.getByRole("dialog").getByRole("button", { name: "Accept all" }).click();
    await expect(bar(hand).getByRole("link")).toBeVisible();
    await look("end");
    await context.close();
    expect(problems).toEqual([]);
  });
