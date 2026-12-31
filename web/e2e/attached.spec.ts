import type { Page } from "@playwright/test";
import { block, line, words } from "../src/writing/sampleText";
import type { Editor } from "@tiptap/core";
import { pdfWith, tone, transcript } from "./attached";
import { smallBook, writeBook } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addSources, mixedSources } from "./sources";

/** Pictures to look at: SHOTS_DIR=somewhere npx playwright test attached */
const folder = process.env.SHOTS_DIR ?? "";
const shot = async (page: Page, name: string) => {
  const { width = 0 } = page.viewportSize() ?? {};
  if (folder !== "") await page.screenshot({ path: `${folder}/${name}-${width}.png` });
};

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
let ids: number[] = [];

const isFine = async (page: Page) => {
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
  for (const scheme of ["light", "dark", "contrast", chosen]) {
    await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
    expect(await axeViolations(page), scheme).toEqual([]);
  }
};
/**
 * The player stands still there, as a slow press would otherwise mean a later second. WebKit for
 * Linux now and then forgets where it was sent while it was stopping, so it is sent again.
 */
async function standAt(page: Page, second: number) {
  const player = page.locator("audio");
  await player.evaluate((audio: HTMLAudioElement) => {
    audio.pause();
  });
  await expect(async () => {
    await player.evaluate((audio: HTMLAudioElement, to) => {
      audio.currentTime = to;
    }, second);
    await page.waitForTimeout(200);
    const { at, isMoving } = await player.evaluate((audio: HTMLAudioElement) => ({
      ...{ at: audio.currentTime, isMoving: audio.seeking },
    }));
    expect(isMoving).toBe(false);
    expect(at).toBeCloseTo(second, 1);
  }).toPass({ timeout: 10_000 });
}
async function add(page: Page, what: string, name: string, buffer: Buffer) {
  const choosing = page.waitForEvent("filechooser");
  await button(page, what).click();
  await (await choosing).setFiles({ name, mimeType: "", buffer });
}
/** With the cursor after the first word. */
async function toChapter(page: Page) {
  await page.getByRole("link", { name: "Go to your chapter" }).first().click();
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await page.waitForTimeout(300);
  await text(page).evaluate((dom) => {
    const { editor } = dom as HTMLElement & { editor: Editor };
    editor.view.focus();
    editor.commands.setTextSelection(4);
  });
}
/** Opens the details of the footnote. */
async function openNote(page: Page) {
  await text(page).getByRole("img", { name: "Footnote 1", exact: true }).click();
  // A narrow window has them in a sheet over the text.
  return page.getByRole("dialog").or(page.getByRole("region", { name: "Details" }));
}

test.beforeEach(async ({ page, setupUrl, stack }) => {
  await setUp(page, setupUrl);
  ids = await addSources(page, mixedSources);
  const doc = block("doc", line(words("They met in a hall.")));
  await writeBook(
    stack.database,
    smallBook.map((piece) =>
      piece.id === 3 ? { ...piece, text: doc, words: 5, sections: [] } : piece,
    ),
  );
});

for (const width of [390, 820, 1280])
  test(`a page is found, corrected, cited, and opened from its footnote, at ${width}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/sources/${ids[0]}`);
    await add(
      page,
      "Add a text",
      "A hall of our own.pdf",
      pdfWith("Half title", "They rented the old\nhall on Maple Strcct.", "The lease ran out."),
    );
    await expect(page.getByText("Text, 3 pages", { exact: false })).toBeVisible({
      timeout: 30_000,
    });
    await isFine(page);
    await shot(page, "source");

    await page.getByRole("link", { name: "A hall of our own.pdf" }).click();
    await button(page, "Next page").click();
    await expect(page.getByRole("img", { name: "Page 2, as it was sent" })).toBeVisible();
    await expect
      .poll(() =>
        page
          .getByRole("img", { name: "Page 2, as it was sent" })
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(1200);
    await expect(page.getByText("They rented the old", { exact: false })).toBeVisible();
    await button(page, "Set the page numbers").click();
    await page.getByLabel("Number printed on this page").fill("45");
    await button(page, "Save").click();
    await expect(page.getByRole("textbox", { name: "Page", exact: true })).toHaveValue("45");
    await button(page, "Correct the words").click();
    await isFine(page);
    await page
      .getByRole("textbox", { name: "Words of Page 45" })
      .fill("They rented the old\nhall on Maple Street.");
    await button(page, "Save").click();
    await expect(page.getByText("Maple Street.", { exact: false })).toBeVisible();
    await isFine(page);

    await page.goto("/sources");
    await page.getByRole("link", { name: "Find in the texts and recordings" }).click();
    const field = page.getByRole("searchbox", { name: "Words to find" });
    await expect(field).toBeFocused();
    await field.fill("hall on maple street");
    await expect(page.locator(".find-count")).toHaveText("1 place in 1 file");
    await isFine(page);
    await shot(page, "find");
    await page.getByRole("link", { name: /hall on Maple Street/ }).click();
    await expect(page.locator(".attached-words mark")).toHaveText("hall on Maple Street");
    const picture = page.getByRole("img", { name: "Page 45, as it was sent" });
    await expect
      .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(500);
    await shot(page, "reader");
    await page.goBack();
    await expect(field).toHaveValue("hall on maple street");
    await button(page, "Cite page 45").click();
    await expect(page.getByText(/^Ready to cite: page 45/)).toBeVisible();

    await toChapter(page);
    await button(page, "Cite").click();
    await isFine(page);
    await page.getByRole("menuitem", { name: /^Cite page 45/ }).click();
    const details = await openNote(page);
    await expect(details.getByRole("textbox", { name: "Page", exact: true })).toHaveValue("45");
    await expect(details.getByText(/A Hall of Our Own \(Harbor Press, 1988\), 45\./)).toBeVisible();
    // It is used, so it is not offered again.
    await details.getByRole("button", { name: "Find the page by its words" }).click();
    await details.getByRole("searchbox").fill("lease ran");
    await details.getByRole("button", { name: /The lease ran out/ }).click();
    await expect(details.getByRole("textbox", { name: "Page", exact: true })).toHaveValue("46");
    await isFine(page);
    await shot(page, "footnote");
    await details.getByRole("link", { name: "Read page 46" }).click();
    await expect(page.getByText("The lease ran out.", { exact: false })).toBeVisible();
  });

for (const width of [390, 1280])
  test(`a recording is heard by its lines, cited, and heard from its footnote, at ${width}`, async ({
    page,
    browserName,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/sources/${ids[6]}`);
    const said = Array.from({ length: 40 }, (_, n) => `This is line ${n + 1} of what was said.`);
    said[30] = "We carried the piano up the stairs.";
    await add(page, "Add a recording", "Talk.wav", tone(170));
    await page.getByRole("link", { name: "Talk.wav" }).click();
    await add(page, "Add a transcript", "Talk.srt", transcript(...said));
    await expect(page.getByText("This is line 1 of what was said.")).toBeVisible();
    const heard = () =>
      page.evaluate(() => {
        const player = document.querySelector("audio");
        return player === null || player.paused ? null : player.currentTime;
      });
    await page.getByText("This is line 5 of what was said.").click();
    await expect.poll(heard).toBeGreaterThan(16);
    expect(await heard()).toBeLessThan(19);
    await expect(page.locator(".attached-lines [aria-current]")).toContainText("line 5 of");
    // The page goes along to the next line.
    // WebKit for Linux now and then says that it plays, and stands still. So it is moved there.
    if (browserName === "webkit")
      await page.locator("audio").evaluate((player: HTMLAudioElement) => {
        player.currentTime = 20.5;
      });
    await expect(page.locator(".attached-lines [aria-current]")).toContainText("line 6 of");
    await isFine(page);
    await shot(page, "recording");
    await page.locator("audio").evaluate((player: HTMLAudioElement) => {
      player.pause();
    });

    await page.getByRole("searchbox", { name: "Find in this transcript" }).fill("the piano");
    await page.getByRole("button", { name: /We carried the piano/ }).click();
    const found = page.locator("[data-line='30']");
    await expect(found).toBeInViewport();
    await expect(found.locator("mark")).toHaveText("the piano");
    // Words that are selected are cited, and not heard.
    await page.locator("[data-line='29'] .attached-line").dblclick();
    await expect(button(page, "Cite 1:56–2:00")).toBeVisible();
    await button(page, "Cite 1:56–2:00").click();
    await expect(page.getByText(/^Ready to cite: 1:56–2:00/)).toBeVisible();
    // What is said there is kept, with notes about it.
    const notes = page.getByRole("textbox", { name: "Your notes" });
    await notes.fill("Ask who carried it.");
    await button(page, "Save the notes").click();
    await expect(button(page, "Save the notes")).toBeHidden();
    await isFine(page);
    await shot(page, "passage");
    // Another is marked.
    await standAt(page, 40.6);
    await button(page, "Start here").click();
    await standAt(page, 47.2);
    await button(page, "End here").click();
    await expect(button(page, "Cite 0:40–0:48")).toBeVisible();
    await isFine(page);
    await page.evaluate(() => {
      scrollTo(0, 0);
    });
    await shot(page, "marked");
    await button(page, "Save the passage").click();
    await expect(page.getByText("2 passages with your notes")).toBeVisible();

    await button(page, "Correct the words").click();
    await found.getByRole("button", { name: /We carried/ }).click();
    await page.getByRole("textbox", { name: "Words at 2:00" }).fill("We carried the organ up.");
    await page.keyboard.press("Enter");
    await expect(found).toContainText("We carried the organ up.");
    await isFine(page);

    await toChapter(page);
    await button(page, "Cite").click();
    await page.getByRole("menuitem", { name: /^Cite 1:56–2:00/ }).click();
    const details = await openNote(page);
    await expect(details.getByRole("textbox", { name: "Time" })).toHaveValue("1:56–2:00");
    // It comes last and lifts the sheet. A press in the middle of that is lost.
    await expect(details.getByText("How it will print")).toBeVisible();
    await expect(details.getByText("This is line 30 of what was said.")).toBeVisible();
    await expect(details.getByRole("textbox", { name: "Your notes" })).toHaveValue(
      "Ask who carried it.",
    );
    await details.getByRole("button", { name: "Play 1:56–2:00" }).click();
    await expect(details.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect.poll(heard).toBeGreaterThan(113);
    expect(await heard()).toBeLessThan(118);
    await isFine(page);
    await shot(page, "play");
    await details.getByRole("button", { name: "Stop" }).click();
    expect(await heard()).toBeNull();
  });
