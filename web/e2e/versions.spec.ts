import type { Page } from "@playwright/test";
import type { EditorView } from "@tiptap/pm/view";
import { block, heading, line, needed, words } from "../src/writing/sampleText";
import type { PieceText, Version } from "../src/writing/types";
import { longChapter, smallBook, writeBook, type Piece } from "./books";
import { axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import { sql } from "./run";
import {
  againToVersion,
  backFromVersion,
  deviceHere,
  isPhone,
  toChapter,
  toVersions,
  without,
  toSettings,
} from "./screen";

/** Earlier versions, against the real server and its database. */

const p = (text: string) => line(words(text));
const marked = (text: string, type: string, id: string, note: string) => ({
  ...{ type: "text", text, marks: [{ type, attrs: { id, note } }] },
});

const tuesday = block(
  "doc",
  heading(1, "The first gathering", "gathering", { note: "Ask who tuned the piano" }),
  p(
    "On a wet Sunday in October, eleven people carried folding chairs into a hall they had rented for the morning. Someone had borrowed a piano, and her brother spent the first hour tuning it.",
  ),
  p(
    "Nobody expected it to last the winter. By spring there was a list of families who wanted to come.",
  ),
  p("The piano stayed too. Its owner came to hear it one Sunday and never asked for it back."),
  p(
    "The second winter was harder. The roof let in the rain, and then the snow, and still they came.",
  ),
  heading(1, "What they carried", "carried"),
  p("Eleven chairs, a kettle, and a box of hymnals with the covers gone."),
  line(
    words("They kept "),
    marked("A Hall of Our Own", "reEdit", "aaaaaaaaaaaa", "Check the title"),
    words(" on the shelf by the door."),
  ),
  heading(1, "Finding a home", "home", { status: "drafting" }),
  p("In spring they moved. They looked at four houses before they found one with a yard."),
  p("The yard was full of brambles, and it took them until June to clear it."),
);
const now = block(
  "doc",
  heading(1, "Finding a home", "home", { status: "ready" }),
  p("In spring they moved. They looked at four houses before they found one with a yard."),
  p("The yard was full of brambles, and it took them until June to clear it."),
  heading(1, "The first gathering", "gathering", { note: "Ask who tuned the piano" }),
  p(
    "On a cold Sunday in October, eleven people carried folding chairs into a hall they had rented for the day. Someone had borrowed a piano, and her brother spent the first hour tuning it.",
  ),
  p(
    "Nobody expected it to last the winter. By spring there was a list of families who wanted to come.",
  ),
  p("The piano stayed too. Its owner came to hear it one Sunday and never asked for it back."),
  heading(1, "What they carried", "carried"),
  p("Eleven chairs, a kettle, and a box of hymnals with the covers gone."),
  line(
    words("They kept "),
    words("A Hall of Our Own", "italic"),
    words(" on the shelf by the door."),
  ),
  p("Somebody always brought tea, though nobody could say afterwards who it was."),
);

const book: Piece[] = smallBook.map((piece) =>
  piece.id === 3 ? { ...piece, text: now, words: 150, sections: [] } : piece,
);

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const quoted = (words: string) => `'${words.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;

interface Made {
  id: number;
  /** Before now. */
  minutes: number;
  reason?: string;
  name?: string;
  device?: string;
  text?: object;
  piece?: number;
}
async function writeVersions(database: string, versions: Made[]) {
  for (let from = 0; from < versions.length; from += 200) {
    const rows = versions.slice(from, from + 200).map((one) => {
      const { id, minutes, reason = "writing", name, device, piece = 3 } = one;
      const orNull = (words?: string) => (words === undefined ? "NULL" : quoted(words));
      const by = "(SELECT id FROM users LIMIT 1)";
      const at = `UTC_TIMESTAMP(6) - INTERVAL ${minutes} MINUTE`;
      const body = quoted(JSON.stringify(one.text ?? tuesday));
      return `(${[id, piece, 1, quoted("A rented hall"), body, 140, at, by, quoted(reason), orNull(name), orNull(device)].join(",")})`;
    });
    await sql(
      `USE ${database}; INSERT INTO piece_versions (id, piece_id, revision, title, text, words, created_at, created_by, reason, name, device) VALUES ${rows.join(",")};`,
    );
  }
}

const DAY = 24 * 60;
/** Six days before noon today, whatever time it is, so that an hour is not divided. */
const daysAgo = (days: number) => {
  const date = new Date();
  return days * DAY + (date.getUTCHours() - 12) * 60 + date.getUTCMinutes();
};
const some: Made[] = [
  { id: 90, minutes: 3, reason: "unsent", device: "Safari on iPad" },
  { id: 89, minutes: daysAgo(1), reason: "outline" },
  ...Array.from({ length: 9 }, (_, n) => ({ id: 80 - n, minutes: daysAgo(6) - 50 + n * 5 })),
  { id: 70, minutes: daysAgo(6) + 70, reason: "named", name: "Before the March review" },
  { id: 69, minutes: daysAgo(9), reason: "restore" },
];

test.use({ timezoneId: "UTC" });
test.beforeEach(async ({ page, setupUrl, stack, isMobile }) => {
  test.setTimeout(90_000);
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 900 });
  await setUp(page, setupUrl);
  await writeBook(stack.database, book);
  await writeVersions(stack.database, some);
});

/** Asks the real server from the page, as the app does. */
const ask = <T>(page: Page, method: string, path: string, body?: object) =>
  page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      return response.status === 204 ? null : ((await response.json()) as unknown);
    },
    [method, path, body] as const,
  ) as Promise<T>;
const stored = async (page: Page) => (await ask<PieceText>(page, "GET", "/pieces/3")).text;
const versionsOf = (page: Page) => ask<Version[]>(page, "GET", "/pieces/3/versions");

test("from the writing screen to last week's text, what changed, and back again", async ({
  page,
}) => {
  await page.goto("/write/3");
  await expect(text(page)).toContainText("On a cold Sunday");
  await toVersions(page);
  await expect(page.getByRole("heading", { level: 1, name: "Earlier versions" })).toBeVisible();
  await expect(page.getByText("Unsent words from Safari on iPad")).toBeVisible();
  await expect(page.getByRole("button", { name: "8 more between 12 PM and 1 PM" })).toBeVisible();
  await page.getByRole("link", { name: /Before the March review/ }).click();
  await expect(page.getByRole("textbox")).toContainText("On a wet Sunday");
  const address = page.url();
  await page.getByRole("link", { name: "Compare with now" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^What changed since/ })).toBeFocused();
  await expect(page.getByText("This section was moved here. It was after")).toBeVisible();
  await expect(
    page.getByText("The status was Drafting, and is Ready for review now."),
  ).toBeVisible();
  await expect(page.getByText("Now in italics: “A Hall of Our Own”.")).toBeVisible();
  await expect(page.locator(".words-removed", { hasText: "wet" })).toHaveCount(1);
  await expect(page.locator(".words-added", { hasText: "cold" })).toHaveCount(1);
  await page.goBack();
  await expect(page).toHaveURL(address);
  await expect(page.getByRole("textbox")).toContainText("On a wet Sunday");
  await page.goBack();
  await page.goBack();
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  // The address can be opened again.
  await page.goto(`${address}&with=now`);
  await expect(page.getByText("This section was moved here. It was after")).toBeVisible();
});

test("restoring: words typed a moment ago are in the version before it, which leads back", async ({
  page,
}) => {
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" One last thing.");
  await toVersions(page);
  await page.getByRole("link", { name: /Before the March review/ }).click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(
    page.getByText(/^This is the text from .* What was here before is kept/),
  ).toBeVisible();
  await expect(text(page)).toContainText("On a wet Sunday");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  expect(await stored(page)).toEqual(tuesday);
  // Writing goes on from the restored text, and nothing old comes back over it.
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" And on.");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await page.waitForTimeout(3_000);
  expect(JSON.stringify(await stored(page))).toContain("clear it. And on.");
  expect(JSON.stringify(await stored(page))).not.toContain("One last thing");
  await page.getByRole("link", { name: "See the text from before" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: /^What changed since today/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(text(page)).toContainText("One last thing.");
  expect((await versionsOf(page)).filter(({ reason }) => reason === "restore")).toHaveLength(3);
});

test("a section that was moved since is named before a restore, and Undo does not double it", async ({
  page,
}) => {
  await ask(page, "POST", "/outline/move", {
    item: { piece_id: 3, heading_id: "home".padEnd(12, "0") },
    to: { piece_id: 4 },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/write/3/versions?version=70");
  await page.getByRole("button", { name: "Restore this version" }).click();
  const dialog = page.getByRole("dialog", { name: "Restore this version?" });
  await expect(dialog.getByRole("listitem")).toHaveText([/^“Finding a home”, now in “.+”$/]);
  expect(await axeViolations(page)).toEqual([]);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await dialog.getByRole("button", { name: "Restore it" }).click();
  await expect(text(page)).toContainText("On a wet Sunday");
  expect(await stored(page)).toEqual(tuesday);
  await page.goto("/outline");
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(page.getByRole("alert")).toContainText("That cannot be undone");
  expect(await stored(page)).toEqual(tuesday);
});

test("a question before a restore goes with the version it is about, when someone goes back", async ({
  page,
  browser,
}) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/restore")) asked.push(request.url());
  });
  const back = async (name: string) => {
    await page.goto("/write/3/versions?version=69");
    // A phone has the list on a page of its own, in between.
    if (isPhone(page)) await page.getByRole("link", { name: "All earlier versions" }).click();
    await page.getByRole("link", { name: /Before the March review/ }).click();
    await expect(page).toHaveURL(/version=70$/);
    await page.getByRole("button", { name: "Restore this version" }).click();
    await expect(page.getByRole("dialog", { name })).toBeVisible();
    await page.goBack();
    if (isPhone(page)) {
      await expect(page).toHaveURL(/versions$/);
      await expect(page.getByRole("link", { name: /Before the March review/ })).toBeVisible();
    } else {
      await expect(page).toHaveURL(/version=69$/);
      await expect(page.getByRole("button", { name: "Restore this version" })).toBeVisible();
    }
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Nor is it there again on the way forward.
    await page.goForward();
    await expect(page.getByRole("button", { name: "Restore this version" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  const context = await browser.newContext({
    storageState: await page.context().storageState(),
    baseURL: new URL(page.url()).origin,
  });
  const other = await context.newPage();
  await other.goto("/write/3");
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  await back("This text is open elsewhere");
  expect(asked).toEqual([]);
  await context.close();
  await ask(page, "POST", "/outline/move", {
    item: { piece_id: 3, heading_id: "home".padEnd(12, "0") },
    to: { piece_id: 4 },
  });
  await back("Restore this version?");
  expect(asked).toEqual([]);
});

test("restoring without a connection loses nothing, and works when it is back", async ({
  page,
}) => {
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  // The page itself is loaded, and only saving fails.
  await page.route("**/api/pieces/3/text", (route) => route.abort());
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Typed on the train.");
  await toVersions(page);
  await expect(page.getByText(/have not been sent yet/)).toBeVisible();
  // What is compared with is the text of this window, and not only what the server has.
  await page.getByRole("link", { name: /Before the March review/ }).click();
  await page.getByRole("link", { name: "Compare with now" }).click();
  await expect(page.locator(".compared")).toContainText("Typed on the train.");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(page.getByRole("alert")).toContainText("nothing was restored");
  expect(await stored(page)).toEqual(now);
  await page.unroute("**/api/pieces/3/text");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(text(page)).toContainText("On a wet Sunday");
  const [before] = (await versionsOf(page)).filter(({ reason }) => reason === "restore");
  expect(JSON.stringify(await ask(page, "GET", `/versions/${before?.id}`))).toContain(
    "Typed on the train.",
  );
});

test("restoring what is open on another device asks, and its late words become a version", async ({
  page,
  browser,
}) => {
  const context = await browser.newContext({
    ...{
      storageState: await page.context().storageState(),
      viewport: { width: 1280, height: 900 },
    },
    ...{ baseURL: new URL(page.url()).origin, timezoneId: "UTC" },
  });
  const problems: string[] = [];
  watchFor(context, problems);
  const other = await context.newPage();
  await other.goto("/write/3");
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  await page.goto("/write/3/versions?version=70&with=now");
  await page.getByRole("button", { name: "Restore this version" }).click();
  const dialog = page.getByRole("dialog", { name: "This text is open elsewhere" });
  await expect(dialog).toContainText(await deviceHere(page));
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  expect(await stored(page)).toEqual(now);
  await other.route("**/api/pieces/3/text", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    await route.continue();
  });
  await text(other).focus();
  await other.keyboard.press("ControlOrMeta+End");
  await other.keyboard.type(" Late words.");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await dialog.getByRole("button", { name: "Take over and restore" }).click();
  await expect(text(page)).toContainText("On a wet Sunday");
  // The other one says so, and leads to its words.
  const link = other.getByRole("link", { name: "See them in earlier versions" });
  await expect(link).toBeVisible({ timeout: 20_000 });
  expect(await stored(page)).toEqual(tuesday);
  await link.click();
  await expect(other.locator(".compared")).toContainText("Late words.");
  await context.close();
  expect(problems).toEqual([]);
});

/** Holds the answer to a restore, or the request itself, until it is let go of. */
async function heldRestore(page: Page) {
  let letGo = () => undefined as unknown;
  let asked = false;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.route("**/api/pieces/3/restore", async (route) => {
    asked = true;
    await held;
    await route.continue();
  });
  return {
    letGo: () => letGo(),
    async start() {
      await page.getByRole("button", { name: "Restore this version" }).click();
      await expect.poll(() => asked).toBe(true);
    },
  };
}
/** Writes on in the text that was brought back, and finds it all on the server and after a reload. */
async function writesOn(page: Page) {
  await expect(text(page)).toContainText("On a wet Sunday");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Typed after it.");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await expect
    .poll(async () => JSON.stringify(await stored(page)))
    .toContain("clear it. Typed after it.");
  expect(JSON.stringify(await stored(page))).toContain("On a wet Sunday");
  await page.reload();
  await expect(text(page)).toContainText("Typed after it.");
  const unsent = (await versionsOf(page)).filter(({ reason }) => reason === "unsent");
  expect(unsent).toHaveLength(1); // the one that was there from the start
}
const ways: [string, (page: Page) => Promise<unknown>][] = [
  ["the link back", backFromVersion],
  ["the Back button", (page) => page.goBack()],
  [
    "the chapter list",
    async (page) => {
      await page.goBack();
      await page.getByRole("link", { name: "Breaking ground" }).click();
      await expect(text(page)).toHaveAttribute("contenteditable", "true");
      await toChapter(page, /A rented hall/);
    },
  ],
];
for (const [way, go] of ways)
  test(`gone back to the chapter by ${way} while it is restored: it waits for the text`, async ({
    page,
  }) => {
    await page.goto(way === "the chapter list" ? "/outline" : "/write/3");
    if (way === "the chapter list") {
      await page.getByRole("button", { name: "More for A rented hall" }).click();
      await page.getByRole("menuitem", { name: "Earlier versions" }).click();
    } else {
      await expect(text(page)).toHaveAttribute("contenteditable", "true");
      await toVersions(page);
    }
    await page.getByRole("link", { name: /Before the March review/ }).click();
    const restore = await heldRestore(page);
    await restore.start();
    // First to the list of versions, and from there to where that was opened.
    if (way !== "the link back") await page.goBack();
    await go(page);
    await expect(page).toHaveURL(/\/write\/3$/);
    await page.waitForTimeout(1_000);
    // The old text is not there to write in, as it is about to be replaced.
    await expect(page.getByRole("textbox", { name: /^Text of/ })).toHaveCount(0);
    restore.letGo();
    await expect(
      page.getByText(/has the text from .* again\. What was there before/),
    ).toBeVisible();
    await writesOn(page);
  });

for (const visits of [2, 3])
  test(`${visits} visits to the chapter while it is restored: closing at once keeps the words`, async ({
    page,
  }) => {
    await page.goto("/write/3/versions?version=70");
    const restore = await heldRestore(page);
    await restore.start();
    for (let count = 0; count < visits; count++) {
      if (count > 0) {
        await againToVersion(page);
        await expect(page.getByRole("button", { name: "Restore this version" })).toBeVisible();
      }
      await backFromVersion(page);
      await expect(
        page.getByText("An earlier version of this is being restored. It opens when that is done."),
      ).toBeVisible();
    }
    restore.letGo();
    await expect(text(page)).toHaveAttribute("contenteditable", "true");
    await expect(text(page)).toContainText("On a wet Sunday");
    await page.waitForTimeout(1_500);
    await text(page).focus();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" The last words.");
    await page.goto("about:blank");
    await page.goto("/write/3");
    await expect(text(page)).toContainText("clear it. The last words.");
    await expect
      .poll(async () => JSON.stringify(await stored(page)))
      .toContain("clear it. The last words.");
  });

test("there and back again while the chapter opens: it is not taken for another window", async ({
  page,
}) => {
  await page.goto("/write/3/versions?version=70");
  await page.route("**/api/pieces/3/editing", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  await backFromVersion(page);
  await expect(page).toHaveURL(/\/write\/3$/);
  await page.waitForTimeout(300);
  await againToVersion(page);
  await expect(page.getByRole("button", { name: "Restore this version" })).toBeVisible();
  await backFromVersion(page);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await expect(page.getByRole("button", { name: "Continue here" })).toHaveCount(0);
});

test("a second restore while one is on its way says so, and does not offer to take over", async ({
  page,
}) => {
  await page.goto("/write/3/versions?version=70");
  const restore = await heldRestore(page);
  await restore.start();
  await toSettings(page);
  await expect(page.locator("h1")).toBeFocused();
  await page.goBack();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "This version was not restored. Another one is being restored in this text just now.",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  restore.letGo();
  await expect(page.getByText(/has the text from .* again\./)).toBeVisible();
});

test("opened in a second tab while it is restored: that one reads, and then goes on", async ({
  page,
}) => {
  await page.goto("/write/3/versions?version=70");
  const restore = await heldRestore(page);
  await restore.start();
  const tab = await page.context().newPage();
  await tab.goto("/write/3");
  await expect(tab.getByRole("button", { name: "Continue here" })).toBeVisible();
  restore.letGo();
  await expect(text(page)).toContainText("On a wet Sunday");
  await tab.getByRole("button", { name: "Continue here" }).click();
  await writesOn(tab);
});

test("left while it is restored: what came of it is said on the page that is there", async ({
  page,
}) => {
  // Safari may measure the notice later than other browsers. Here that can be put off.
  await page.addInitScript(() => {
    const Real = window.ResizeObserver;
    window.ResizeObserver = class extends Real {
      constructor(told: ResizeObserverCallback) {
        super((entries, observer) => {
          const late = Number(document.documentElement.dataset.late ?? 0);
          if (late === 0) told(entries, observer);
          else setTimeout(told, late, entries, observer);
        });
      }
    };
  });
  await page.goto("/write/3/versions?version=70");
  const restore = await heldRestore(page);
  await restore.start();
  await toSettings(page);
  await expect(page.locator("h1")).toBeFocused();
  restore.letGo();
  const said = page.getByText(/has the text from .* again\. What was there before/);
  await expect(said).toBeVisible();
  await expect(page.locator("h1")).toBeFocused();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await axeViolations(page)).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    if (folder !== "")
      await page.screenshot({ path: `${folder}/versions-meanwhile-light-${width}.png` });
  }
  await page.getByRole("link", { name: "See the text from before" }).click();
  await expect(page.locator(".words-removed", { hasText: "cold" })).toHaveCount(1);
  // It stays there too, and what else stays while the page scrolls is below it.
  await expect(said).toBeVisible();
  /** How far the notice, the buttons under it, and then the change are from covering each other. */
  const gaps = () =>
    page.evaluate(() => {
      const box = (which: string) => document.querySelector(which)?.getBoundingClientRect();
      const [notice, steps, change] = [".called-off", ".change-steps", ".change-now"].map(box);
      if (notice === undefined || steps === undefined || change === undefined) return -1;
      if (notice.bottom <= 60 || change.top >= window.innerHeight) return -1;
      return Math.min(steps.top - notice.bottom + 1, change.top - steps.bottom);
    });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await page.keyboard.press("Alt+ArrowUp");
    await expect(page.locator(".change-now")).toBeFocused();
    await expect.poll(gaps).toBeGreaterThanOrEqual(0);
  }
  /** The page puts it right in the frames after it was turned, which a busy computer draws late. */
  const clear = (message: string) => expect.poll(gaps, { message }).toBeGreaterThanOrEqual(0);
  // Nor does the change go under them when a tablet or a phone is turned.
  const turn = async (order: string) => {
    for (const [wide, high] of [
      [1180, 820],
      [844, 390],
    ] as const)
      for (const key of ["Alt+ArrowUp", "Alt+ArrowDown"]) {
        await page.setViewportSize({ width: high, height: wide });
        await page.keyboard.press(key);
        await expect.poll(gaps).toBeGreaterThanOrEqual(0);
        await page.setViewportSize({ width: wide, height: high });
        await page.waitForTimeout(300);
        await clear(`${key}, turned to ${wide}, ${order}`);
      }
  };
  await turn("as it comes");
  await page.evaluate(() => {
    document.documentElement.dataset.late = "100";
  });
  await turn("the notice measured late");
  await page.evaluate(() => {
    delete document.documentElement.dataset.late;
  });
  // In Safari a scroll in the new size can come before the word that it is new.
  await page.evaluate(() => {
    window.addEventListener("resize", () => window.dispatchEvent(new Event("scroll")));
  });
  await turn("a scroll first");
  // Somebody may go on to the next change just as it is turned, before the notice has its new height.
  await page.evaluate(() => {
    const keys = ["ArrowUp", "ArrowDown"];
    window.addEventListener("resize", () => {
      const key = keys.shift();
      if (key === undefined) return;
      keys.push(key);
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true }),
      );
    });
  });
  for (const [width, height] of [
    [1180, 820],
    [390, 844],
    [844, 390],
    [390, 844],
    [820, 1180],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    await clear(`gone on while turned to ${width}`);
  }
});

for (const [width, height] of [
  [1280, 800],
  [390, 780],
] as const)
  test(`what came of a restore covers no line that is written in, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/write/3/versions?version=70");
    const restore = await heldRestore(page);
    await restore.start();
    await page.getByRole("link", { name: "Sources" }).click();
    await page.goBack();
    // The way to another chapter that is on both widths.
    await page.evaluate(() => {
      history.pushState({ idx: 9 }, "", "/write/4");
      window.dispatchEvent(new PopStateEvent("popstate", { state: { idx: 9 } }));
    });
    await expect(text(page)).toHaveAttribute("contenteditable", "true");
    await text(page).focus();
    for (let line = 0; line < 30; line++) {
      await page.keyboard.type(`Line ${line}`);
      await page.keyboard.press("Enter");
    }
    const line = text(page).getByText("Line 20");
    await line.click();
    // To the top, under the buttons, where the notice comes.
    await line.evaluate((one) => {
      window.scrollBy(0, one.getBoundingClientRect().top - (innerWidth > 768 ? 135 : 75));
    });
    restore.letGo();
    const said = page.getByText(/has the text from .* again\. What was there before/);
    await expect(said).toBeVisible();
    const gap = () =>
      page.evaluate(() => {
        const { editor } = document.querySelector(".text") as unknown as {
          editor: { view: EditorView };
        };
        const { view } = editor;
        const covers = [...document.querySelectorAll(".called-off, .tools")];
        const below = Math.max(...covers.map((one) => one.getBoundingClientRect().bottom));
        return view.coordsAtPos(view.state.selection.head).top - below;
      });
    await expect.poll(gap).toBeGreaterThan(0);
    for (let up = 0; up < 6; up++) {
      await page.keyboard.press("ArrowUp");
      expect(await gap()).toBeGreaterThan(0);
    }
    await page
      .getByRole("region", { name: "Restored meanwhile" })
      .getByRole("button", { name: "Close" })
      .click();
    await expect(said).toHaveCount(0);
    await expect(text(page)).toBeFocused();
    await page.keyboard.type("q");
    await expect(text(page)).toContainText("q");
  });

test("a name is given and taken away, and the text now is kept with one", async ({ page }) => {
  await page.goto("/write/3/versions?version=89");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Name this version" }).click();
  await page.keyboard.type("Before moving the piano");
  await page.keyboard.press("Enter");
  const named = page.getByRole("link", { name: /Before moving the piano/ });
  // On a phone the list is not beside it, but the name is stored before the dialog closes.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  if (!isPhone(page)) await expect(named).toBeVisible();
  await page.goto("/write/3/versions");
  await expect(named).toBeVisible();
  await page.getByRole("button", { name: "Name the text as it is now" }).click();
  await page.keyboard.type("Good enough");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: /Good enough/ })).toBeVisible();
  const [first] = await versionsOf(page);
  expect(first).toMatchObject({
    name: "Good enough",
    reason: "named",
    device: await deviceHere(page),
  });
});

test("the words of a version are copied with what needs a source, and its note only to here", async ({
  page,
  stack,
  context,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.clipboard);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const told = line(words("They came by the river."), needed("river", "Ask Ruth"), words(" Then"));
  await writeVersions(stack.database, [{ id: 91, minutes: 1, text: block("doc", told) }]);
  await page.goto("/write/3/versions?version=91");
  await expect(page.getByRole("textbox")).toContainText("They came by the river.");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Copy the words" }).click();
  await expect(page.getByText("Copied. You can paste them anywhere.")).toBeVisible();
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const all = (item?.types ?? []).map(async (type) => (await item?.getType(type))?.text());
    return (await Promise.all(all)).join("\n");
  });
  expect(copied).toContain("They came by the river.");
  expect(copied).not.toContain("Ruth");
  await page.goto("/write/3");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(text(page)).toContainText("They came by the river.");
  await expect(text(page).getByRole("img", { name: /Source needed/ })).toHaveCount(1);
  await expect.poll(async () => JSON.stringify(await stored(page))).toContain('"note":"Ask Ruth"');
});

test("a chapter that went into another keeps its versions, as loose pieces", async ({ page }) => {
  await ask(page, "POST", "/pieces/4/versions", { name: "The old beginning" });
  await ask(page, "POST", "/outline/reshape", {
    ...{ item: { piece_id: 4 }, combine_with_previous: true },
  });
  await page.goto("/write/3/versions");
  await page.getByRole("link", { name: /The old beginning/ }).click();
  await expect(page.getByText("Of “Breaking ground”, which is part of this now.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore this version" })).toBeHidden();
  await page.getByRole("button", { name: "Make a loose piece" }).click();
  await page.getByRole("link", { name: "Open it" }).click();
  await expect(page.getByRole("textbox", { name: "Title of the piece" })).toHaveValue(
    "Breaking ground",
  );
});

test("the outline leads to the versions of a chapter", async ({ page }) => {
  await page.goto("/outline");
  await page.getByRole("button", { name: "More for A rented hall" }).click();
  await page.getByRole("menuitem", { name: "Earlier versions" }).click();
  await expect(page).toHaveURL(/\/write\/3\/versions$/);
});

/** Another way through the same words. */
function rewritten(doc: { content: object[] }) {
  return {
    ...doc,
    content: doc.content.map((one, index) => {
      const { type } = one as { type: string };
      if (type !== "paragraph" || index % 3 !== 0) return one;
      return p(
        JSON.stringify(one)
          .match(/"text":"([^"]*)"/)?.[1]
          ?.replaceAll("carried", index % 2 === 0 ? "took" : "brought") ?? "",
      );
    }),
  };
}

test("two texts of 20,000 words are compared within a second, from the click", async ({
  page,
  stack,
  browserName,
}) => {
  test.skip(browserName === "webkit", without.speed);
  const [piece] = longChapter;
  const long = piece?.text as { content: object[] };
  const other = rewritten(long);
  await sql(`USE ${stack.database}; DELETE FROM pieces WHERE id = 1;`);
  await writeBook(stack.database, longChapter);
  await writeVersions(stack.database, [{ id: 200, minutes: 60, piece: 1, text: other }]);
  const times: number[] = [];
  for (let round = 0; round < 5; round++) {
    await page.goto("/write/1/versions?version=200");
    await expect(page.getByRole("textbox")).toBeVisible();
    await page.waitForTimeout(3_100); // or the text now would not be read anew
    times.push(
      await page.evaluate(async () => {
        const link = [...document.querySelectorAll("a")].find(
          (one) => one.textContent === "Compare with now",
        );
        const start = performance.now();
        link?.click();
        while (document.querySelector(".compared") === null)
          await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
        return performance.now() - start;
      }),
    );
  }
  console.error(`20,000 words, click to shown: ${times.map(Math.round).join(", ")} ms`);
  await expect(page.locator(".change").first()).toBeVisible();
  expect(times.sort((a, b) => a - b)[2]).toBeLessThan(1_000);
});

test("2,000 versions are listed soon, and most of them folded", async ({ page, stack }) => {
  const many = Array.from({ length: 2_000 }, (_, n) => ({ id: 1_000 + n, minutes: 10 + n * 3 }));
  await writeVersions(stack.database, many);
  const start = Date.now();
  await page.goto("/write/3/versions");
  await expect(page.getByRole("link", { name: /Before the March review/ })).toBeVisible();
  const [ms, size, rows] = [
    Date.now() - start,
    JSON.stringify(await versionsOf(page)).length,
    await page.locator(".version-row").count(),
  ];
  console.error(`2,000 versions: ${ms} ms with the page, ${size} bytes, ${rows} rows shown`);
  expect(rows).toBeLessThan(150);
  expect(ms).toBeLessThan(4_000);
});

test("of a version only the title and the text are printed, and of a comparison only the words", async ({
  page,
  stack,
}) => {
  const shorter = { ...now, content: now.content.slice(0, -1) };
  await writeVersions(stack.database, [{ id: 71, minutes: 5, text: shorter }]);
  /** What would be on paper beside the title, the text and the compared words. */
  const others = () =>
    page.evaluate(() => {
      const seen: string[] = [];
      for (const one of document.querySelectorAll<HTMLElement>("body *")) {
        const isPage = one.closest(".text, .reading-title, .compared") !== null;
        if (isPage && one.closest(".diff-note, button, .stop, .mark-labels") === null) continue;
        const own = [...one.childNodes].some((n) => n.nodeType === 3 && n.nodeValue?.trim());
        const isShown = one.checkVisibility({ visibilityProperty: true });
        if (isShown && (own || one.matches("input, textarea, button, img, svg")))
          seen.push(`${one.className}: ${one.textContent.slice(0, 60)}`);
      }
      return seen;
    });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ media: "screen" });
    await page.goto("/write/3/versions?version=70");
    await page.getByText("2 private notes").click();
    await expect(page.getByText("Check the title").first()).toBeVisible();
    await page.emulateMedia({ media: "print" });
    expect(await others(), `a version at ${width}`).toEqual([]);
    await expect(page.locator(".reading-title")).toBeVisible();
    await expect(page.locator(".text").getByText("On a wet Sunday")).toBeVisible();

    await page.emulateMedia({ media: "screen" });
    await page.goto("/write/3/versions?version=70&with=now");
    await expect(page.locator(".diff-note").first()).toBeVisible();
    await page.emulateMedia({ media: "print" });
    expect(await others(), `a comparison at ${width}`).toEqual([]);
    await expect(page.locator(".words-added", { hasText: "cold" })).toBeVisible();
    // What is folded away is not there, and that is said. What was unfolded is.
    await page.emulateMedia({ media: "screen" });
    await page.goto("/write/3/versions?version=71&with=now");
    await expect(page.locator(".diff-fold").first()).toBeVisible();
    await page.emulateMedia({ media: "print" });
    expect(await others(), `with a fold at ${width}`).toEqual([]);
    const leftOut = page.locator(".diff-left-out:visible");
    const folds = page.locator(".diff-fold");
    const count = await folds.count();
    expect(count).toBeGreaterThan(0);
    await expect(leftOut).toHaveCount(count);
    await expect(leftOut.first()).toHaveText(/^\d+ paragraphs? with no change, left out here\.$/);
    await page.emulateMedia({ media: "screen" });
    await expect(leftOut).toHaveCount(0);
    await folds.first().click();
    await page.emulateMedia({ media: "print" });
    await expect(leftOut).toHaveCount(count - 1);
  }
});

test("after midnight the days have their new names, and the focus and the place stay", async ({
  page,
  stack,
}) => {
  test.skip(isPhone(page), without.sides);
  const late = new Date();
  late.setUTCHours(23, 59, 0, 0);
  // Just after midnight, what was written three minutes ago is not of the day of this clock.
  const day = quoted(late.toISOString().slice(0, 10));
  await sql(
    `USE ${stack.database}; UPDATE piece_versions SET created_at = ${day} WHERE id = 90; UPDATE piece_versions SET created_at = ${day} - INTERVAL 12 HOUR WHERE id = 89;`,
  );
  await page.clock.install({ time: late });
  await page.goto("/write/3/versions?version=70");
  await expect(page.getByRole("region", { name: /^Yesterday/ })).toBeVisible();
  const row = page.getByRole("link", { name: /Before a restore/ });
  await row.focus();
  await page.evaluate(() => {
    window.scrollTo(0, 200);
  });
  const place = await page.evaluate(() => window.scrollY);
  const read = page.waitForResponse("**/api/pieces/3/versions");
  await page.clock.fastForward(61_000);
  await read;
  await expect(page.getByRole("region", { name: /^Yesterday/ })).toContainText(
    "Unsent words from Safari on iPad",
  );
  await expect(page.getByRole("region", { name: /^Today/ })).toHaveCount(0);
  await expect(row).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(place);
});

test("a name of 120 letters without a space does not make a phone scroll sideways", async ({
  page,
  stack,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await writeVersions(stack.database, [
    { id: 60, minutes: 5, reason: "named", name: "N".repeat(120) },
  ]);
  for (const more of ["", "?version=60", "?version=60&with=now", "?version=60&with=70"]) {
    await page.goto(`/write/3/versions${more}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await overflow(page), more).toBeLessThanOrEqual(0);
  }
});

const folder = process.env.SHOTS_DIR ?? "";
const schemes = ["light", "dark", "contrast"];
for (const [width, height] of [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const)
  test(`every page of it at ${width}: axe, no sideways scroll, in three schemes`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height });
    const look = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      for (const scheme of schemes) {
        await page.evaluate((chosen) => {
          document.documentElement.dataset.scheme = chosen;
        }, scheme);
        await page.waitForTimeout(350); // until buttons have their colors
        expect(await axeViolations(page)).toEqual([]);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        if (folder !== "")
          await page.screenshot({ path: `${folder}/versions-${name}-${scheme}-${width}.png` });
      }
    };
    await page.goto("/write/3/versions");
    await expect(page.getByRole("button", { name: /^8 more/ })).toBeVisible();
    await look("list");
    await page.getByRole("button", { name: /^8 more/ }).click();
    await page.getByRole("link", { name: /Before the March review/ }).click();
    await expect(page.getByRole("textbox")).toBeVisible();
    await look("reading");
    await page.getByRole("button", { name: "More", exact: true }).click();
    await look("more");
    await page.getByRole("menuitem", { name: "Change the name" }).click();
    await look("name");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Compare with another" }).click();
    await look("another");
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Compare with now" }).click();
    await expect(page.locator(".change").first()).toBeVisible();
    await look("changes");
    await page.getByRole("button", { name: "Next change" }).click();
    await page.getByRole("button", { name: "Next change" }).click();
    await look("changes-next");
    const small = await page.locator("button, .button").evaluateAll((all) =>
      all.flatMap((one) => {
        const { width, height } = one.getBoundingClientRect();
        return width > 0 && height < 43.5 ? [`${one.textContent} ${height}`] : [];
      }),
    );
    expect(small).toEqual([]);
    await page.getByRole("button", { name: "Restore this version" }).click();
    await expect(page.getByText(/^This is the text from/)).toBeVisible();
    await look("restored");
  });
