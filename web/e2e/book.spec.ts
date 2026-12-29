import { execFile } from "node:child_process";
import { mkdir, rename } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { PieceNotes, Source } from "../src/sources/types";
import type { OutlineData, PieceText, Version, VersionText } from "../src/writing/types";
import { addReader, saveCode, setUp, watchFor } from "./fixtures";

/**
 * The writing part as its owner meets it: on the built containers, through nginx, from an empty
 * book to one that was lost and restored. ops/test/book.sh starts the containers and then this.
 */

const { BOOK_COMPOSE = "", BOOK_LINK = "", BOOK_DB_PATH = "" } = process.env;

/** docker compose on the book, as a person types it on the server. Returns all it says. */
function compose(args: string, typed = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const running = execFile(BOOK_COMPOSE, args.split(" "), (error, said) => {
      if (error === null) resolve(said);
      else reject(new Error(`docker compose ${args}: ${said}`, { cause: error }));
    });
    // A command that ended before it read this says why by itself.
    running.stdin?.on("error", () => undefined).end(typed);
  });
}

// --- on the outline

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

async function toOutline(page: Page) {
  await page.goto("/outline");
  await expect(page.getByRole("heading", { name: "Outline", exact: true })).toBeVisible();
}
async function add(page: Page, what: "chapter" | "part" | "loose piece", title: string) {
  if (what !== "chapter") {
    await page.getByRole("button", { name: "Add something else" }).click();
    await page.getByRole("menuitem", { name: what }).click();
  } else await page.getByRole("button", { name: "Add chapter" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill(title);
  await page.keyboard.press("Enter");
  await expect(rowOf(page, title)).toBeVisible();
}
async function moveTo(page: Page, title: string, place: string) {
  await rowOf(page, title)
    .getByRole("button", { name: /^Move to/ })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: place, exact: true }).check();
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.locator("[aria-live=polite]")).toHaveText(new RegExp(`^Moved ${title}`));
}
/** The titles from top to bottom, each as far in as it stands. */
const order = (page: Page) =>
  page.locator("[data-key]").evaluateAll((all) =>
    all.map((row) => {
      const depth = Number(/depth-(\d)/.exec(row.getAttribute("class") ?? "")?.[1]);
      return "  ".repeat(depth) + (row.querySelector(".row-title")?.textContent ?? "");
    }),
  );

// --- on the writing page

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const alert = (page: Page) => page.getByRole("alert");
const details = (page: Page) => page.getByRole("region", { name: "Details" });
const chapters = (page: Page) => page.getByRole("navigation", { name: "Chapters" });
const saved = (page: Page) =>
  expect(page.getByText("All changes saved", { exact: true })).toBeVisible({ timeout: 60_000 });

/** Every sentence that anyone typed, to be found at the end. */
const typed: string[] = [];
async function write(page: Page, sentence: string) {
  typed.push(sentence);
  await page.keyboard.type(`${sentence} `);
}
async function open(page: Page, title: string) {
  await toOutline(page);
  await titleOf(page, title).click();
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
}
async function atEnd(page: Page) {
  await text(page).locator("p").last().click();
  await page.keyboard.press("ControlOrMeta+End");
}
async function section(page: Page, title: string) {
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+Alt+1");
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
}
/** A place that needs a source, put where the cursor is as a paste from another chapter does it. */
async function needSource(page: Page, note: string) {
  await text(page).evaluate((dom) => {
    const clipboardData = new DataTransfer();
    const mark = '<p data-pm-slice="1 1 []"><span data-source-needed></span></p>';
    clipboardData.setData("text/html", mark);
    dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  });
  await details(page).getByLabel("What you suspect, and where to look").fill(note);
}
async function signInAgain(page: Page) {
  await page.goto("/outline");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Outline", exact: true })).toBeVisible();
}

// --- everything that the server has

interface Everything {
  outline: OutlineData;
  /** Of each piece, also of those in the trash that can be read. */
  texts: { title: string; text: object }[];
  versions: VersionText[];
  sources: Source[];
  /** What the server reads out of the texts: who is cited where, and what needs a source. */
  notes: PieceNotes[];
}

async function get<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api${path}`);
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}
async function everything(page: Page): Promise<Everything> {
  // A restore gives every text a new number, so that no page from before can pass for a newer one.
  const without = <T>(found: T): T =>
    JSON.parse(
      JSON.stringify(found, (name, value: unknown) => (name === "revision" ? undefined : value)),
    ) as T;
  const outline = without(await get<OutlineData>(page, "/outline"));
  const { front, body, back, loose, aside, trash } = outline;
  const inBody = body.flatMap((entry) => (entry.kind === "part" ? entry.chapters : [entry]));
  const { sources } = without(await get<{ sources: Source[] }>(page, "/sources"));
  const { pieces: notes } = without(await get<{ pieces: PieceNotes[] }>(page, "/notes"));
  const all: Everything = { outline, texts: [], versions: [], sources, notes };
  for (const { id } of [front, inBody, back, loose, aside, trash].flat()) {
    const { title, text } = await get<PieceText>(page, `/pieces/${id}`);
    all.texts.push({ title, text });
    for (const version of await get<Version[]>(page, `/pieces/${id}/versions`))
      all.versions.push(await get<VersionText>(page, `/versions/${version.id}`));
  }
  return all;
}

/** The words of a text and of its private notes, with nothing between those of one paragraph. */
function wordsOf(node: unknown): string {
  const { text, content, marks, attrs } = node as {
    text?: string;
    content?: unknown[];
    marks?: unknown[];
    attrs?: { note?: string };
  };
  const words = (text ?? "") + (content ?? []).map(wordsOf).join("");
  const notes = [attrs?.note ?? "", ...(marks ?? []).map(wordsOf)].filter((note) => note !== "");
  // Notes stand apart, so that a sentence with a mark in the middle of it stays in one piece.
  return notes.length === 0
    ? words
    : `${words}${notes.map((note) => `\u0000${note}\u0001`).join("")}`;
}
const read = (text: object) => {
  const all = wordsOf(text);
  const note = /\u0000([^\u0001]*)\u0001/g;
  return [all.replace(note, ""), ...[...all.matchAll(note)].map(([, words]) => words)].join("\n");
};

/** The sentences that are in no text and in no version. */
function lost(sentences: string[], { texts, versions }: Everything): string[] {
  const all = [...texts, ...versions].map(({ text }) => read(text));
  return sentences.filter((sentence) => !all.some((words) => words.includes(sentence)));
}

/** How many texts wait in this browser to be sent. */
const waiting = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const asked = indexedDB.open("clc-book");
        asked.onerror = () => {
          reject(new Error("not opened"));
        };
        asked.onsuccess = () => {
          const all = asked.result.transaction("drafts").objectStore("drafts").count();
          all.onsuccess = () => {
            asked.result.close();
            resolve(all.result);
          };
        };
      }),
  );

test("a book is written, lost, and restored, and every word is there", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(8 * 60_000);
  const problems: string[] = [];
  /** A device of its own: with its own cookies, storage, and passkeys. */
  const device = async (more: object = {}): Promise<Page> => {
    const context = await browser.newContext({
      ...{ baseURL: baseURL ?? "", viewport: { width: 1280, height: 900 } },
      ...more,
    });
    context.setDefaultTimeout(30_000);
    watchFor(context, problems);
    const page = await context.newPage();
    await addReader(await context.newCDPSession(page));
    return page;
  };
  const laptop = await device();
  const tablet = await device({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  });

  await test.step("sign in: the setup link, and then the passkey", async () => {
    const code = await setUp(laptop, BOOK_LINK);
    await laptop.getByRole("button", { name: "Sign out" }).click();
    await expect(laptop.getByRole("button", { name: "Sign in" })).toBeVisible();
    await signInAgain(laptop);

    await test.step("the second browser comes in with the recovery code, and gets a passkey", async () => {
      await tablet.goto("/");
      await tablet.getByRole("link", { name: "Use my recovery code" }).click();
      await tablet.getByLabel("Recovery code").fill(code);
      await tablet.getByRole("button", { name: "Sign in" }).click();
      await saveCode(tablet);
      await tablet.goto("/settings/passkeys");
      await tablet.getByLabel("Name for the new passkey").fill("Tablet");
      await tablet.getByRole("button", { name: "Add a passkey" }).click();
      await expect(tablet.getByText("Tablet was added.")).toBeVisible();
    });
    // The code signs every other browser out.
    await signInAgain(laptop);
  });

  await test.step("two parts, three chapters, and a loose piece", async () => {
    await add(laptop, "part", "Low water");
    await add(laptop, "chapter", "The harbor light");
    await add(laptop, "chapter", "The long pier");
    await add(laptop, "part", "High water");
    await add(laptop, "chapter", "Lanterns at noon");
    await add(laptop, "loose piece", "The heron");
  });

  await test.step("write in each of them", async () => {
    await open(laptop, "The harbor light");
    await write(laptop, "A marmalade cat kept the lamp for eleven winters.");
    await section(laptop, "The oil barrels");
    await write(laptop, "Forty barrels of oil rolled down to the slipway.");
    await section(laptop, "The spiral stair");
    await write(laptop, "Every ninth step of the stair sang in the wind.");
    await saved(laptop);
    await open(laptop, "The long pier");
    await write(laptop, "The pier was longer than anybody had paid for.");
    await laptop.keyboard.press("Enter");
    await write(laptop, "On its last plank stood “façade”, Ἐν ἀρχῇ, שָׁלוֹם, and 🐟.");
    await saved(laptop);
    await open(laptop, "Lanterns at noon");
    await write(laptop, "Nobody lights a lantern at noon without a reason.");
    await saved(laptop);
    await open(laptop, "The heron");
    await write(laptop, "The heron owed money to three fishmongers.");
    await saved(laptop);
  });

  await test.step("move a section to another chapter, and give the loose piece a place", async () => {
    await toOutline(laptop);
    await moveTo(laptop, "The oil barrels", "In 2. The long pier");
    await moveTo(laptop, "The heron", "In 3. Lanterns at noon");
    const expected = [
      ...["Low water", "  The harbor light", "    The spiral stair"],
      ...["  The long pier", "    The oil barrels"],
      ...["High water", "  Lanterns at noon", "    The heron"],
    ];
    await expect.poll(() => order(laptop)).toEqual(expected);
    await toOutline(laptop);
    await expect.poll(() => order(laptop)).toEqual(expected);
    await open(laptop, "The long pier");
    await expect(text(laptop)).toContainText("Forty barrels of oil");
  });

  await test.step("mark a paragraph, stop here, and find both from the list", async () => {
    await open(laptop, "The harbor light");
    await laptop.getByRole("button", { name: "Editing", exact: true }).click();
    await text(laptop).getByText("marmalade cat").click();
    await laptop.keyboard.press("Control+Alt+4");
    typed.push("Was it a tabby?");
    await details(laptop).getByLabel("Note to yourself").fill("Was it a tabby?");
    await laptop.getByRole("button", { name: "Writing", exact: true }).click();
    await atEnd(laptop);
    await write(laptop, "Here the keeper put down the pen.");
    await laptop.getByRole("button", { name: "Stop here" }).click();
    typed.push("Tell who found the pen.");
    await laptop.keyboard.type("Tell who found the pen.");
    await saved(laptop);

    await laptop.getByRole("button", { name: "Editing", exact: true }).click();
    await chapters(laptop).getByRole("link", { name: "3. Lanterns at noon" }).click();
    await expect(text(laptop)).toContainText("The heron owed money");
    const list = chapters(laptop).getByRole("region", { name: "Your marks" });
    await list.getByRole("button", { name: /^Re-edit/ }).click();
    await list.getByRole("link", { name: /Was it a tabby/ }).click();
    await expect(details(laptop).getByRole("heading", { name: "Re-edit" })).toBeVisible();
    await expect(text(laptop)).toContainText("marmalade cat");
    await chapters(laptop).getByRole("link", { name: "3. Lanterns at noon" }).click();
    await expect(text(laptop)).toContainText("The heron owed money");
    await list.getByRole("button", { name: /^Come back to/ }).click();
    await list.getByRole("link", { name: /Tell who found the pen/ }).click();
    await expect(details(laptop).getByRole("heading", { name: "Come back here" })).toBeVisible();
    await expect(text(laptop).locator(".stop-box")).toBeInViewport();
  });

  const claim = "The heron was seen as far away as Dover.";
  const suspected = "The harbor master kept a diary.";
  const printed = "Ann Doe, A Short History of Lamp Oil (Example Press, 1987), 12.";
  await test.step("add a source, cite it in a footnote, and hold the place of another", async () => {
    await laptop.getByRole("link", { name: "Sources", exact: true }).click();
    await laptop.getByRole("link", { name: "Add a source" }).click();
    await laptop.getByLabel("First name").fill("Ann");
    await laptop.getByLabel("Last name").fill("Doe");
    await laptop.getByLabel("Title of the book").fill("A Short History of Lamp Oil");
    await laptop.getByLabel("Publisher").fill("Example Press");
    await laptop.getByLabel("Year").fill("1987");
    await laptop.getByRole("button", { name: "Save", exact: true }).click();
    await saved(laptop);

    await open(laptop, "Lanterns at noon");
    await atEnd(laptop);
    await write(laptop, "Lamp oil was dearer than bread that year.");
    await needSource(laptop, "Ask at the library.");
    await details(laptop).getByRole("button", { name: "Choose source" }).click();
    const dialog = laptop.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "Find a source" }).fill("lamp oil");
    await dialog.getByRole("option", { name: /A Short History of Lamp Oil/ }).click();
    await dialog.getByRole("textbox", { name: "Page" }).fill("12");
    await laptop.keyboard.press("Enter");
    const notes = laptop.getByRole("region", { name: "Footnotes" });
    await expect(notes.getByRole("listitem")).toHaveText(`1. ${printed}`);
    await atEnd(laptop);
    await laptop.keyboard.type(" ");
    await write(laptop, claim);
    await needSource(laptop, suspected);
    typed.push(suspected);
    await saved(laptop);
    // Back to where the next steps go on.
    await open(laptop, "The harbor light");
  });

  await test.step("the second browser takes over, and the first says so and goes on", async () => {
    await tablet.goto("/");
    await titleOf(tablet, "The harbor light").click();
    await expect(tablet.getByText("This is open on Chrome on Linux.")).toBeVisible();
    await tablet.getByRole("button", { name: "Continue here" }).click();
    await expect(text(tablet)).toHaveAttribute("contenteditable", "true");
    await atEnd(tablet);
    await write(tablet, "The tablet went on where the laptop had stopped.");
    await saved(tablet);

    await atEnd(laptop);
    await write(laptop, "The laptop had not heard of that yet.");
    await expect(alert(laptop)).toContainText("You went on writing on Chrome on Windows.");
    await expect(alert(laptop)).toContainText("kept with the earlier versions");
    await laptop.getByRole("button", { name: "Continue here" }).click();
    await expect(text(laptop)).toHaveAttribute("contenteditable", "true");
    await expect(text(laptop)).toContainText("The tablet went on");
    await tablet.goto("/settings");
  });

  await test.step("the network goes, and comes back", async () => {
    await laptop.context().setOffline(true);
    await atEnd(laptop);
    await write(laptop, "Fog took the telegraph wire on a Thursday.");
    await expect(laptop.getByText("Not saved yet: no connection")).toBeVisible();
    await expect(
      laptop.getByText("Your words are kept on this device", { exact: true }),
    ).toBeVisible();
    await write(laptop, "By Friday the gulls carried the news.");
    await laptop.context().setOffline(false);
    await saved(laptop);
  });

  await test.step("the api and the database are started again in the middle of a paragraph", async () => {
    await write(laptop, "The bell rang once for the tide.");
    await compose("stop api db");
    await write(laptop, "It rang twice for the soup.");
    await expect(laptop.getByText("Not saved yet: the server is not ready")).toBeVisible();
    await compose("start db api");
    await write(laptop, "Nobody could say what three meant.");
    await saved(laptop);
    expect(lost(typed, await everything(laptop))).toEqual([]);
  });

  await test.step("rewrite a paragraph, compare it with before, and restore that", async () => {
    await open(laptop, "The long pier");
    await laptop.getByRole("link", { name: "Earlier versions" }).click();
    await laptop.getByRole("button", { name: "Name the text as it is now" }).click();
    await laptop.getByRole("dialog").getByRole("textbox").fill("Before the storm");
    await laptop.keyboard.press("Enter");
    const named = laptop.getByRole("link", { name: /Before the storm/ });
    await expect(named).toBeVisible();
    await laptop.goBack();
    await expect(text(laptop)).toHaveAttribute("contenteditable", "true");
    await text(laptop).getByText("longer than anybody").click({ clickCount: 3 });
    await write(laptop, "The pier was shorter after the storm.");
    await expect(text(laptop)).not.toContainText("longer than anybody");
    await saved(laptop);

    await laptop.getByRole("link", { name: "Earlier versions" }).click();
    await named.click();
    await laptop.getByRole("link", { name: "Compare with now" }).click();
    await expect(laptop.getByText("7 words added, 9 removed, in 1 place.")).toBeVisible();
    await expect(laptop.locator(".compared")).toContainText("longer than anybody had paid for");
    await expect(laptop.locator(".compared")).toContainText("shorter after the storm");
    await laptop.getByRole("button", { name: "Restore this version" }).click();
    await expect(laptop.getByText(/^This is the text from/)).toBeVisible();
    await expect(text(laptop)).toContainText("longer than anybody had paid for");
    await expect(text(laptop)).toHaveAttribute("contenteditable", "true");
    await atEnd(laptop);
    await write(laptop, "So they painted it green again.");
    await saved(laptop);
  });

  const atBackup = await test.step("make a backup", async () => {
    expect(await compose("run --rm -T backup backup-now")).toContain("The backup is complete.");
    const all = await everything(tablet);
    expect(lost(typed, all)).toEqual([]);
    return all;
  });

  const later = "This was saved after the backup was made.";
  const unsent = "This was typed when the book was already closed.";
  await test.step("the chapter stays open on the laptop while the book is closed", async () => {
    await write(laptop, later);
    await saved(laptop);
    await compose("stop api");
    await write(laptop, unsent);
    await expect(laptop.getByText("Not saved yet: the server is not ready")).toBeVisible();
  });

  await test.step("restore it into a new database, as docs/restore.md says", async () => {
    await compose("down");
    await rename(BOOK_DB_PATH, `${BOOK_DB_PATH}-damaged`);
    await mkdir(BOOK_DB_PATH);
    const [name = "none"] = /db-\S+\.sql\.gz/.exec(await compose("run --rm -T restore")) ?? [];
    const said = await compose(`run --rm -T restore ${name}`, "restore\n");
    expect(said).toContain("nothing to save first");
    expect(said).toContain("The backup is restored.");
    expect(said).toContain("ONE STEP IS LEFT.");
    await compose("up -d --wait");
  });

  await test.step("the book is exactly as it was when the backup was made", async () => {
    // Everyone was signed out. The second passkey is there as well.
    await signInAgain(tablet);
    expect(await everything(tablet)).toEqual(atBackup);
  });

  const first = "The tablet was quicker this time.";
  await test.step("the tablet goes on in the chapter that is still open on the laptop", async () => {
    await open(tablet, "The long pier");
    await atEnd(tablet);
    await write(tablet, first);
    await saved(tablet);
    // Then it lets go, so that for the server nobody has the chapter open.
    const id = /\/write\/(\d+)/.exec(tablet.url())?.[1] ?? "";
    await tablet.goto("/settings");
    await expect
      .poll(async () => (await get<PieceText>(tablet, `/pieces/${id}`)).editing)
      .toBeNull();
  });

  await test.step("the laptop signs in over its page, and its newer words are kept", async () => {
    const dialog = laptop.getByRole("dialog", { name: "Sign in to go on" });
    await expect(dialog).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole("button", { name: "Sign in" }).click();
    await expect(alert(laptop)).toContainText("It is kept with the earlier versions.");
    await expect(text(laptop)).toHaveAttribute("contenteditable", "true");
    await expect(text(laptop)).not.toContainText(later);
    await expect(text(laptop)).toContainText(first);
    await atEnd(laptop);
    await write(laptop, "And the lamp was lit once more.");
    await saved(laptop);
  });

  await test.step("the source, its footnote, and the claim are found from Sources", async () => {
    await tablet.getByRole("link", { name: "Sources", exact: true }).click();
    const claims = tablet.getByRole("region", { name: "Claims that need a source" });
    await expect(claims.getByRole("link")).toHaveCount(1);
    await expect(claims.getByRole("link")).toContainText(claim);
    await expect(claims.getByRole("link")).toContainText(suspected);
    await expect(claims.getByRole("link")).toContainText("3. Lanterns at noon");
    await claims.getByRole("link").click();
    await expect(details(tablet).getByRole("heading", { name: claim })).toBeVisible();
    await expect(
      tablet.getByRole("region", { name: "Footnotes" }).getByRole("listitem"),
    ).toHaveText(`1. ${printed}`);
    await tablet.getByRole("link", { name: "Sources", exact: true }).click();
    await tablet.getByRole("link", { name: "A Short History of Lamp Oil" }).click();
    const cited = tablet.getByRole("region", { name: "Cited in" });
    await expect(cited.getByRole("link", { name: "3. Lanterns at noon" })).toBeVisible();
    await expect(cited).toContainText("1 footnote");
  });

  await test.step("find every word", async () => {
    const all = await everything(tablet);
    expect(typed).toHaveLength(new Set(typed).size);
    expect(typed).toEqual(expect.arrayContaining([later, unsent, first]));
    expect(lost(typed, all)).toEqual([]);
    // The search itself can fail.
    expect(lost(["Nobody ever typed this."], all)).toHaveLength(1);
    // So nothing is left that only a browser has.
    for (const page of [laptop, tablet]) expect(await waiting(page)).toBe(0);
  });

  for (const page of [laptop, tablet]) await page.context().close();
  expect(problems).toEqual([]);
});
