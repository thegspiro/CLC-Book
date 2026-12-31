import { block, footnote, line, said, words } from "../src/writing/sampleText";
import { smallBook, writeBook } from "./books";
import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { run } from "./run";

/** Written with a real name, and printed with another: from the record to the finished file. */

const python = process.env.E2E_PYTHON ?? "";
const folder = process.env.SHOTS_DIR ?? "";

/** The words of each page of the PDF that is the newest in the list. */
async function newest(page: Page): Promise<{ name: string; pages: string[] }> {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("link", { name: /^Download/ })
      .first()
      .click(),
  ]);
  const script = [
    "import json, sys",
    "from pypdf import PdfReader",
    "print(json.dumps([page.extract_text() for page in PdfReader(sys.argv[1]).pages]))",
  ].join("\n");
  const printed = await run(python, ["-I", "-c", script, await file.path()]);
  return { name: file.suggestedFilename(), pages: JSON.parse(printed) as string[] };
}

const tagged = (text: string, id: string, subject_id: number) => ({
  ...{ type: "text", text },
  marks: [{ type: "tag", attrs: { id: id.padEnd(12, "0"), subject_id, sub: "", listed: true } }],
});

for (const [width, height] of [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const)
  test(`a real name is written and another one printed, at ${width}`, async ({
    page,
    setupUrl,
    stack,
  }) => {
    test.setTimeout(120_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    let number = 0;
    const isFine = async (name: string) => {
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      number += 1;
      const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
      for (const scheme of ["dark", "contrast", chosen]) {
        await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
        expect(await axeViolations(page), `${name}, ${scheme}`).toEqual([]);
        if (folder !== "")
          await page.screenshot({
            path: `${folder}/names-${number}-${name}-${scheme}-${width}.png`,
            fullPage: true,
          });
      }
    };
    const [thomas = 0] = await addPeople(page, [
      { kind: "person", name: "Avery, Thomas", others: [{ name: "Tom", points: true }] },
    ]);
    const chapter = block(
      "doc",
      line(
        tagged("Tom", "one", thomas),
        words(" brought the piano."),
        footnote("fn", said(words("So says "), tagged("Thomas Avery", "two", thomas))),
      ),
      line(words("Nobody asked Thomas Avery who had paid for it.")),
    );
    await writeBook(
      stack.database,
      smallBook.map((piece) =>
        piece.id === 3 ? { ...piece, text: chapter, words: 40, sections: [] } : piece,
      ),
    );

    // Before anybody has a published name, there is nothing to choose.
    await page.goto("/export");
    const checks = page.getByRole("region", { name: "Before you print" });
    await expect(checks.getByRole("listitem").first()).toBeVisible();
    await expect(page.getByRole("group", { name: "Names in this file" })).toHaveCount(0);

    await page.goto(`/people/${thomas}`);
    await page.getByLabel("Published name").fill("Bertram Hale");
    await page.getByRole("button", { name: "Write it as “Hale, Bertram”" }).click();
    await expect(page.getByLabel("Published name")).toBeFocused();
    await page.getByLabel("Stand-in").fill("Bert");
    await isFine("record");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("All changes saved")).toBeVisible();

    await page.goto("/export");
    await expect(page.getByRole("radio", { name: "Published names" })).toBeChecked();
    const left = checks.getByRole("link", { name: /^Review ?1 real name has no tag/ });
    await expect(left).toBeVisible();
    await isFine("export");
    await left.click();
    await expect(page).toHaveURL(new RegExp(`/people/mentions\\?of=${thomas}$`));
    await page.getByRole("button", { name: /^Yes/ }).first().click();
    await expect(page.getByText(/Nobody asked/)).toHaveCount(0);

    await page.goto("/export");
    await expect(page.getByRole("radio", { name: "Published names" })).toBeChecked();
    await expect(checks.getByText(/real name/)).toHaveCount(0);
    const files = page.getByRole("region", { name: "Your files" });
    await page.getByRole("button", { name: "Make PDF" }).click();
    await expect(files.getByText(/\d+ pages, /)).toHaveCount(1, { timeout: 30_000 });
    await expect(files.getByText(/^Editing draft \(PDF\) with published names, /)).toBeVisible();
    const published = await newest(page);
    const text = published.pages.join(" ").replace(/\s+/g, " ");
    expect(text).toContain("Bert brought the piano.");
    expect(text).toContain("So says Bertram Hale");
    expect(text).toContain("Nobody asked Bertram Hale who had paid for it.");
    expect(text).not.toMatch(/Avery|Thomas|\bTom\b/);
    expect(published.pages[1]).toContain("Some names in this book have been changed.");

    await page.getByRole("radio", { name: "Real names" }).check();
    await page.getByRole("button", { name: "Make PDF" }).click();
    await expect(files.getByText(/\d+ pages, /)).toHaveCount(2, { timeout: 30_000 });
    await isFine("files");
    const real = await newest(page);
    expect(real.name).toMatch(/, real names, \d{4}-\d\d-\d\d\.pdf$/);
    expect(real.pages.join(" ")).toMatch(/Tom brought/);
    expect(real.pages.join(" ")).not.toMatch(/Hale|have been changed/);

    // The note can be another one, or none.
    await page.goto("/export/layout");
    await expect(page.getByLabel("Note about changed names")).toHaveValue(
      "Some names in this book have been changed.",
    );
    await isFine("note");
    await page.getByLabel("Note about changed names").fill("");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/The look is saved/)).toBeVisible();
    await page.goto("/export/layout");
    await expect(page.getByLabel("Note about changed names")).toHaveValue("");

    // The text itself is as it was written.
    await page.goto("/write/3");
    const written = page.getByRole("textbox", { name: /^Text of/ });
    await expect(written).toContainText("Tom brought the piano.");
  });
