import type { Page } from "@playwright/test";
import { markedBook, smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { run, sql } from "./run";

/** Making PDFs, against the real server, its database, and the process that makes them. */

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

const pdfs = (page: Page) => page.getByRole("region", { name: "Your PDFs" });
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
  const words = page.getByText(/The part of the server that makes PDFs is not running/);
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
