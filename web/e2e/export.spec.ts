import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { markedBook, smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { line, words } from "../src/writing/sampleText";
import { addPeople } from "./people";
import { run, sql } from "./run";
import { addSources } from "./sources";

/** Making PDFs, Word files, and the file of everything, against the real server, its database, and the process that makes them. */

const python = process.env.E2E_PYTHON ?? "";

/** The words and the fonts of a PDF. */
async function readPdf(path: string): Promise<{ text: string; fonts: string }> {
  const script = [
    "import json, sys",
    "from pypdf import PdfReader",
    "pages = PdfReader(sys.argv[1]).pages",
    "fonts = {str(f.get_object()['/BaseFont']) for p in pages for f in p['/Resources'].get('/Font', {}).values()}",
    "print(json.dumps({'text': ' '.join(p.extract_text() for p in pages), 'fonts': ' '.join(sorted(fonts))}))",
  ].join("\n");
  return JSON.parse(await run(python, ["-I", "-c", script, path])) as {
    text: string;
    fonts: string;
  };
}
async function download(page: Page) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("link", { name: /^Download/ })
      .first()
      .click(),
  ]);
  return { name: file.suggestedFilename(), ...(await readPdf(await file.path())) };
}

const pdfs = (page: Page) => page.getByRole("region", { name: "Your files" });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
/** Goes on until this has the focus. */
async function tabTo(page: Page, role: "button" | "link", name: string | RegExp, key = "Tab") {
  const wanted = page.getByRole(role, { name });
  for (let presses = 0; presses < 40; presses++) {
    if (await wanted.first().evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${String(name)} was not reached`);
}

test("a PDF of the whole book, with the keyboard alone", async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, markedBook);
  await page.goto("/outline");
  await tabTo(page, "link", "Export", "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(heading(page, "Export")).toBeFocused();
  await expect(page.getByText(/^\d places? to come back to and \d+ to re-edit/)).toBeVisible();
  await tabTo(page, "button", "Make PDF");
  await page.keyboard.press("Enter");
  await expect(pdfs(page).getByText("Being made")).toBeVisible();
  await expect(pdfs(page).getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
  await tabTo(page, "link", /^Download/);
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  expect(file.suggestedFilename()).toMatch(/editing draft, \d{4}-\d\d-\d\d\.pdf$/);
  const { text } = await readPdf(await file.path());
  expect(text).toContain("On a wet Sunday");
  expect(text).not.toContain("Say who doubted it"); // a private note
  await expect(heading(page, "Export")).toBeVisible();
});

test("only some, Review, and the way back", async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, markedBook);
  await page.goto("/export");
  await page.getByRole("radio", { name: "Only some chapters" }).check();
  await page.getByRole("checkbox", { name: "3. The new building" }).check();
  await expect(
    page.getByRole("paragraph").filter({ hasText: "1 place to come back to and 1 to re-edit" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Review/ }).click();
  await page.getByRole("link", { name: /To re-edit/ }).click();
  await expect(page).toHaveURL(/\/write\/6/);
  await page.goBack();
  await expect(page.getByRole("checkbox", { name: "3. The new building" })).toBeChecked();
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText("The new building", { exact: true })).toBeVisible();
  await expect(pdfs(page).getByText(/\d+ pages?, /)).toBeVisible({ timeout: 30_000 });
  const { text } = await download(page);
  expect(text).toContain("It cost more than they had");
  expect(text).not.toContain("On a wet Sunday");
  await pdfs(page)
    .getByRole("button", { name: /^Delete/ })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText(/There are none yet/)).toBeVisible();
});

/** The text of a Word file as it is stored. */
async function readWord(path: string): Promise<string> {
  const script = [
    "import sys, zipfile",
    "print(zipfile.ZipFile(sys.argv[1]).read('word/document.xml').decode())",
  ].join("\n");
  return run(python, ["-I", "-c", script, path]);
}

test("a Word file, with its note and the way to it", async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, markedBook);
  await page.goto("/export");
  await page.getByRole("radio", { name: "Word file" }).check();
  await page.getByRole("button", { name: "Make Word file" }).click();
  await expect(pdfs(page).getByText(/^Word file, /)).toBeVisible();
  await expect(pdfs(page).getByText(/^\d+ KB$/)).toBeVisible({ timeout: 30_000 });
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: /^Download/ }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/Word file, \d{4}-\d\d-\d\d\.docx$/);
  const inside = await readWord(await file.path());
  expect(inside).toContain("On a wet Sunday");
  expect(inside).not.toContain("Say who doubted it"); // a private note
});

/** The names in the zip file, and the words of its Word files and texts. */
async function readZip(path: string): Promise<Record<string, string>> {
  const script = [
    "import io, json, sys, zipfile",
    "def words(name, data):",
    "    if name.endswith('.docx'):",
    "        return zipfile.ZipFile(io.BytesIO(data)).read('word/document.xml').decode()",
    "    return data.decode() if name.endswith(('.txt', '.json')) else ''",
    "with zipfile.ZipFile(sys.argv[1]) as file:",
    "    assert file.testzip() is None",
    "    print(json.dumps({name: words(name, file.read(name)) for name in file.namelist()}))",
  ].join("\n");
  return JSON.parse(await run(python, ["-I", "-c", script, path])) as Record<string, string>;
}
const makeAll = (page: Page) => page.getByRole("button", { name: "Make one file of everything" });

test("one file of everything, and what is missing from it", async ({
  page,
  setupUrl,
  stack,
}, info) => {
  test.setTimeout(120_000);
  await setUp(page, setupUrl);
  const [sent, server, script] = [
    info.outputPath("A Hall of Our Own.docx"),
    fileURLToPath(new URL("../../server", import.meta.url)),
    fileURLToPath(new URL("word_book.py", import.meta.url)),
  ];
  await run(python, [script, sent], { env: { ...process.env, PYTHONPATH: server } });
  await page.goto("/import");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a Word file" }).click();
  await (await chooser).setFiles(sent);
  await expect(heading(page, "What was found")).toBeVisible({ timeout: 30_000 });
  await addSources(page, [{ ...book("Avery", "Rented Rooms", 1988), note: "Ask Ruth." }]);
  await writeBook(stack.database, [
    ...markedBook,
    { id: 90, kind: "page", title: "Missions", place: "loose", words: 8 },
  ]);
  const make = async () => {
    await page.goto("/export");
    const [part, row] = [
      page.getByRole("region", { name: "Download everything" }),
      pdfs(page).getByRole("listitem").first(),
    ];
    // Without words it is there for a screen reader, and takes no room.
    await expect(part.getByRole("status")).toBeAttached();
    const room = await part.evaluate((one) => {
      const button = one.querySelector("button");
      return one.getBoundingClientRect().bottom - (button?.getBoundingClientRect().bottom ?? 0);
    });
    expect(room).toBeLessThan(1);
    await makeAll(page).click();
    await expect(part.getByText(/^Your file of everything is being made/)).toBeVisible();
    await expect(part.getByText(/^Your file of everything is ready/)).toBeVisible({
      timeout: 60_000,
    });
    await expect(row.getByText("Everything", { exact: true })).toBeVisible();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      row.getByRole("link", { name: /^Download/ }).click(),
    ]);
    return { row, name: file.suggestedFilename(), inside: await readZip(await file.path()) };
  };

  const whole = await make();
  expect(whole.name).toMatch(/everything, \d{4}-\d\d-\d\d\.zip$/);
  await expect(whole.row.getByText(/missing/)).toHaveCount(0);
  const names = Object.keys(whole.inside);
  const own = names.find((name) => name.endsWith(".docx")) ?? "";
  expect(names).toEqual(
    expect.arrayContaining([
      ...["Loose and set aside.docx", "Sources for Zotero.json", "Read me.txt"],
      "Brought in/A Hall of Our Own.docx",
    ]),
  );
  expect(names.some((name) => name.startsWith("Brought in/A Hall of Our Own, pictures/01."))).toBe(
    true,
  );
  expect(whole.inside[own]).toContain("On a wet Sunday");
  expect(whole.inside[own]).not.toContain("Say who doubted it"); // a private note
  expect(whole.inside["Loose and set aside.docx"]).toContain("Missions");
  expect(whole.inside["Sources for Zotero.json"]).toContain("Ask Ruth.");

  // As if the drive had lost it.
  await sql(`USE ${stack.database}; UPDATE imports SET sha256 = REPEAT('a', 32);`);
  const less = await make();
  await expect(less.row.getByText(/^1 file is missing from it/)).toBeVisible();
  expect(Object.keys(less.inside)).not.toContain("Brought in/A Hall of Our Own.docx");
  expect(less.inside["Read me.txt"]).toContain("1 file is missing");
});

const book = (family: string, title: string, year: number, more: object = {}) => ({
  kind: "book",
  fields: {
    author: [{ given: "Thomas", family }],
    ...{ title, publisher: "Harbor Press", issued: { "date-parts": [[year]] } },
  },
  ...more,
});
/** A footnote on some pages of a source, as it is stored. */
const cited = (source_id: number, pages: string) => ({
  type: "footnote",
  attrs: {
    ...{ id: "a1b2c3d4e5f6", unsure: false },
    parts: [
      {
        ...{ type: "source", source_id, prefix: "", suffix: "" },
        locator: { type: "page", value: pages },
      },
    ],
  },
});

// The footnote goes straight into the table, so nothing here opens the chapter.
test("a cited source is in its footnote and in the bibliography, which can be made alone", async ({
  page,
  setupUrl,
  stack,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await writeBook(stack.database, [{ id: 1, kind: "chapter", title: "A rented hall", words: 8 }]);
  await page.goto("/export");
  await page.getByRole("radio", { name: "Only the bibliography" }).check();
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(page.getByRole("alert")).toContainText("There is no bibliography yet");
  await expect(page.getByText(/There are none yet/)).toBeVisible();

  const [source = 0] = await addSources(page, [
    book("Avery", "A Hall of Our Own", 1988),
    book("Lunde", "Rented Rooms", 1961, { always_listed: true }),
    book("Poe", "Never Named", 1977),
  ]);
  await sql(`USE ${stack.database}; DELETE FROM pieces;`);
  await writeBook(stack.database, [
    {
      ...{ id: 1, kind: "chapter", title: "A rented hall", words: 8 },
      text: {
        type: "doc",
        content: [
          line(words("Eleven people carried chairs into the hall."), cited(source, "45-47")),
        ],
      },
    },
  ]);
  const entry = "Avery, Thomas. A Hall of Our Own. Harbor Press, 1988.";
  const note = "Thomas Avery, A Hall of Our Own (Harbor Press, 1988), 45–47.";
  /** Without the ends of lines, which are where the page is full. */
  const read = async () => {
    const { name, text } = await download(page);
    return { name, text: text.replace(/\s+/g, " ") };
  };
  await page.reload();
  await page.getByRole("radio", { name: "The whole book" }).check();
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
  const whole = await read();
  expect(whole.text).toContain("Eleven people carried chairs");
  expect(whole.text).toContain(note);
  expect(whole.text).toContain(entry);
  expect(whole.text).toContain("Lunde, Thomas. Rented Rooms.");
  expect(whole.text).not.toContain("Never Named");

  // Out of the list, it still prints, and that is said first.
  const headers = { Origin: new URL(page.url()).origin };
  const removed = await page.request.post(`/api/sources/${source}/remove`, { headers });
  expect(removed.ok()).toBe(true);
  await page.reload();
  const review = page.getByRole("link", { name: /^Review ?1 place cites a source that was/ });
  await expect(review).toHaveAttribute("href", "/write/1");
  await page.getByRole("radio", { name: "Only the bibliography" }).check();
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText("The bibliography", { exact: true })).toBeVisible();
  await expect(pdfs(page).getByText("Being made")).toHaveCount(0, { timeout: 30_000 });
  const alone = await read();
  expect(alone.name).toMatch(/bibliography, \d{4}-\d\d-\d\d\.pdf$/);
  expect(alone.text).toContain(entry);
  expect(alone.text).toContain("Lunde, Thomas. Rented Rooms.");
  expect(alone.text).not.toContain("Eleven people");
  expect(alone.text).not.toContain(note);
});

test("a tagged chapter gives an index, which can be made alone", async ({
  page,
  setupUrl,
  stack,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  const [thomas = 0, ruth = 0] = await addPeople(page, [
    { kind: "person", name: "Avery, Thomas", others: [{ name: "Tom", points: true }] },
    { kind: "person", name: "Ellison, Ruth", note: "Ask her sister." },
  ]);
  const tagged = (text: string, id: string, subject_id: number, sub = "") => ({
    ...{ type: "text", text },
    marks: [{ type: "tag", attrs: { id: id.padEnd(12, "0"), subject_id, sub, listed: true } }],
  });
  await writeBook(stack.database, [{ id: 1, kind: "chapter", title: "A rented hall", words: 8 }]);
  const onlyIndex = page.getByRole("radio", { name: "Only the index" });
  await page.goto("/export");
  await expect(page.getByRole("radio", { name: "Only the bibliography" })).toBeVisible();
  await expect(onlyIndex).toHaveCount(0);

  await sql(`USE ${stack.database}; DELETE FROM pieces;`);
  await writeBook(stack.database, [
    {
      ...{ id: 1, kind: "chapter", title: "A rented hall", words: 8 },
      text: {
        type: "doc",
        content: [
          line(words("Eleven people carried chairs with "), tagged("Tom", "tom", thomas)),
          line(tagged("Ruth", "ruth", ruth, "her piano"), words(" played until dark.")),
        ],
      },
    },
  ]);
  const read = async () => {
    const { name, text } = await download(page);
    return { name, text: text.replace(/\s+/g, " ") };
  };
  await page.reload();
  await expect(onlyIndex).toBeVisible();
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
  const whole = await read();
  expect(whole.text).toContain("Eleven people carried chairs");
  expect(whole.text).toContain("Tom, see Avery, Thomas");
  expect(whole.text).not.toContain("Ask her sister"); // a private note
  const [entry = ""] = /Avery, Thomas,? \d+/.exec(whole.text) ?? [];
  expect(entry).not.toBe("");
  expect(whole.text).toMatch(/Ellison, Ruth her piano,? \d+/);

  // Word makes its own, from marks in the text.
  await page.getByRole("radio", { name: "Word file" }).check();
  await expect(page.getByText(/Word makes the index when you open the file\./)).toBeVisible();
  await page.getByRole("button", { name: "Make Word file" }).click();
  await expect(pdfs(page).getByText(/^Word file, /)).toBeVisible();
  await expect(pdfs(page).getByText("Being made")).toHaveCount(0, { timeout: 30_000 });
  const [word] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("link", { name: /^Download/ })
      .first()
      .click(),
  ]);
  const inWord = (await readWord(await word.path())).replace(/<[^>]+>/g, "");
  expect(inWord).toContain('XE "Avery, Thomas"');
  expect(inWord).toContain('XE "Tom" \\t "See Avery, Thomas"');
  expect(inWord).toContain('XE "Ellison, Ruth:her piano"');
  expect(inWord).toContain("INDEX");

  // Removed, it is left out, and that is said first and leads to the place.
  const headers = { Origin: new URL(page.url()).origin };
  const removed = await page.request.post(`/api/subjects/${ruth}/remove`, { headers });
  expect(removed.ok()).toBe(true);
  await page.reload();
  await onlyIndex.check();
  await expect(page.getByRole("radio", { name: "Word file" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Review ?1 place is tagged with/ })).toHaveAttribute(
    "href",
    "/write/1",
  );
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText("The index", { exact: true })).toBeVisible();
  await expect(pdfs(page).getByText("Being made")).toHaveCount(0, { timeout: 30_000 });
  const alone = await read();
  expect(alone.name).toMatch(/index, \d{4}-\d\d-\d\d\.pdf$/);
  expect(alone.text).toContain(entry); // with the page of the whole book
  expect(alone.text).not.toContain("Ellison");
  expect(alone.text).not.toContain("Eleven people");
});

test("a missing character in a source that is only listed always leads to that source", async ({
  page,
  setupUrl,
  stack,
}) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, smallBook);
  const [source = 0] = await addSources(page, [
    book("Lunde", "Rented Rooms 漢", 1961, { always_listed: true }),
  ]);
  await page.goto("/export");
  const review = page.getByRole("link", { name: /^Review ?1 character/ });
  await expect(review).toHaveAttribute("href", `/sources/${source}`);
  await page.getByRole("radio", { name: "Only the bibliography" }).check();
  await expect(review).toHaveAttribute("href", `/sources/${source}`);
  await review.click();
  await expect(heading(page, "Rented Rooms 漢")).toBeVisible();
});

test("a new look, a new page size, and the next PDF has its letters", async ({
  page,
  setupUrl,
  stack,
}) => {
  test.setTimeout(90_000);
  await setUp(page, setupUrl);
  await writeBook(stack.database, markedBook);
  await page.goto("/export");
  await page.getByRole("link", { name: "Change the look" }).click();
  const image = page.getByAltText("The first page in Old style");
  const isShown = () =>
    expect
      .poll(() => image.evaluate((one: HTMLImageElement) => one.complete && one.naturalWidth > 0), {
        timeout: 30_000,
      })
      .toBe(true);
  await isShown();
  const sizeOf = async () => {
    const box = await image.boundingBox();
    return [box?.x, box?.width, box?.height];
  };
  const before = await sizeOf();
  await page.getByRole("radio", { name: /^Old style/ }).check();
  expect(await sizeOf()).toEqual(before);
  await page.getByRole("radio", { name: "7 × 10 inches" }).check();
  await isShown();
  await page.getByLabel("Title", { exact: true }).fill("A Hall of Our Own");

  // Away, by a link and by the browser's own button, only after a question.
  const question = page.getByRole("dialog", { name: "Leave without saving?" });
  await page.getByRole("link", { name: "Settings" }).click();
  await question.getByRole("button", { name: "Stay here" }).click();
  await page.goBack();
  await question.getByRole("button", { name: "Stay here" }).click();
  await expect(page).toHaveURL(/\/export\/layout$/);
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("A Hall of Our Own");
  await page.goBack();
  await question.getByRole("button", { name: "Leave without saving" }).click();
  await expect(heading(page, "Export")).toBeVisible();
  await expect(page).toHaveURL(/\/export$/);
  await expect(page.getByText("Plain and open")).toBeVisible();

  await page.getByRole("link", { name: "Change the look" }).click();
  await page.getByRole("radio", { name: /^Old style/ }).check();
  await page.getByLabel("Title", { exact: true }).fill("A Hall of Our Own");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(heading(page, "Export")).toBeVisible();
  await expect(page.getByText("Old style")).toBeVisible();
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
  const { name, fonts } = await download(page);
  expect(name).toContain("A Hall of Our Own");
  expect(fonts).toContain("EBGaramond");
  expect(fonts).not.toContain("Literata");
});

test("without what makes them, it says so and what to do", async ({ page, setupUrl, stack }) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await writeBook(stack.database, smallBook);
  await stack.stopWorker();
  await page.goto("/export");
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText("Being made")).toBeVisible();
  const words = page.getByText(/The part of the server that makes your files is not running/);
  await expect(words).toHaveCount(0);
  await sql(`USE ${stack.database}; UPDATE jobs SET created_at = created_at - INTERVAL 2 MINUTE;`);
  await expect(words).toBeVisible();
  await expect(page.getByText("docker compose up -d")).toBeVisible();
  stack.startWorker();
  await expect(pdfs(page).getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
  await expect(words).toHaveCount(0);
});

test("words on their way are named first", async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, markedBook);
  await page.goto("/write/3");
  const text = page.getByRole("textbox", { name: /^Text of/ });
  await expect(text).toHaveAttribute("contenteditable", "true");
  await page.route("**/api/pieces/3/text", (route) => route.abort());
  await text.getByText("On a wet Sunday").click();
  await page.keyboard.type("Yes. ");
  await page.getByRole("link", { name: "Export" }).click();
  await expect(heading(page, "Export")).toBeVisible();
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(page.getByRole("dialog")).toContainText("“A rented hall”");
  await page.getByRole("button", { name: "Not yet" }).click();
  await expect(page.getByText(/There are none yet/)).toBeVisible();
  await page.unroute("**/api/pieces/3/text");
});

test("a file that is gone is said in its row", async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, smallBook);
  await page.goto("/export");
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
  // While it is there, only its first byte is asked for besides.
  const isThere = page.waitForResponse(async (answer) => {
    return (await answer.request().allHeaders()).range === "bytes=0-0";
  });
  await download(page);
  expect((await isThere).status()).toBe(206);
  await sql(`USE ${stack.database}; UPDATE exports SET sha256 = REPEAT('a', 32);`);
  await page.getByRole("link", { name: /^Download/ }).click();
  await expect(pdfs(page).getByText(/no longer on the server. Make it again/)).toBeVisible();
  await expect(heading(page, "Export")).toBeVisible();
});

test("a contributor makes PDFs and does not change the look", async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, smallBook);
  await sql(`USE ${stack.database}; UPDATE users SET role = 'contributor';`);
  await page.goto("/export");
  await expect(page.getByText("Plain and open")).toBeVisible();
  await expect(page.getByRole("link", { name: "Change the look" })).toHaveCount(0);
  await expect(makeAll(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Make PDF" }).click();
  await expect(pdfs(page).getByText("Being made")).toBeVisible();
  await page.goto("/export/layout");
  await expect(heading(page, "There is no page here")).toBeVisible();
});

for (const scheme of ["Light", "Dark", "High contrast"])
  test(`both screens fit and can be read in ${scheme}`, async ({ page, setupUrl, stack }) => {
    test.setTimeout(90_000);
    await setUp(page, setupUrl);
    await writeBook(stack.database, markedBook);
    await page.goto("/settings");
    await page.getByRole("radio", { name: scheme, exact: true }).check();
    await page.goto("/export");
    await page.getByRole("button", { name: "Make PDF" }).click();
    await expect(pdfs(page).getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
    await makeAll(page).click();
    await expect(pdfs(page).getByText(/^Zip file, /)).toBeVisible();
    await expect(pdfs(page).getByText("Being made")).toHaveCount(0, { timeout: 60_000 });
    // As if a picture was gone. What it says is longer than anything else in the list.
    await sql(
      `USE ${stack.database}; UPDATE exports SET notices = '["file_missing:1"]' WHERE layout = 'everything';`,
    );
    await page.reload();
    await expect(pdfs(page).getByText(/^1 file is missing from it/)).toBeVisible();
    await page.getByRole("radio", { name: "Only some chapters" }).check();
    await page.getByRole("checkbox", { name: "1. A rented hall" }).check();
    await page
      .getByRole("button", { name: /^Review/ })
      .first()
      .click();
    const looks = async () => {
      for (const width of [390, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await overflow(page), `at ${width}`).toBeLessThanOrEqual(0);
        expect(await axeViolations(page), `at ${width}`).toEqual([]);
        const small = await page.locator("main").evaluate((main) =>
          [...main.querySelectorAll("a, button, label:has(input)")]
            .filter((one) => one.getClientRects().length > 0)
            .filter((one) => one.getBoundingClientRect().height < 44)
            .map((one) => one.textContent),
        );
        expect(small, `at ${width}`).toEqual([]);
      }
      const said = await page.locator("main").innerText();
      expect(said).not.toMatch(/\b(jobs?|workers?|queues?|render\w*|exports)\b/i);
    };
    await looks();
    await page.goto("/export/layout");
    await expect(page.getByAltText("The first page in Old style")).toBeVisible();
    await looks();
  });
