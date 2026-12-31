import type { Editor } from "@tiptap/core";
import type { Locator, Page } from "@playwright/test";
import { block, heading, line, photo, words } from "../src/writing/sampleText";
import { smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { addPhotos } from "./photos";
import { sql } from "./run";
import { intoText, pressForApp, without } from "./screen";

/** Photos in the text: how they look and are selected, the keys, moving them, and their caption. */

/** Where to put pictures of it, to be looked at by hand. */
const folder = process.env.SHOTS_DIR ?? "";

const quoted = (words: string) => `'${words.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
type Dom = HTMLElement & { editor: Editor };
const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) => expect(page.getByText("All changes saved")).toBeVisible();
const figures = (page: Page) => text(page).locator("figure");
const panel = (page: Page) => page.getByRole("region", { name: "Photo", exact: true });

let ids: number[] = [];
const said = [{ type: "text" as const, text: "Eleven people before the hall, the first winter" }];
const chapter = () => {
  const [wide = 0, , , high = 0] = ids;
  return block(
    "doc",
    heading(1, "The first gathering", "gathering"),
    line(words("Then Thomas Avery came with the piano, and Ruth sang.")),
    photo(wide, "wide"),
    line(words("Nobody knew who had paid for it.")),
    photo(high, "high", { size: "half", caption: [words("The roof, "), words("later", "italic")] }),
    line(words("They sang until dark.")),
  );
};
const write = (database: string, content: object, id = 3) =>
  writeBook(
    database,
    id === 3
      ? smallBook.map((piece) =>
          piece.id === 3 ? { ...piece, text: content, words: 40, sections: [] } : piece,
        )
      : [{ id, kind: "chapter", title: "All of it", words: 3, text: content }],
  );
const open = async (page: Page, piece = 3) => {
  await page.goto(`/write/${piece}`);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
};

test.beforeEach(async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  ids = await addPhotos(page, [{ caption: said, credit: "Photo: Ann Lee" }, {}, {}, {}]);
  await write(stack.database, chapter());
  await open(page);
});

/** What stands where: P for a photo, and the first word of everything else. */
const order = (page: Page) =>
  text(page).evaluate((dom) =>
    (dom as Dom).editor.state.doc.children.map((node) =>
      node.type.name === "photo" ? "P" : (node.textContent.split(" ")[0] ?? ""),
    ),
  );
const chosen = (page: Page) => text(page).locator("figure.ProseMirror-selectednode");
const chooser = (page: Page) => page.getByRole("dialog", { name: "Put a photo into the text" });
const pressPhoto = async (page: Page) => {
  const button = page.getByRole("button", { name: "Photo", exact: true });
  // Where there is no room for it, it is in the menu of styles.
  if (!(await button.isVisible())) {
    await page.getByRole("button", { name: /^Style/ }).click();
    await page.getByRole("menuitem", { name: /^Photo/ }).click();
  } else await button.click();
  await expect(chooser(page).getByRole("list", { name: /^Photos/ })).toBeVisible();
};
/** Puts the cursor before or after these words. */
const go = async (page: Page, given: string, isAfter = false) => {
  await text(page).evaluate(
    (dom, [given, isAfter]) => {
      const { editor } = dom as Dom;
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        const index = (node.text ?? "").indexOf(given);
        if (index !== -1 && at === -1) at = pos + index + (isAfter ? given.length : 0);
      });
      editor.view.focus();
      editor.commands.setTextSelection(at);
    },
    [given, isAfter] as const,
  );
  await page.waitForTimeout(50);
};
test("with the keyboard alone: to a photo, letters below it, out, and back again", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a phone has no such keys");
  await go(page, "Ruth sang.", true);
  await page.keyboard.press("ArrowDown");
  await expect(chosen(page)).toHaveCount(1);
  await page.keyboard.type("New words.");
  expect(await order(page)).toEqual(["The", "Then", "P", "New", "Nobody", "P", "They"]);
  await expect(figures(page)).toHaveCount(2);
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  await expect(chosen(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Before.");
  expect(await order(page)).toEqual(["The", "Then", "P", "Before.", "New", "Nobody", "P", "They"]);
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  expect(await order(page)).toEqual(["The", "Then", "Before.", "New", "Nobody", "P", "They"]);
  await page.keyboard.press("ControlOrMeta+z");
  expect(await order(page)).toEqual(["The", "Then", "P", "Before.", "New", "Nobody", "P", "They"]);
  await saved(page);
  await open(page);
  await expect(figures(page)).toHaveCount(2);
});

test("a photo of the library is chosen for the text, and can be undone", async ({ page }) => {
  await go(page, "Nobody knew");
  await pressPhoto(page);
  expect(await axeViolations(page)).toEqual([]);
  expect(await overflow(page)).toBe(0);
  await chooser(page).getByRole("searchbox").fill("eleven");
  await expect(chooser(page).locator(".photo-tile")).toHaveCount(1);
  await chooser(page).locator(".photo-tile").click();
  await expect(chooser(page)).toHaveCount(0);
  expect(await order(page)).toEqual(["The", "Then", "P", "Nobody", "P", "P", "They"]);
  await expect(chosen(page)).toBeInViewport();
  await expect(chosen(page).locator("figcaption")).toContainText("Eleven people before the hall");
  await saved(page);
  await text(page).evaluate((dom) => (dom as Dom).editor.commands.undo());
  expect(await order(page)).toEqual(["The", "Then", "P", "Nobody", "P", "They"]);
});

test("and so with the keys alone", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone has no such keys");
  await go(page, "They sang");
  await pressForApp(page, "p");
  await expect(chooser(page).getByRole("searchbox")).toBeFocused();
  await page.keyboard.type("eleven");
  await expect(chooser(page).locator(".photo-tile")).toHaveCount(1);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(chooser(page).locator(".photo-tile")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("Below it.");
  expect(await order(page)).toEqual(["The", "Then", "P", "Nobody", "P", "They", "P", "Below"]);
  await pressForApp(page, "p");
  await expect(chooser(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(text(page)).toBeFocused();
  await saved(page);
});

test("a chapter of only photos can be written before the first and behind the last", async ({
  page,
  stack,
}) => {
  await page.goto("/outline");
  const [one = 0, two = 0] = ids;
  await write(stack.database, block("doc", photo(one, "one"), photo(two, "two")), 90);
  await open(page, 90);
  const place = async (index: number) => {
    const box = await figures(page).nth(index).boundingBox();
    if (box === null) throw new Error("no photo");
    return box;
  };
  // In the room before the first, and in that below the last, as a finger does it too.
  await figures(page).first().scrollIntoViewIfNeeded();
  const first = await place(0);
  await page.mouse.click(first.x + first.width / 2, first.y - 14);
  await page.keyboard.type("Before");
  expect(await order(page)).toEqual(["Before", "P", "P"]);
  await figures(page).last().scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    window.scrollBy(0, 300);
  });
  const last = await place(1);
  await page.mouse.click(last.x + 40, last.y + last.height + 60);
  await page.keyboard.type("Behind");
  expect(await order(page)).toEqual(["Before", "P", "P", "Behind"]);
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await figures(page).last().scrollIntoViewIfNeeded();
  const second = await place(1);
  await page.mouse.click(second.x + second.width / 2, second.y - 14);
  await page.keyboard.type("Between");
  expect(await order(page)).toEqual(["Before", "P", "Between", "P", "Behind"]);
});

test("a word that is put together with a photo selected stands below it once", async ({
  page,
  browserName,
  stack,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium can be told to put a word together.");
  test.setTimeout(120_000);
  await page.goto("/outline");
  const [one = 0, two = 0] = ids;
  const [a, b] = [line(words("Above")), line(words("Beneath"))];
  const cdp = await page.context().newCDPSession(page);
  const wrong: string[] = [];
  let piece = 100;
  for (const [place, blocks, expected] of [
    ["alone", [photo(one, "one")], ["P", "hello"]],
    ["first", [photo(one, "one"), b], ["P", "hello", "Beneath"]],
    ["between", [a, photo(one, "one"), b], ["Above", "P", "hello", "Beneath"]],
    ["last", [a, photo(one, "one")], ["Above", "P", "hello"]],
    ["before another", [photo(one, "one"), photo(two, "two")], ["P", "hello", "P"]],
  ] as const)
    for (const [key, code] of [
      ["Process", 229],
      ["Dead", 0],
      ["h", 229],
      ["Unidentified", 229],
      [null, 0],
    ] as const) {
      await write(stack.database, block("doc", ...blocks), ++piece);
      await open(page, piece);
      await figures(page).first().locator(".text-photo-frame").click();
      await expect(chosen(page)).toHaveCount(1);
      if (key !== null)
        await cdp.send("Input.dispatchKeyEvent", {
          ...{ type: "rawKeyDown", key, code: "KeyH", windowsVirtualKeyCode: code },
        });
      for (const text of ["h", "he", "hello"]) {
        const at = { selectionStart: text.length, selectionEnd: text.length };
        await cdp.send("Input.imeSetComposition", { text, ...at });
        await page.waitForTimeout(30);
      }
      await cdp.send("Input.insertText", { text: "hello" });
      await page.waitForTimeout(150);
      const found = await order(page);
      const seen = await text(page).evaluate((dom) =>
        [...dom.children].flatMap((one) =>
          one.tagName === "FIGURE" ? "P" : one.tagName === "P" ? one.textContent : [],
        ),
      );
      if ([found, seen].some((one) => one.join() !== expected.join()))
        wrong.push(`${place}, ${key}: ${found.join("|")}, on the page ${seen.join("|")}`);
      await saved(page);
      await page.goto("/outline");
    }
  expect(wrong).toEqual([]);
});

test("what is typed or said with a photo pressed stands below it, wherever it is", async ({
  page,
  stack,
}) => {
  test.setTimeout(120_000);
  await page.goto("/outline");
  const [one = 0, two = 0] = ids;
  const [a, b] = [line(words("Above")), line(words("Beneath"))];
  const wrong: string[] = [];
  let piece = 200;
  for (const [place, blocks, expected] of [
    ["alone", [photo(one, "one")], ["P", "hello"]],
    ["between", [a, photo(one, "one"), b], ["Above", "P", "hello", "Beneath"]],
    ["last", [a, photo(one, "one")], ["Above", "P", "hello"]],
    ["before another", [photo(one, "one"), photo(two, "two")], ["P", "hello", "P"]],
  ] as const)
    for (const way of ["keys", "no key"]) {
      await write(stack.database, block("doc", ...blocks), ++piece);
      await open(page, piece);
      await figures(page).first().locator(".text-photo-frame").click();
      await expect(chosen(page)).toHaveCount(1);
      // Where the details are not beside the text they are over it now.
      if (await page.getByRole("dialog").isVisible()) await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await text(page).focus();
      await expect(chosen(page)).toHaveCount(1);
      if (way === "keys") await page.keyboard.type("hello");
      // As a voice does it, or a list of emoji.
      else for (const part of ["hel", "lo"]) await page.keyboard.insertText(part);
      await page.waitForTimeout(100);
      const found = await order(page);
      if (found.join() !== expected.join()) wrong.push(`${place}, ${way}: ${found.join("|")}`);
      await saved(page);
      await page.goto("/outline");
    }
  expect(wrong).toEqual([]);
});

test("from the page of a photo to its place in the text", async ({ page }) => {
  await page.goto(`/photos/${ids[3]}`);
  await page.getByRole("link", { name: /A rented hall/ }).click();
  await expect(chosen(page)).toHaveCount(1);
  await expect(chosen(page)).toContainText("The roof, later");
  await expect(chosen(page)).toBeInViewport({ ratio: 0.5 });
  await expect(page.getByText(/not in the text any more/)).toHaveCount(0);
});

test("a double click on a photo of the library chooses it, and leaves the keys in the text", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a phone has no double click");
  await go(page, "Nobody knew");
  await pressPhoto(page);
  await chooser(page).locator(".photo-tile").first().dblclick();
  await expect(chooser(page)).toHaveCount(0);
  await expect(chosen(page)).toHaveCount(1);
  await expect(text(page)).toBeFocused();
  await page.keyboard.type("Below.");
  expect(await order(page)).toEqual(["The", "Then", "P", "Nobody", "P", "Below.", "P", "They"]);
});

test("in Editing too a photo can be put in, at every width", async ({ page, isMobile }) => {
  test.skip(isMobile, "the widths are chosen here");
  for (const width of [390, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: "Editing", exact: true }).click();
    await go(page, "Nobody knew");
    if (width === 1280) await pressPhoto(page);
    else {
      await page.getByRole("button", { name: "Cite", exact: true }).click();
      expect(await overflow(page)).toBe(0);
      expect(await axeViolations(page)).toEqual([]);
      if (folder !== "") await page.screenshot({ path: `${folder}/editing-cite-${width}.png` });
      await page.getByRole("menuitem", { name: /^Photo/ }).click();
    }
    await expect(chooser(page)).toBeVisible();
    await chooser(page).getByRole("button", { name: "Cancel" }).click();
    await expect(chooser(page)).toHaveCount(0);
  }
});

test("Ctrl+Home goes before a photo that is first, and Ctrl+End behind one that is last", async ({
  page,
  isMobile,
  stack,
}) => {
  test.skip(isMobile, "a phone has no such keys");
  await page.goto("/outline");
  const [one = 0, two = 0] = ids;
  await write(
    stack.database,
    block("doc", photo(one, "one"), line(words("Middle")), photo(two, "two")),
    90,
  );
  await open(page, 90);
  await go(page, "Middle");
  const isApple = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  const [first, last] = isApple
    ? ["Meta+ArrowUp", "Meta+ArrowDown"]
    : ["Control+Home", "Control+End"];
  await page.keyboard.press(first);
  await page.keyboard.type("Before");
  await page.keyboard.press(last);
  await page.keyboard.type("Behind");
  expect(await order(page)).toEqual(["Before", "P", "Middle", "P", "Behind"]);
});

test("a photo is dragged to another place, and stays the same one", async ({
  page,
  isMobile,
  browserName,
}) => {
  test.skip(isMobile, "a finger moves it with the buttons");
  test.skip(browserName === "webkit", "no test can drag there as a person does");
  const attrs = () =>
    text(page).evaluate((dom) =>
      (dom as Dom).editor.state.doc.children
        .filter(({ type }) => type.name === "photo")
        .map(({ attrs }) => attrs),
    );
  const before = await attrs();
  await page.setViewportSize({ width: 1280, height: 1600 });
  await figures(page)
    .nth(1)
    .dragTo(text(page).getByText("Then Thomas"), {
      targetPosition: { x: 10, y: 2 },
    });
  expect(await order(page)).toEqual(["The", "P", "Then", "P", "Nobody", "They"]);
  expect(await attrs()).toEqual(before.toReversed());
  await page.keyboard.press("ControlOrMeta+z");
  expect(await order(page)).toEqual(["The", "Then", "P", "Nobody", "P", "They"]);
});

test("a photo that is cut is pasted into another chapter", async ({
  page,
  context,
  isMobile,
  browserName,
}) => {
  test.skip(isMobile, "a phone has no such keys");
  test.skip(browserName === "webkit", without.clipboard);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await figures(page).nth(1).click();
  await page.keyboard.press("ControlOrMeta+x");
  await expect(figures(page)).toHaveCount(1);
  await saved(page);
  await open(page, 6);
  await text(page).locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(figures(page)).toHaveCount(1);
  await expect(figures(page).locator("figcaption")).toHaveText("The roof, later");
  await saved(page);
});

test("the panel: size, a caption for this place, moving, and taking it out", async ({ page }) => {
  await figures(page).first().click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText(/too small to print well/)).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  expect(await overflow(page)).toBe(0);
  await panel(page).getByRole("radio", { name: "On a page of its own" }).check();
  await expect(figures(page).first()).toContainText("On a page of its own");
  await panel(page).getByLabel("Use the caption of the library").uncheck();
  const caption = panel(page).getByRole("textbox", { name: "Caption for this place" });
  await caption.click();
  // The end of its last line, wherever it was pressed.
  for (const key of ["ArrowDown", "ArrowDown", "End"]) await page.keyboard.press(key);
  await page.keyboard.type(", all of them");
  await expect(figures(page).first().locator("figcaption")).toHaveText(
    "Eleven people before the hall, the first winter, all of them Photo: Ann Lee",
  );
  await panel(page).getByRole("button", { name: "Move down" }).click();
  expect(await order(page)).toEqual(["The", "Then", "Nobody", "P", "P", "They"]);
  await panel(page).getByRole("button", { name: "Move up" }).click();
  await saved(page);
  await panel(page).getByRole("button", { name: "Take out of the text" }).click();
  expect(await order(page)).toEqual(["The", "Then", "Nobody", "P", "They"]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await saved(page);
});

test("a photo that is removed says so in its place, and can be taken out", async ({ page }) => {
  const [one = 0] = ids;
  const headers = { Origin: new URL(page.url()).origin };
  await page.request.post(`/api/photos/${one}/remove`, { headers });
  await open(page);
  const gone = figures(page).first();
  await expect(gone).toContainText("This photo was removed from your photos.");
  await gone.click();
  await expect(panel(page)).toContainText("It is not printed.");
  await panel(page).getByRole("button", { name: "Take out of the text" }).click();
  await expect(figures(page)).toHaveCount(1);
});

test("one that is prepared says so, and comes by itself", async ({ page, stack }) => {
  await page.goto("/outline");
  await stack.stopWorker();
  const headers = { Origin: new URL(page.url()).origin };
  const { drawn } = await import("./photos");
  const picture = drawn(20, 600, 400);
  const begun = await page.request.post("/api/uploads", {
    data: { purpose: "photo", file_name: "late.png", bytes: picture.length, key: "late00000000" },
    headers,
  });
  const { id: upload_id } = (await begun.json()) as { id: number };
  await page.request.put(`/api/uploads/${upload_id}/file?at=0`, {
    ...{ data: picture, headers: { ...headers, "Content-Type": "application/octet-stream" } },
  });
  const made = await page.request.post("/api/photos", {
    ...{ data: { key: "late00000000", upload_id }, headers },
  });
  const { photo: late } = (await made.json()) as { photo: { id: number } };
  await write(stack.database, block("doc", line(words("a")), photo(late.id, "late")), 90);
  await open(page, 90);
  await expect(figures(page)).toContainText("This photo is being prepared.");
  stack.startWorker();
  await expect(figures(page).locator("img")).toHaveJSProperty("naturalWidth", 600, {
    timeout: 40_000,
  });
  await expect(figures(page)).not.toContainText("being prepared");
});

test("versions show their photos, and a comparison shows them small", async ({
  page,
  isMobile,
  stack,
}) => {
  await sql(
    `USE ${stack.database}; INSERT INTO piece_versions (id, piece_id, revision, title, text, words, created_at, created_by, reason) VALUES (70, 3, 1, 'A rented hall', ${quoted(JSON.stringify(chapter()))}, 40, UTC_TIMESTAMP(6) - INTERVAL 90 MINUTE, (SELECT id FROM users LIMIT 1), 'writing');`,
  );
  await intoText(page, isMobile);
  await figures(page).first().click();
  await panel(page).getByRole("button", { name: "Take out of the text" }).click();
  await expect(figures(page)).toHaveCount(1);
  await saved(page);
  const isDrawn = (one: Locator) =>
    expect
      .poll(() => one.evaluate((dom) => (dom as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  await page.goto("/write/3/versions?version=70");
  await expect(page.locator(".paper figure img")).toHaveCount(2);
  await isDrawn(page.locator(".paper figure img").first());
  await page.goto("/write/3/versions?version=70&with=now");
  const small = page.locator(".compared-photo", { hasText: "with the caption of the library" });
  await small.first().scrollIntoViewIfNeeded();
  await isDrawn(small.locator("img").first());
  expect((await small.locator("img").first().boundingBox())?.height).toBeLessThan(150);
  expect(await overflow(page)).toBe(0);
  expect(await axeViolations(page)).toEqual([]);
  if (folder !== "")
    await page.screenshot({ path: `${folder}/compare-${isMobile ? "phone" : "1280"}.png` });
});

test("the tools stay in one row with Photo among them", async ({ page, browser }) => {
  test.skip(page.viewportSize()?.width !== 1280, "the widths are chosen here");
  await page.goto("/outline");
  for (const [hasTouch, scheme, sizes] of [
    [false, "light", [820, 1090, 1280, 1440]],
    [true, "light", [820, 1090, 1280, 1366]],
    [true, "contrast", [820, 1090, 1280, 1366]],
  ] as const) {
    const context = await browser.newContext({
      ...{ hasTouch, storageState: await page.context().storageState() },
    });
    const own = await context.newPage();
    await own.goto(new URL("/write/3", page.url()).href);
    await expect(own.locator(".tools")).toBeVisible();
    // Its lines are thicker.
    await own.evaluate((to) => (document.documentElement.dataset.scheme = to), scheme);
    for (const width of sizes)
      for (const view of ["Editing", "Writing"]) {
        await own.setViewportSize({ width, height: 900 });
        await own.getByRole("button", { name: view, exact: true }).click();
        const button = own.getByRole("button", { name: "Photo", exact: true });
        await expect(button).toBeVisible({ visible: width >= 1088 });
        // The widest of the styles, as in a list with numbers.
        if (view === "Writing")
          await own.locator(".tools .tool-style").evaluate((dom) => {
            (dom.firstChild as Text).data = "Numbers";
          });

        const middles = await own.locator(".tools button:visible").evaluateAll((all) =>
          all.map((one) => {
            const { top, bottom } = one.getBoundingClientRect();
            return (top + bottom) / 2;
          }),
        );
        const apart = Math.max(...middles) - Math.min(...middles);
        expect.soft(apart, `${view} at ${width}, touch: ${hasTouch}, ${scheme}`).toBeLessThan(12);
        expect(await overflow(own)).toBe(0);
        if (folder !== "")
          await own.screenshot({
            path: `${folder}/tools-${width}-${view}${hasTouch ? "-touch" : ""}-${scheme}.png`,
            clip: { x: 0, y: 0, width, height: 130 },
          });
      }
    // Below the page on a phone there would be less of the text above the keys otherwise.
    await own.setViewportSize({ width: scheme === "contrast" ? 412 : 390, height: 844 });
    for (const view of ["Editing", "Writing"]) {
      await own.getByRole("button", { name: view, exact: true }).click();
      expect((await own.locator(".tools-below").boundingBox())?.height, view).toBeLessThan(60);
      expect(await overflow(own)).toBe(0);
    }
    // Each name of a style is as wide as the others, or the row would break at some of them.
    const style = own.locator(".tools-below .tool-style");
    const widths = await style.evaluate((dom) => {
      const name = dom.firstChild as Text;
      const before = name.data;
      const all = ["Body", "Section", "Topic", "Quote", "Bullets", "Numbers"].map((one) => {
        name.data = one;
        return dom.getBoundingClientRect().width;
      });
      name.data = before;
      return all;
    });
    expect(Math.max(...widths) - Math.min(...widths), widths.join(" ")).toBeLessThan(0.5);
    await context.close();
  }
});

test("opening a chapter with 60 photos moves nothing, and a key stays under 50 ms", async ({
  page,
  stack,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.speed);
  test.setTimeout(180_000);
  await page.goto("/outline");
  const sentence = "They carried all the chairs in and out again, and nobody knew why. ";
  const long = Array.from({ length: 60 }, (_, at) => [
    line(words(`Line ${at}. ${sentence.repeat(13)}`)),
    photo(ids[at % 4] ?? 0, `p${at}x`, at % 3 === 0 ? { size: "half" } : {}),
    line(words(sentence.repeat(13))),
  ]).flat();
  await write(stack.database, block("doc", ...long), 90);
  // Every picture comes late, as over a slow line.
  await page.route("**/api/photos/*/file/large?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.continue().catch(() => undefined);
  });
  await open(page, 90);
  const places = () =>
    text(page).evaluate((dom) =>
      [...dom.children].map((one) => Math.round(one.getBoundingClientRect().top + scrollY)),
    );
  const before = await places();
  expect(before.length).toBeGreaterThan(170);
  await expect(figures(page).first().locator("img")).toHaveJSProperty("complete", true);
  await expect
    .poll(() =>
      figures(page)
        .first()
        .locator("img")
        .evaluate((one) => (one as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  expect(await places()).toEqual(before);
  await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForTimeout(2_500);
  expect(await places()).toEqual(before);
  await text(page).locator("p").nth(60).click();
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
  await page.keyboard.type("They sang until it was dark, and then a while longer. ".repeat(3), {
    delay: 60,
  });
  const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
  times.sort((a, b) => a - b);
  const at = (part: number) => Math.round(times[Math.floor(times.length * part)] ?? 0);
  process.stdout.write(`a key: middle ${at(0.5)} ms, 95 in 100 ${at(0.95)} ms\n`);
  expect(times.length).toBeGreaterThan(150);
  expect(at(0.95)).toBeLessThan(50);
});

for (const [width, height] of [
  [390, 844],
  [820, 1180],
  [1280, 900],
] as const)
  test(`photos at ${width} pixels, in three schemes`, async ({ page, browser }) => {
    test.skip(page.viewportSize()?.width !== 1280, "the widths are chosen here");
    const context = await browser.newContext({
      ...{ viewport: { width, height }, hasTouch: width < 1000, isMobile: width < 500 },
      storageState: await page.context().storageState(),
    });
    const problems: string[] = [];
    watchFor(context, problems);
    // Else it would only be read there.
    await page.goto("/outline");
    const own = await context.newPage();
    await own.goto(new URL("/write/3", page.url()).href);
    await expect(figures(own).first().locator("img")).toBeVisible();
    // Never higher than most of the screen, and in the shape of the photo.
    for (const one of await figures(own).locator(".text-photo-frame").all()) {
      await one.scrollIntoViewIfNeeded();
      const box = await one.boundingBox();
      expect(box?.height).toBeLessThan(height * 0.75);
      const shape = await one
        .locator("canvas")
        .evaluate((dom) => (dom as HTMLCanvasElement).width / (dom as HTMLCanvasElement).height);
      expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(shape, 1);
    }
    for (const scheme of ["light", "dark", "contrast"]) {
      await own.evaluate((scheme) => {
        document.documentElement.dataset.scheme = scheme;
        window.scrollTo(0, 0);
      }, scheme);
      expect(await overflow(own)).toBe(0);
      expect(await axeViolations(own)).toEqual([]);
      if (folder !== "")
        await own.screenshot({ path: `${folder}/text-${width}-${scheme}.png`, fullPage: true });
      await figures(own).first().click();
      await own.waitForTimeout(200);
      if (width === 820) await expect(panel(own)).toBeVisible();
      expect(await axeViolations(own)).toEqual([]);
      if (folder !== "") await own.screenshot({ path: `${folder}/panel-${width}-${scheme}.png` });
      if (width < 1088) await own.keyboard.press("Escape");
      if (folder === "") continue;
      await pressPhoto(own);
      await own.waitForTimeout(300);
      await own.screenshot({ path: `${folder}/choose-${width}-${scheme}.png` });
      await own.keyboard.press("Escape");
    }
    expect(problems).toEqual([]);
    await context.close();
  });
