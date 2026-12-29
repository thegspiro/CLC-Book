import type { Locator, Page } from "@playwright/test";
import { longBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";

interface Row {
  id: number;
  sections: { id: string; title: string }[];
}

/** Sends a change as the screen does, to build a book quickly. */
async function send(page: Page, path: string, data: object, method = "POST") {
  const response = await page.request.fetch(`/api/outline${path}`, {
    method,
    data,
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(response.ok(), `${path} ${await response.text()}`).toBe(true);
  return (await response.json()) as {
    front: Row[];
    body: (Row & { chapters?: Row[] })[];
    loose: Row[];
  };
}

/** Preface; Part one: A rented hall, Breaking ground; Part two: The new building; and Missions. */
async function smallBook(page: Page): Promise<void> {
  const piece = (kind: string, place: string, title: string, more = {}) =>
    send(page, "/pieces", { kind, place, title, ...more });
  await piece("page", "front", "Preface");
  await piece("part", "body", "Part one: Beginnings");
  const one = (await piece("part", "body", "Part two: Growth")).body;
  const [first = 0, second = 0] = one.map((entry) => entry.id);
  await piece("chapter", "body", "A rented hall", { part_id: first });
  await piece("chapter", "body", "Breaking ground", { part_id: first });
  const { body } = await piece("chapter", "body", "The new building", { part_id: second });
  const hall = body[0]?.chapters?.[0]?.id ?? 0;
  const building = body[1]?.chapters?.[0]?.id ?? 0;
  const section = (piece_id: number, title: string, level = 1) =>
    send(page, "/sections", { piece_id, title, level });
  await section(hall, "The first gathering");
  await section(hall, "The borrowed piano", 2);
  await section(hall, "The first winter", 2);
  await section(hall, "Finding a home");
  await section(building, "The roof");
  await piece("page", "loose", "Missions");
  await page.reload();
  await expect(rowOf(page, "Preface")).toBeVisible();
}

/** A link to the writing, or a button for a part, which has none. */
const titleOf = (page: Page, title: string) =>
  page
    .locator("[data-part=title]")
    .and(
      page
        .getByRole("link", { name: title, exact: true })
        .or(page.getByRole("button", { name: title, exact: true })),
    );
const rowOf = (page: Page, title: string) =>
  page.locator("[data-key]").filter({ has: titleOf(page, title) });
const more = (page: Page, title: string) =>
  page.getByRole("button", { name: `More for ${title}`, exact: true });

/** The titles from top to bottom, each as far in as it stands. */
const order = (page: Page) =>
  page.locator("[data-key]").evaluateAll((all) =>
    all.map((row) => {
      const depth = Number(/depth-(\d)/.exec(row.getAttribute("class") ?? "")?.[1]);
      return "  ".repeat(depth) + (row.querySelector(".row-title")?.textContent ?? "");
    }),
  );

async function choose(page: Page, title: string, what: string) {
  await more(page, title).click();
  await page.getByRole("menuitem", { name: what, exact: true }).click();
}

/** After reading it from the server again. */
async function kept(page: Page) {
  await page.reload();
  await expect(page.locator("[data-key]").first()).toBeVisible();
  return order(page);
}

/** Drags by the handle, and checks that the line is where it is said to be before letting go. */
async function drag(
  page: Page,
  title: string,
  to: Locator,
  height: number,
  line: { row: string; edge: "above" | "below" } | null,
) {
  const from = await rowOf(page, title).locator(".handle").boundingBox();
  const box = await to.boundingBox();
  if (from === null || box === null) throw new Error("not to be seen");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + from.height / 2 + 6, { steps: 3 });
  await page.mouse.move(box.x + 200, box.y + box.height * height, { steps: 6 });
  await page.mouse.move(box.x + 201, box.y + box.height * height);
  const shown = page.locator(".line-above, .line-below");
  if (line === null) await expect(shown).toHaveCount(0);
  else {
    await expect(shown).toHaveCount(1);
    await expect(shown.locator(".row-title")).toHaveText(line.row);
    await expect(shown).toHaveClass(new RegExp(`line-${line.edge}`));
  }
  await page.mouse.up();
}

test.beforeEach(async ({ page, setupUrl }) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await setUp(page, setupUrl);
});

test("from an empty book to a chapter, a section, a status, and a note", async ({ page }) => {
  await expect(page.getByText(/Your book begins here/)).toBeVisible();
  await page.getByRole("button", { name: "Add chapter" }).click();
  await expect(page.getByLabel("Title")).toBeFocused();
  await page.keyboard.type("A rented hall");
  await page.keyboard.press("Enter");
  await expect(titleOf(page, "A rented hall")).toBeFocused();
  await choose(page, "A rented hall", "Add section in it");
  await page.getByLabel("Title").fill("Finding a home");
  await page.getByRole("button", { name: "Add section" }).click();
  await expect(rowOf(page, "Finding a home")).toBeVisible();

  await choose(page, "Finding a home", "Rename");
  await page.keyboard.type("A home at last");
  await page.keyboard.press("Enter");
  await expect(titleOf(page, "A home at last")).toBeFocused();
  await page.getByLabel("Status of A home at last").selectOption("Ready for review");
  await choose(page, "A home at last", "Note");
  await page.getByLabel("Planning note for A home at last").fill("Ask about the lease");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByLabel(/^Planning note/)).toHaveCount(0);

  expect(await kept(page)).toEqual(["A rented hall", "  A home at last"]);
  await expect(page.getByLabel("Status of A home at last")).toHaveValue("ready");
  await page.getByRole("button", { name: "Note for A home at last" }).click();
  await expect(page.getByLabel(/^Planning note/)).toHaveValue("Ask about the lease");
});

test("a chapter is dragged into a part, a section into a chapter, and a topic into a section", async ({
  page,
}) => {
  await smallBook(page);
  await drag(page, "Breaking ground", rowOf(page, "Part two: Growth"), 0.8, {
    row: "Part two: Growth",
    edge: "below",
  });
  await expect.poll(() => order(page)).toContain("  Breaking ground");
  // On another chapter: at its end.
  await drag(page, "Finding a home", rowOf(page, "The new building"), 0.3, {
    row: "The roof",
    edge: "below",
  });
  await expect(page.locator("[aria-live=polite]")).toHaveText("Moved Finding a home to chapter 3");
  await drag(page, "The borrowed piano", rowOf(page, "Finding a home"), 0.8, {
    row: "Finding a home",
    edge: "below",
  });
  const expected = [
    "Preface",
    "Part one: Beginnings",
    "  A rented hall",
    "    The first gathering",
    "      The first winter",
    "Part two: Growth",
    "  Breaking ground",
    "  The new building",
    "    The roof",
    "    Finding a home",
    "      The borrowed piano",
    "Missions",
  ];
  await expect.poll(() => order(page)).toEqual(expected);
  expect(await kept(page)).toEqual(expected);
  // Where it cannot go there is no line, and letting go does nothing.
  await drag(page, "The roof", rowOf(page, "Part one: Beginnings"), 0.5, null);
  await drag(page, "The borrowed piano", rowOf(page, "Breaking ground"), 0.5, null);
  expect(await order(page)).toEqual(expected);
});

test("a loose piece is dragged into a chapter, and a section out to the loose pieces", async ({
  page,
}) => {
  await smallBook(page);
  await drag(page, "Missions", rowOf(page, "The new building"), 0.5, {
    row: "The roof",
    edge: "below",
  });
  await expect.poll(() => order(page)).toContain("    Missions");
  await drag(page, "Finding a home", page.locator("[data-shelf=loose]"), 0.5, null);
  await expect(page.getByRole("region", { name: "Loose pieces" }).getByRole("row")).toHaveCount(2);
  expect((await kept(page)).slice(-3)).toEqual(["    The roof", "    Missions", "Finding a home"]);
});

test("the same by keyboard, and undo names what it undoes", async ({ page }) => {
  await smallBook(page);
  // Move up, through the menu of the row.
  await more(page, "The first winter").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("m"); // the first that begins with it
  await page.keyboard.press("Enter");
  await expect(more(page, "The first winter")).toBeFocused();
  await expect
    .poll(async () => (await order(page)).slice(3, 6))
    .toEqual(["    The first gathering", "      The first winter", "      The borrowed piano"]);

  // Move to
  const move = rowOf(page, "Finding a home").getByRole("button", { name: /^Move to/ });
  await move.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Move “Finding a home”" });
  await expect(dialog.getByRole("radio", { checked: true })).toBeFocused();
  await page.keyboard.press("ArrowDown"); // In 2. Breaking ground
  await page.keyboard.press("Enter");
  await expect(page.locator("[aria-live=polite]")).toHaveText("Moved Finding a home to chapter 2");
  await expect(move).toBeFocused();
  await page.getByRole("button", { name: "Undo move" }).click();
  await expect.poll(async () => (await order(page))[6]).toBe("    Finding a home");

  await choose(page, "Preface", "Delete");
  await expect(
    page.getByRole("button", { name: "Part one: Beginnings", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Undo delete" }).click();
  await expect(rowOf(page, "Preface")).toBeVisible();
});

test("two changes in quick succession both land, and a failed one goes back", async ({ page }) => {
  await smallBook(page);
  await page.route("**/api/outline/move", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await choose(page, "Breaking ground", "Move up");
  await choose(page, "The first winter", "Move up");
  const expected = [
    ...["Preface", "Part one: Beginnings", "  Breaking ground", "  A rented hall"],
    ...["    The first gathering", "      The first winter", "      The borrowed piano"],
  ];
  // At once, before either is answered.
  expect((await order(page)).slice(0, 7)).toEqual(expected);
  await expect(page.getByRole("button", { name: "Undo move" })).not.toHaveAttribute(
    "aria-disabled",
  );
  expect((await kept(page)).slice(0, 7)).toEqual(expected);

  await page.unroute("**/api/outline/move");
  await page.route("**/api/outline/move", (route) => route.abort());
  await choose(page, "Breaking ground", "Move down");
  await expect(page.getByRole("alert")).toContainText("“Breaking ground” was not moved.");
  await expect.poll(async () => (await order(page))[2]).toBe("  Breaking ground");
  await expect(more(page, "Breaking ground")).toBeFocused();
});

/** Every answer to a change comes this much later. */
const slowly = (page: Page, ms: number) =>
  page.route(/\/api\/outline\/./, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fulfill({ response });
  });
const typed = " the good words did fall down and more";

test("typing during a slow move goes on in the title, and nothing else happens", async ({
  page,
}) => {
  await smallBook(page);
  const before = await order(page);
  await slowly(page, 700);
  for (const what of ["Move up", "Move down", "Make it a topic"]) {
    await choose(page, "Finding a home", what);
    await choose(page, "Breaking ground", "Rename");
    await page.keyboard.press("End");
    await page.keyboard.type(typed, { delay: 40 });
    await expect(page.getByLabel("Title of Breaking ground")).toHaveValue(
      `Breaking ground${typed}`,
    );
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  expect(await order(page)).toHaveLength(before.length);
  await expect(page.getByRole("region", { name: "Trash" }).getByText("0 pieces")).toBeVisible();
});

test("typing during a slow note and a slow add presses nothing", async ({ page }) => {
  await smallBook(page);
  await slowly(page, 700);
  await choose(page, "Preface", "Note");
  await page.getByLabel("Planning note for Preface").fill("Ask");
  await page.getByRole("button", { name: "Save note" }).click();
  await choose(page, "Breaking ground", "Rename");
  await page.keyboard.press("End");
  await page.keyboard.type(typed, { delay: 40 });
  await expect(page.getByLabel("Title of Breaking ground")).toHaveValue(`Breaking ground${typed}`);
  await page.keyboard.press("Escape");
  await expect(page.getByLabel(/^Planning note/)).toHaveCount(0);

  await page.getByRole("button", { name: "Add chapter" }).click();
  await page.getByLabel("Title").fill("Later");
  await page.keyboard.press("Enter");
  await page.keyboard.type(typed, { delay: 40 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect((await kept(page)).filter((title) => title.includes("Later"))).toEqual(["  Later"]);
});

test("an answer that is cut off after the change was made does not make it twice", async ({
  page,
}) => {
  await smallBook(page);
  await page.route("**/api/outline/pieces", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Add chapter" }).click();
  await page.getByLabel("Title").fill("Later");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect((await order(page)).filter((title) => title.includes("Later"))).toEqual(["  Later"]);
});

test("an unsaved note follows its section to become a chapter, and set aside", async ({ page }) => {
  await smallBook(page);
  await choose(page, "Finding a home", "Note");
  const note = page.getByLabel("Planning note for Finding a home");
  await note.fill("Ask about the lease");
  await choose(page, "Finding a home", "Make it a chapter");
  await expect.poll(() => order(page)).toContain("  Finding a home");
  await expect(note).toHaveValue("Ask about the lease");
  await choose(page, "Finding a home", "Set aside");
  await expect.poll(async () => (await order(page)).at(-1)).toBe("Finding a home");
  await expect(note).toHaveValue("Ask about the lease");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("button", { name: "Note for Finding a home" })).toBeVisible();
});

for (const { what, above, topic, joined } of [
  { what: "neither is saved", above: "typed", topic: "typed" },
  { what: "the one above is not saved", above: "typed", topic: "saved" },
  { what: "the one above is untouched", above: "untouched", topic: "saved" },
].map((one) => ({ ...one, joined: one.above === "typed" ? "Above\nBelow" : "Below" })))
  test(`combining with the note above open keeps both notes: ${what}`, async ({ page }) => {
    await smallBook(page);
    const noteOf = (title: string) => page.getByLabel(`Planning note for ${title}`);
    await choose(page, "The first winter", "Note");
    await noteOf("The first winter").fill("Below");
    if (topic === "saved") {
      await page.getByRole("button", { name: "Save note" }).click();
      await expect(noteOf("The first winter")).toHaveCount(0);
    }
    await choose(page, "The borrowed piano", "Note");
    const note = noteOf("The borrowed piano");
    if (above === "typed") await note.fill("Above");
    await choose(page, "The first winter", "Combine with the one before");
    await expect(rowOf(page, "The first winter")).toHaveCount(0);
    await expect(note).toHaveValue(joined);
    await note.press("Control+End");
    await note.pressSequentially("!");
    await expect(note).toHaveValue(`${joined}!`);
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(note).toHaveCount(0);
    await page.reload();
    await choose(page, "The borrowed piano", "Note");
    await expect(note).toHaveValue(`${joined}!`);
  });

test("the buttons at the top take one line at 390, and hide no focus at 320", async ({ page }) => {
  await smallBook(page);
  const combine = async () => {
    await choose(page, "The first winter", "Combine with the one before");
    await expect(page.getByRole("button", { name: "Undo combine" })).toBeVisible();
  };
  const putBack = async () => {
    await choose(page, "Preface", "Delete");
    await page.getByRole("button", { name: /^Trash/ }).click();
    await page.getByRole("button", { name: "Put back" }).click();
    await expect(page.getByRole("button", { name: "Undo put back" })).toBeVisible();
  };
  for (const step of [combine, putBack]) {
    await page.setViewportSize({ width: 1280, height: 1200 });
    await step();
    for (const width of [390, 375, 360, 320]) {
      await page.setViewportSize({ width, height: 600 });
      await more(page, "Missions").focus();
      for (let row = 0; row < 12; row++) {
        await page.keyboard.press("Shift+Tab");
        const bar = await page.locator(".outline-head .actions").boundingBox();
        const top = await page.evaluate(() => document.activeElement?.getBoundingClientRect().top);
        expect(top, `${width}`).toBeGreaterThanOrEqual((bar?.y ?? 0) + (bar?.height ?? 0));
        if (width === 390) expect(bar?.height).toBeLessThan(60);
      }
    }
  }
});

test("splitting, combining, and turning one kind into another", async ({ page }) => {
  await smallBook(page);
  await choose(page, "Finding a home", "Make it a topic");
  await expect.poll(() => order(page)).toContain("      Finding a home");
  await choose(page, "Finding a home", "Make it a section");
  await expect.poll(() => order(page)).toContain("    Finding a home");
  await choose(page, "Finding a home", "Make it a chapter");
  await expect.poll(() => order(page)).toContain("  Finding a home");
  await expect(more(page, "Finding a home")).toBeFocused();
  await choose(page, "Finding a home", "Combine with the one before");
  await expect.poll(() => order(page)).toContain("    Finding a home");
  await choose(page, "Finding a home", "Split here");
  await expect.poll(() => order(page)).toContain("  Finding a home");
  await expect(page.getByRole("button", { name: "Undo split" })).toBeVisible();
  await choose(page, "The first winter", "Combine with the one before");
  await expect(rowOf(page, "The first winter")).toHaveCount(0);
});

test("the trash: back again, back elsewhere, and gone for good", async ({ page }) => {
  await smallBook(page);
  await choose(page, "The roof", "Delete");
  await choose(page, "The new building", "Delete");
  const trash = page.getByRole("region", { name: "Trash" });
  await expect(trash.getByText("2 pieces")).toBeVisible();
  await trash.getByRole("button", { name: "Trash" }).click();
  await expect(trash.getByText("30 days left")).toHaveCount(2);
  // Its chapter is in the trash as well.
  await trash.getByRole("button", { name: "Put back The roof" }).click();
  await expect(page.getByText(/“The roof” is now in Loose pieces, because/)).toBeVisible();
  await expect(titleOf(page, "The roof")).toBeFocused();
  await trash.getByRole("button", { name: "Delete for good The new building" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete “The new building” for good?" });
  await dialog.getByRole("button", { name: "Delete for good" }).click();
  await expect(trash.getByText("0 pieces")).toBeVisible();
  expect(await kept(page)).not.toContain("  The new building");
});

test("with a finger there are no handles, and Move to does the work", async ({ browser, page }) => {
  await smallBook(page);
  const context = await browser.newContext({
    ...{ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } },
    storageState: await page.context().storageState(),
  });
  const phone = await context.newPage();
  await phone.goto(page.url());
  await expect(rowOf(phone, "Preface")).toBeVisible();
  await expect(phone.locator(".handle")).toHaveCount(0);
  await rowOf(phone, "Finding a home")
    .getByRole("button", { name: /^Move to/ })
    .tap();
  await phone.getByText("In 2. Breaking ground").tap();
  await phone.getByRole("button", { name: "Move", exact: true }).tap();
  await expect(phone.locator("[aria-live=polite]")).toHaveText("Moved Finding a home to chapter 2");
  await context.close();
});

test("a long book stays quick, folds, and scrolls while something is dragged", async ({
  page,
  stack,
}) => {
  await writeBook(stack.database, longBook);
  await page.reload();
  await expect(page.locator("[data-key]")).toHaveCount(125);
  // From the press to the next picture on the screen.
  const took = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const start = performance.now();
        document.querySelector<HTMLButtonElement>("[data-part=fold]")?.click();
        requestAnimationFrame(() =>
          setTimeout(() => {
            resolve(performance.now() - start);
          }),
        );
      }),
  );
  expect(took).toBeLessThan(200);
  await expect(page.locator("[data-key]")).toHaveCount(121);

  const handle = await rowOf(page, "Story 2").locator(".handle").boundingBox();
  if (handle === null) throw new Error("no handle");
  await page.mouse.move(handle.x + 8, handle.y + 20);
  await page.mouse.down();
  await page.mouse.move(handle.x + 40, handle.y + 60, { steps: 4 });
  await page.mouse.move(400, 1190, { steps: 6 });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1500);
  await page.mouse.move(400, 500, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator("[aria-live=polite]")).toHaveText(/^Moved Story 2/);

  // Undo is in reach wherever the page is, and covers no row that has the focus.
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("button", { name: "More for Story 20", exact: true }).focus();
    const undo = page.getByRole("button", { name: "Undo move" });
    await expect(undo).toBeInViewport();
    const bar = await page.locator(".outline-head .actions").boundingBox();
    expect(bar?.height).toBeLessThan(60);
    await page.keyboard.press("Shift+Tab");
    for (let row = 0; row < 30; row++) await page.keyboard.press("Shift+Tab");
    const top = await page.evaluate(() => document.activeElement?.getBoundingClientRect().top);
    expect(top).toBeGreaterThanOrEqual((bar?.y ?? 0) + (bar?.height ?? 0));
  }
  await page.setViewportSize({ width: 1280, height: 1200 });

  await page.getByRole("button", { name: "Fold all" }).click();
  await expect(page.locator("[data-key]")).toHaveCount(25);
  await page.reload();
  await expect(page.locator("[data-key]")).toHaveCount(25);
});

for (const width of [390, 820, 1280])
  test(`no sideways scrolling, and nothing amiss for anyone, at ${width}`, async ({ page }) => {
    test.setTimeout(90_000);
    await smallBook(page);
    await choose(page, "Preface", "Delete");
    await choose(page, "The new building", "Rename");
    await page.keyboard.type("The very long story of how the new building came to be ".repeat(3));
    await page.keyboard.press("Enter");
    await choose(page, "Finding a home", "Note");
    await page.getByLabel(/^Planning note/).fill("Ask about the lease");
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByLabel(/^Planning note/)).toHaveCount(0);
    const check = async (what: string) => {
      expect(await overflow(page), what).toBe(0);
      expect(await axeViolations(page), what).toEqual([]);
    };
    for (const scheme of ["Light", "Dark", "High contrast"]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme }).check();
      await page.goto("/");
      await expect(rowOf(page, "Finding a home")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.getByRole("region", { name: "Trash" }).getByRole("button").click();
      await check("the outline");
      const small = await page
        .locator("main button:visible, main select:visible")
        .evaluateAll((all) =>
          all
            .filter((one) => {
              const { width, height } = one.getBoundingClientRect();
              return width < 44 || height < 44;
            })
            .map((one) => one.textContent),
        );
      expect(small).toEqual([]);
      await more(page, "Finding a home").click();
      await check("a menu");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: /^Add (something|other)/ }).click();
      await check("the other menu");
      await page.keyboard.press("Escape");
      await rowOf(page, "Finding a home")
        .getByRole("button", { name: /^Move to/ })
        .click();
      await check("the places");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Note for Finding a home" }).click();
      await check("a note");
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Add chapter" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Add chapter" }).click();
      await check("adding");
      await page.keyboard.press("Escape");
    }
  });
