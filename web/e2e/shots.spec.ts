import { longBook, longChapter, markedBook, smallBook, writeBook, writtenBook } from "./books";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { sql } from "./run";
import { addPassword, HALL, HOME, publish, send, writeNames } from "./sharing";
import { addSources } from "./sources";
import { pressSignOut } from "./screen";

/** Pictures of every screen, to look at: SHOTS_DIR=somewhere npx playwright test shots */
const folder = process.env.SHOTS_DIR ?? "";
test.skip(folder === "", "only when SHOTS_DIR is set");

const sizes = [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const;

for (const scheme of ["light", "dark", "contrast"])
  for (const [width, height] of sizes)
    test(`${scheme} at ${width}`, async ({ page, setupUrl, stack, newDevice }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height });
      await page.addInitScript((chosen) => {
        if (location.protocol === "about:") return;
        const viewing = JSON.stringify({ scheme: chosen, followDevice: false });
        if (localStorage.getItem("clc.viewing.last") === null)
          localStorage.setItem("clc.viewing.last", viewing);
      }, scheme);
      let number = 0;
      const shot = async (name: string) => {
        await page.evaluate(() => document.fonts.ready);
        const path = `${folder}/${String(++number).padStart(2, "0")}-${name}-${scheme}-${width}.png`;
        await page.screenshot({ path, fullPage: true });
      };
      const heading = (name: string) =>
        expect(page.getByRole("heading", { name, exact: true })).toBeVisible();

      // On the way in
      await page.goto(setupUrl);
      await heading("Welcome, Test Admin");
      await shot("setup");
      await page.getByLabel("Name for this passkey").fill("");
      await page.getByRole("button", { name: "Create passkey" }).click();
      await shot("setup-error");
      await page.goto("/setup");
      await heading("Open your setup link again");
      await shot("setup-no-token");
      await page.goto("about:blank");
      await page.goto(`${stack.origin}/setup#not-a-token`);
      await heading("This setup link no longer works");
      await shot("setup-used");
      await page.goto("about:blank");
      await page.goto(setupUrl);
      await page.evaluate(() => {
        const real = navigator.credentials.create.bind(navigator.credentials);
        navigator.credentials.create = () => {
          navigator.credentials.create = real;
          return Promise.reject(new DOMException("exists", "InvalidStateError"));
        };
      });
      await page.getByRole("button", { name: "Create passkey" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("setup-passkey-exists");
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/api/recovery-code", async (route) => {
        await held;
        await route.continue();
      });
      await page.getByRole("button", { name: "Create passkey" }).click();
      await expect(page.getByText("Making your code")).toBeVisible();
      await page.evaluate((chosen) => {
        document.documentElement.dataset.scheme = chosen;
      }, scheme);
      await page.waitForTimeout(400); // until the buttons look unavailable
      const sheetHeight = () => page.evaluate(() => document.querySelector(".sheet")?.clientHeight);
      const before = await sheetHeight();
      await shot("recovery-code-making");
      release();
      await expect(page.locator(".code")).toBeVisible();
      expect(await sheetHeight()).toBe(before);
      await page.unroute("**/api/recovery-code");
      // The person is new here, so this browser starts them off in light.
      await page.evaluate((chosen) => {
        document.documentElement.dataset.scheme = chosen;
        const person = Object.keys(localStorage);
        for (const key of person)
          localStorage.setItem(key, JSON.stringify({ scheme: chosen, followDevice: false }));
      }, scheme);
      await shot("recovery-code");
      await page.getByRole("button", { name: "Sign out" }).click();
      await heading("Sign out now?");
      expect(await axeViolations(page)).toEqual([]);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await shot("sign-out-question");
      await page.getByRole("button", { name: "Stay" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await shot("recovery-code-error");
      await page.route("**/api/recovery-code/confirm", (route) =>
        route.fulfill({ status: 400, json: { error: "bad_recovery_code" } }),
      );
      await page.getByLabel("I have saved or printed this code").check();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Make a new code" }).waitFor();
      await shot("recovery-code-replaced");
      await page.unroute("**/api/recovery-code/confirm");
      await page.getByRole("button", { name: "Make a new code" }).click();
      await expect(page.locator(".code")).toBeVisible();
      const code = (await page.locator(".code").textContent()) ?? "";
      await page.emulateMedia({ media: "print" });
      await shot("print");
      await page.emulateMedia({ media: "screen" });
      await page.getByLabel("I have saved or printed this code").check();
      await page.getByRole("button", { name: "Continue" }).click();
      await heading("Outline");

      // Signed in, each person's scheme being their own
      await page.goto("/settings");
      const names = { light: "Light", dark: "Dark", contrast: "High contrast" };
      await page
        .getByRole("radio", { name: names[scheme as keyof typeof names], exact: true })
        .check();
      await shot("settings-viewing");
      await page.goto("/outline");
      await heading("Outline");
      await shot("outline-one-passkey");
      await page.goto("/settings/passkeys");
      await expect(page.getByText("only passkey")).toBeVisible();
      await shot("settings-passkeys-one");
      await page.getByRole("button", { name: "Add a passkey" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("settings-passkeys-error");
      await newDevice();
      await page.getByLabel("Name for the new passkey").fill("Kitchen tablet");
      await page.getByRole("button", { name: "Add a passkey" }).click();
      await expect(page.getByText("was added")).toBeVisible();
      await shot("settings-passkeys-two");
      await page.getByRole("button", { name: "Remove Kitchen tablet" }).click();
      await shot("settings-passkeys-remove");
      await page.getByRole("button", { name: "Keep it" }).click();
      await page.goto("/settings/recovery-code");
      await heading("Recovery code");
      await shot("settings-recovery-code");
      await page.goto("/outline");
      await heading("Outline");
      await shot("outline-empty");
      // How the backups are. The real server has none yet, which is calm on the first day.
      const good = "2026-12-28T09:00:09Z";
      const states: [string, string, object | null][] = [
        ["backups-never", "No backup has been made yet.", null],
        ["backups-ok", "Your backups are working.", { state: "ok", needs_attention: false }],
        [
          "backups-failed",
          "The last backup failed.",
          {
            state: "failed",
            message:
              "There is no room left on the drive that holds /mnt/user/backups/clc-book. Make room on it.",
          },
        ],
        ["backups-late", "The last backup is more than a day old.", { state: "late" }],
        [
          "backups-never-late",
          "No backup has been made yet.",
          { state: "never", last_success: null },
        ],
      ];
      for (const [name, title, answer] of states) {
        if (answer !== null)
          await page.route("**/api/backups/status", (route) =>
            route.fulfill({
              json: { last_success: good, message: null, needs_attention: true, ...answer },
            }),
          );
        await page.goto("/settings/backups");
        await heading("Backups");
        await heading(title);
        expect(await axeViolations(page)).toEqual([]);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await shot(name);
      }
      await page.goto("/outline");
      await expect(page.getByRole("region", { name: "Backups need attention" })).toBeVisible();
      await shot("outline-backups-warning");
      await page.unroute("**/api/backups/status");
      await page.goto("/outline");
      await heading("Outline");
      await page.route("**/api/auth/sign-out", (route) => route.abort());
      await pressSignOut(page);
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("sign-out-failed");
      await page.unroute("**/api/auth/sign-out");
      await page.goto("/nowhere");
      await heading("There is no page here");
      await shot("not-found");

      // Signed out
      await pressSignOut(page);
      await heading("Sign in");
      await shot("sign-in");
      await page.route("**/api/auth/verify", (route) =>
        route.fulfill({ status: 400, json: { error: "unknown_passkey" } }),
      );
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("sign-in-error");
      await page.getByRole("link", { name: "Use my recovery code" }).click();
      await heading("Use your recovery code");
      await shot("sign-in-with-code");
      await page.getByLabel("Recovery code").fill(code);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByLabel("I have saved or printed this code").check();
      await page.getByRole("button", { name: "Continue" }).click();
      await heading("Outline");
      await shot("outline-after-recovery");
      await page.route("**/api/me", (route) =>
        route.fulfill({ status: 503, json: { error: "unavailable" } }),
      );
      await page.goto("/outline");
      await heading("The book cannot be reached");
      await shot("problem");
      await page.route("**/api/site", (route) =>
        route.fulfill({ json: { public_origin: "https://book.example.org" } }),
      );
      await page.goto("/outline");
      await heading("This is not the book’s address");
      await shot("wrong-address");
    });

test("signed out in another window, and the wait", async ({ page, setupUrl }) => {
  await setUp(page, setupUrl);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Viewing" })).toBeVisible();
  await page.emulateMedia({ forcedColors: "active" });
  await page.keyboard.press("Tab"); // from the heading to the first choice
  await page.screenshot({ path: `${folder}/89-own-colors-390.png` });
  await page.emulateMedia({ forcedColors: "none" });
  await page.context().clearCookies();
  await page.getByRole("link", { name: "Passkeys" }).click();
  await expect(page.getByText("You were signed out")).toBeVisible();
  await page.screenshot({ path: `${folder}/90-signed-out-light-390.png` });
  await page.route("**/api/me", () => undefined);
  await page.goto("/outline");
  await expect(page.getByText("Opening the book")).toBeVisible();
  await page.screenshot({ path: `${folder}/91-waiting-light-390.png` });
});

for (const scheme of ["light", "dark", "contrast"])
  for (const [width, height] of sizes)
    test(`the outline in ${scheme} at ${width}`, async ({ page, setupUrl, stack }) => {
      test.setTimeout(90_000);
      await setUp(page, setupUrl);
      await page.setViewportSize({ width, height });
      await page.goto("/settings");
      const names = { light: "Light", dark: "Dark", contrast: "High contrast" };
      await page
        .getByRole("radio", { name: names[scheme as keyof typeof names], exact: true })
        .check();
      const shot = async (name: string, fullPage = true) => {
        await page.evaluate(() => document.fonts.ready);
        const path = `${folder}/outline-${name}-${scheme}-${width}.png`;
        await page.screenshot({ path, fullPage });
      };
      const more = (title: string) => page.getByRole("button", { name: `More for ${title}` });
      await page.goto("/outline");
      await expect(page.getByText(/Your book begins here/)).toBeVisible();
      await shot("empty");
      await page.getByRole("button", { name: "Add chapter" }).click();
      await shot("add", false);

      await writeBook(stack.database, smallBook);
      await page.goto("/outline");
      await more("Preface").waitFor();
      await more("The roof").click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await page.getByRole("button", { name: /^Trash/ }).click();
      await more("The first winter").click();
      await page.getByRole("menuitem", { name: "Move up" }).click();
      await expect(page.getByRole("button", { name: "Undo move" })).toBeVisible();
      await page.waitForTimeout(400);
      await shot("small");
      await more("Finding a home").click();
      await shot("menu", false);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Move to another place: Missions" }).click();
      await shot("move", false);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Note for Finding a home" }).click();
      await page.route("**/api/outline/move", (route) => route.abort());
      await more("Finding a home").click();
      await page.getByRole("menuitem", { name: "Move up" }).click();
      await page.getByRole("alert").waitFor();
      await shot("note-and-problem", false);
      await page.route(/\/api\/outline$/, (route) => route.abort());
      await more("Finding a home").click();
      await page.getByRole("menuitem", { name: "Move up" }).click();
      await page.getByRole("button", { name: "Look again" }).waitFor();
      await shot("not-certain", false);
      await page.unroute(/\/api\/outline$/);
      await page.unroute("**/api/outline/move");
      await page.getByRole("button", { name: "Look again" }).click();
      await expect(page.getByRole("alert")).toContainText("was not moved");
      const late = /\/api\/outline\/./;
      await page.route(late, async (route) => {
        await page.waitForTimeout(1500);
        await route.continue();
      });
      await more("Finding a home").click();
      await page.getByRole("menuitem", { name: "Make it a chapter" }).click();
      await page.getByText("Changing…", { exact: true }).waitFor();
      await shot("waiting", false);
      await expect(page.getByText("Changing…", { exact: true })).toHaveCount(0);
      await page.unroute(late);
      if (width === 1280) {
        await page.reload();
        await more("Preface").waitFor();
        await page.setViewportSize({ width, height: 1300 });
        const [handle, onto] = [
          await page.locator('[data-key="7"] .handle').boundingBox(),
          await page.locator('[data-key="4"]').boundingBox(),
        ];
        if (handle === null || onto === null) throw new Error("not to be seen");
        await page.mouse.move(handle.x + 8, handle.y + 20);
        await page.mouse.down();
        await page.mouse.move(handle.x + 30, handle.y, { steps: 4 });
        await page.mouse.move(400, 300, { steps: 4 });
        await page.waitForTimeout(100);
        const target = await page.locator('[data-key="3"]').boundingBox();
        if (target !== null) await page.mouse.move(400, target.y + 38, { steps: 4 });
        await page.waitForTimeout(100);
        await shot("drag", false);
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await page.setViewportSize({ width, height });
      }

      await sql(`USE ${stack.database}; DELETE FROM outline_steps; DELETE FROM pieces;`);
      await writeBook(stack.database, longBook);
      await page.goto("/outline");
      await more("Story 25").waitFor();
      await shot("long");
      await more("Story 14").focus();
      await shot("long-in-the-middle", false);
      await page.getByRole("button", { name: "Move to another place: Story 14" }).click();
      await shot("long-move", false);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Fold all" }).click();
      await shot("long-folded");

      // Finding words, and other words in their place
      await page.goto("/find");
      await expect(page.getByRole("heading", { name: "Find in the book" })).toBeVisible();
      await shot("find");
      await page.getByRole("searchbox").fill("story 1");
      await expect(page.locator(".find-count")).toContainText("place");
      await shot("find-places");
      await page.getByRole("button", { name: "Replace these words" }).click();
      await page.getByLabel("Replace with").fill("Tale 1");
      await expect(page.locator("ins").first()).toBeVisible();
      await page.getByRole("checkbox", { name: "Replace here" }).nth(1).uncheck();
      await shot("find-replace");
      await page.getByRole("button", { name: /^Replace \d/ }).click();
      await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
      await shot("find-replaced", false);
    });

for (const scheme of ["Light", "Dark", "High contrast"])
  for (const [width, height] of sizes)
    test(`the page in ${scheme} at ${width}`, async ({ page, setupUrl, stack }) => {
      test.setTimeout(90_000);
      await setUp(page, setupUrl);
      await page.setViewportSize({ width, height });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme, exact: true }).check();
      await writeBook(stack.database, writtenBook);
      const look = scheme.toLowerCase().replace(" ", "-");
      const shot = async (name: string, fullPage = false) => {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${folder}/write-${name}-${look}-${width}.png`, fullPage });
      };
      const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
      const text = page.getByRole("textbox", { name: /^Text of/ });
      await page.goto("/write/3");
      await expect(text).toHaveAttribute("contenteditable", "true");
      await shot("top");
      await shot("whole", true);
      await text.getByText("What they carried").click();
      await page.keyboard.type("x");
      await shot("typing");
      if (width === 1280) {
        await press("Hide chapters");
        await press("Hide details");
        await shot("hidden");
      } else {
        await press(width < 768 ? "Details" : "Show details");
        await shot("details");
        await page.keyboard.press("Escape");
      }
      if (width < 768) {
        await press("Chapters");
        await shot("chapters");
        await page.keyboard.press("Escape");
      }
      await page.route("**/api/pieces/3/text", (route) =>
        route.fulfill({ status: 409, json: { error: "moved_elsewhere" } }),
      );
      await text.getByText("Nobody expected").click();
      await page.keyboard.type("y");
      await page.getByRole("alert").waitFor();
      await shot("trouble");
    });

for (const scheme of ["Light", "Dark", "High contrast"])
  for (const [width, height] of sizes)
    test(`the views in ${scheme} at ${width}`, async ({ page, setupUrl, stack }) => {
      test.setTimeout(90_000);
      await setUp(page, setupUrl);
      await page.setViewportSize({ width, height });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme, exact: true }).check();
      await writeBook(stack.database, markedBook);
      const look = scheme.toLowerCase().replace(" ", "-");
      const shot = async (name: string) => {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${folder}/marks-${name}-${look}-${width}.png` });
      };
      const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
      const text = page.getByRole("textbox", { name: /^Text of/ });
      await page.goto("/write/3#stop10000000");
      await expect(text).toHaveAttribute("contenteditable", "true");
      await shot("writing");
      await page.getByRole("button", { name: /^Style/ }).click();
      await shot("style");
      await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
      await shot("keys");
      await page.keyboard.press("Escape");
      if (width < 768) {
        await press("Chapters");
        await page.getByRole("region", { name: "Come back to" }).scrollIntoViewIfNeeded();
        await shot("list");
        await page.keyboard.press("Escape");
      }
      await press("Editing");
      await text.getByText("Nobody expected").click();
      await shot("editing");
      if (width < 1088) {
        await text.locator(".mark-label-reEdit").first().click();
        await shot("note");
        await page.keyboard.press("Escape");
        await press(width < 768 ? "Details" : "Show details");
        await shot("editing-details");
        await page.keyboard.press("Escape");
      }
      await text.getByText("never asked", { exact: true }).click();
      await shot("editing-two");
      await text.getByText("Finding a home").click();
      await shot("editing-section");
      await press("Focus");
      await shot("focus");
      await text.getByText("On a wet Sunday").click();
      await press("Stop here");
      await page.keyboard.type("Begin with the rain");
      await shot("focus-stop");
      await page.keyboard.press("Escape");
      await press("Leave focus");
      await press("Writing");
      await shot("back");
    });

for (const scheme of ["Light", "Dark", "High contrast"])
  for (const [width, height] of sizes)
    test(`the sources in ${scheme} at ${width}`, async ({ page, setupUrl }) => {
      test.setTimeout(90_000);
      await setUp(page, setupUrl);
      await page.setViewportSize({ width, height });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme, exact: true }).check();
      const look = scheme.toLowerCase().replace(" ", "-");
      const shot = async (name: string, fullPage = true) => {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(350);
        await page.screenshot({ path: `${folder}/sources-${name}-${look}-${width}.png`, fullPage });
      };
      const button = (name: string | RegExp) => page.getByRole("button", { name });
      const heading = page.getByRole("heading", { level: 1 });
      await page.goto("/sources");
      await expect(page.getByText(/This is the list of the books/)).toBeVisible();
      await shot("empty");
      await page.getByRole("link", { name: "Add a source" }).click();
      await expect(heading).toHaveText("Add a source");
      await shot("new");
      await button("Save").click();
      await page.getByLabel("Publisher").fill("Example Press");
      await button("Save").click();
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("new-refused", false);
      const ids = await addSources(page);
      await page.goto("/sources");
      await page.getByRole("link", { name: "The Lantern" }).waitFor();
      await shot("list");
      await page.getByRole("link", { name: "The Lantern" }).focus();
      await page.keyboard.press("Shift+Tab");
      await shot("list-focus", false);
      await page.getByRole("searchbox").fill("cafe");
      await shot("found", false);
      await page.getByRole("searchbox").fill("nothing");
      await shot("not-found", false);
      const open = async (index: number) => {
        await page.goto(`/sources/${ids[index]}`);
        await expect(page.locator(".source-printed")).toBeVisible();
      };
      await open(1);
      await shot("book");
      await shot("book-top", false);
      await button("More").click();
      await page.getByLabel("Edition").fill("2nd");
      await page.getByLabel("Year").fill("around 1999");
      await page.getByLabel("Kind of source").selectOption("journal");
      await shot("changed");
      await page.getByLabel("Web address").fill("ask Ann");
      await button("Save").click();
      await shot("wrong", false);
      await page.getByLabel("Web address").fill("");
      await page.getByLabel("Kind of source").selectOption("book");
      await button("Save").click();
      await expect(page.getByText("All changes saved")).toBeVisible();
      await button("Earlier versions").click();
      await button(/^Put back/).waitFor();
      await shot("versions");
      await open(4);
      await shot("letter");
      await open(6);
      await shot("interview");
      await page.route("**/api/sources/*", (route) =>
        route.request().method() === "PUT" ? route.abort() : route.continue(),
      );
      await page.getByLabel("Date of the interview").fill("6/7/2020");
      await button("Save").click();
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("save-failed", false);
      await pressSignOut(page);
      await shot("sign-out", false);
      await button("Stay here").click();
      await page.unroute("**/api/sources/*");
      const other = await page.request.put(`/api/sources/${ids[6]}`, {
        data: {
          ...{ revision: 1, kind: "interview", note: "", always_listed: true },
          fields: { author: [{ given: "Ruth", family: "Ellison" }], title: "The rented hall" },
        },
        headers: { Origin: new URL(page.url()).origin },
      });
      expect(other.ok()).toBe(true);
      await button("Save").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot("two-places", false);
      await page.keyboard.press("Escape");
      await button("Remove").first().click();
      await expect(button("Undo")).toBeVisible();
      await button("Removed").click();
      await shot("removed");
      await page.getByRole("link", { name: "The rented hall" }).click();
      await expect(page.getByText("This source was removed")).toBeVisible();
      await shot("removed-source");
      await page.route("**/api/me", async (route) => {
        const answer = await route.fetch();
        const me = (await answer.json()) as object;
        await route.fulfill({ json: { ...me, role: "reviewer" } });
      });
      await open(1);
      await shot("reviewer");
      await page.route("**/assets/chicago*", (route) => route.abort());
      await page.goto(`/sources/${ids[2]}`);
      await expect(page.getByText("The preview could not be loaded")).toBeVisible();
      await shot("no-preview", false);
    });

for (const scheme of ["Light", "Dark", "High contrast"])
  for (const [width, height] of sizes)
    test(`Export in ${scheme} at ${width}`, async ({ page, setupUrl, stack }) => {
      test.setTimeout(120_000);
      await setUp(page, setupUrl);
      await page.setViewportSize({ width, height });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme, exact: true }).check();
      const look = scheme.toLowerCase().replace(" ", "-");
      const shot = async (name: string, fullPage = true) => {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${folder}/export-${name}-${look}-${width}.png`, fullPage });
      };
      const list = page.getByRole("region", { name: "Your files" });
      const review = page.getByRole("button", { name: /^Review/ }).first();
      await page.goto("/export");
      await expect(page.getByRole("link", { name: /^Review The book has no title/ })).toBeVisible();
      await shot("empty");
      await writeBook(stack.database, markedBook);
      await page.goto("/export");
      await review.waitFor();
      await page.getByRole("button", { name: "Make PDF" }).click();
      await expect(list.getByText("Being made")).toBeVisible();
      await shot("making");
      await expect(list.getByText(/\d+ pages, /)).toBeVisible({ timeout: 30_000 });
      await page.getByRole("radio", { name: "Only some chapters" }).check();
      await page.getByRole("checkbox", { name: "1. A rented hall" }).check();
      await page.waitForTimeout(600);
      await review.click();
      await shot("some");

      // What the server says only now and then.
      const places = [
        {
          piece_id: null,
          heading_id: null,
          source_id: null,
          subject_id: null,
          title: "",
          excerpt: "漢 字 א",
        },
      ];
      const one = {
        ...{ piece_id: 6, heading_id: null, source_id: null, subject_id: null },
        ...{ title: "The new building", excerpt: "" },
      };
      await page.route("**/api/exports/checks", (route) =>
        route.fulfill({
          json: {
            has_index: false,
            has_photos: false,
            checks: [
              { code: "source_needed", count: 1, places: [one] },
              { code: "missing_characters", count: 1, places },
            ],
          },
        }),
      );
      const pdf = {
        ...{ layout: "draft", created_at: "2026-12-29T10:00:00Z", by: "Another Person" },
        ...{
          title: "",
          pieces: null,
          only: null,
          pages: null,
          bytes: null,
          notices: [],
          may_delete: true,
        },
      };
      await page.route(/\/api\/exports$/, (route) =>
        route.fulfill({
          json: {
            stalled: true,
            exports: [
              { ...pdf, id: 3, state: "waiting", error: null },
              { ...pdf, id: 2, state: "failed", error: "gave_up" },
              { ...pdf, id: 1, state: "done", error: null, pages: 212, bytes: 1_200_000 },
            ].map((each) => (each.id === 1 ? { ...each, notices: ["check_pages"] } : each)),
          },
        }),
      );
      await page.route("**/api/exports/everything", (route) =>
        route.fulfill({
          json: { bytes: 20.4e9, photos: 2000, photo_bytes: 20e9, room: 6e9 },
        }),
      );
      await page.goto("/export");
      await expect(page.getByText("docker compose up -d")).toBeVisible();
      await expect(page.getByText(/^It will have about 20.4 GB/)).toBeVisible();
      await shot("trouble");
      await list
        .getByRole("button", { name: /^Delete/ })
        .last()
        .click();
      await shot("delete", false);
      await page.getByRole("button", { name: "Keep it" }).click();

      const beside = {
        piece_id: 3,
        heading_id: null,
        source_id: 7,
        subject_id: null,
        title: "A rented hall",
      };
      await page.route("**/api/exports/checks", (route) =>
        route.fulfill({
          json: {
            has_index: false,
            has_photos: false,
            checks: [
              {
                ...{ code: "source_removed", count: 2 },
                places: [
                  { ...beside, excerpt: "A Hall of Our Own" },
                  { ...one, source_id: 7, excerpt: "A Hall of Our Own" },
                ],
              },
              { code: "source_missing", count: 1, places: [one] },
              {
                ...{ code: "missing_characters", count: 1 },
                places: places.map((place) => ({ ...place, source_id: 8, title: "Rented Rooms" })),
              },
            ],
          },
        }),
      );
      await page.route(/\/api\/exports$/, (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 409, json: { error: "no_bibliography" } })
          : route.fulfill({
              json: {
                stalled: false,
                exports: [
                  { ...pdf, id: 3, state: "failed", error: "citations_failed" },
                  { ...pdf, id: 2, state: "failed", error: "took_too_long", only: "bibliography" },
                  { ...pdf, id: 1, state: "done", error: null, pages: 9, bytes: 84_000 },
                ].map((each) => (each.id === 1 ? { ...each, only: "bibliography" } : each)),
              },
            }),
      );
      await page.goto("/export");
      await page.getByRole("radio", { name: "Only the bibliography" }).check();
      await page.waitForTimeout(600);
      await review.click();
      await page.getByRole("button", { name: "Make PDF" }).click();
      await expect(page.getByText(/There is no bibliography yet/)).toBeVisible();
      await shot("bibliography");
      await page.unroute(/\/api\/exports$/);
      await page.unroute("**/api/exports/checks");

      /** They come one after another. */
      const areThere = (pages: number) =>
        expect
          .poll(
            () =>
              page
                .locator(".look-page img")
                .evaluateAll(
                  (all) =>
                    all.filter((one) => one instanceof HTMLImageElement && one.naturalWidth > 0)
                      .length,
                ),
            { timeout: 60_000 },
          )
          .toBe(pages);
      await sql(`USE ${stack.database}; DELETE FROM pieces;`);
      await writeBook(stack.database, longChapter);
      await page.goto("/export/layout");
      await page.getByAltText("The first page in Old style").waitFor();
      await areThere(6);
      await shot("look");
      await sql(`USE ${stack.database}; DELETE FROM pieces;`);
      await writeBook(stack.database, markedBook); // its first chapter fits on one page
      await page.reload();
      await page.getByAltText("The first page in Old style").waitFor();
      await page.route("**/api/exports/pages/modern/**", (route) =>
        route.fulfill({ status: 503, json: { error: "busy" } }),
      );
      await page.getByLabel("Title", { exact: true }).fill("A Hall of Our Own");
      await page.getByRole("radio", { name: "5.5 × 8.5 inches" }).check();
      await expect(page.getByRole("button", { name: /^Try again/ })).toHaveCount(2, {
        timeout: 60_000,
      });
      await areThere(2); // the first of the other two looks
      await shot("look-problem");
      await page.getByRole("link", { name: "Sources" }).click();
      await shot("look-leave", false);
    });

for (const scheme of ["Light", "Dark", "High contrast"])
  for (const [width, height] of sizes)
    test(`Sharing in ${scheme} at ${width}`, async ({ page, setupUrl, stack }) => {
      test.setTimeout(120_000);
      await setUp(page, setupUrl);
      await page.setViewportSize({ width, height });
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme, exact: true }).check();
      const look = scheme.toLowerCase().replace(" ", "-");
      const shot = async (name: string, fullPage = true) => {
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(350);
        await page.screenshot({ path: `${folder}/sharing-${name}-${look}-${width}.png`, fullPage });
      };
      const button = (name: string | RegExp) => page.getByRole("button", { name });
      await page.goto("/sharing");
      await expect(page.getByText(/There are no chapters yet/)).toBeVisible();
      await shot("empty");
      if (width < 768) {
        await button("Account").click();
        await shot("account", false);
        await page.keyboard.press("Escape");
      }

      const { thomas } = await writeNames(page, stack.database);
      await publish(page, HALL, null, "public");
      await publish(page, HALL, HOME, "guests");
      await publish(page, 6, null, "guests");
      await publish(page, 7, null, "public");
      const old = await addPassword(page, "Choir", "cedar boat candle hill");
      await addPassword(page, "Reading group", "maple river stone lamp");
      await send(page, "/read/enter", { password: "maple river stone lamp" });
      await send(page, `/sharing/passwords/${old}/cancel`, {});
      // One has another name since, one has other words, and one is in the trash.
      await sql(
        `USE ${stack.database}; UPDATE subjects SET published = 'Hale, Conrad' WHERE id = ${thomas}; UPDATE pieces SET text = JSON_SET(text, '$.content[0].content[0].text', 'It rained.') WHERE id = 6; UPDATE pieces SET place = 'trash', trashed_at = UTC_TIMESTAMP() WHERE id = 7;`,
      );
      await page.goto("/sharing");
      await expect(page.getByText(/still has an old name/)).toBeVisible();
      await shot("list");
      // Its chapter is for guests, and has other words since.
      await button(/^2 sections that may be open with the chapter/).click();
      await button("Private: who can read The roof").click();
      await shot("setting", false);
      await page.keyboard.press("Escape");
      await button(/^Take down ?1/).click();
      await expect(page.getByText(/is private now/)).toBeVisible();
      await shot("taken-down", false);
      await button("Close").click();

      await button("Add a password").click();
      await expect(page.getByLabel("Password", { exact: true })).toHaveValue(/ /);
      await button("Add").and(page.locator("[type=submit]")).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("password-refused");
      await page.getByLabel("Who it is for").fill("Cousins");
      await button("Add").and(page.locator("[type=submit]")).click();
      await expect(page.locator(".code-box")).toBeVisible();
      await button("1 canceled password").click();
      await shot("password-once");
      await button("Done").click();
      await button("Cancel Reading group").click();
      await shot("cancel", false);
      await button("Keep it").click();

      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/api/sharing/preview", async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(`/sharing/${HALL}?for=public`);
      await expect(page.getByText(/^Making the preview/)).toBeVisible();
      await page.waitForTimeout(400); // until the button looks unavailable
      await shot("making");
      release();
      await expect(page.locator(".share-paper")).toBeVisible();
      await page.getByRole("checkbox", { name: "This is fine" }).first().uncheck();
      await shot("preview");
      for (const box of await page.getByRole("checkbox", { name: "This is fine" }).all())
        await box.check();
      await page.route("**/api/sharing/publish", (route) =>
        route.fulfill({ status: 409, json: { error: "changed_since" } }),
      );
      await button("Publish for anyone").click();
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.getByText("The preview is ready.")).toBeAttached();
      await shot("changed");
      await page.unroute("**/api/sharing/publish");
      await button("Publish for anyone").click();
      await expect(page.getByText(/is published for anyone/)).toBeVisible();
      await shot("published", false);
      await page.goto("/sharing/999?for=guests");
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("not-there", false);

      // As readers have it
      const { parts } = (await (await page.request.get("/api/sharing")).json()) as {
        parts: { slug: string; piece_id: number }[];
      };
      await page.context().clearCookies();
      await page.addInitScript(
        (chosen) => {
          localStorage.setItem(
            "clc.viewing.reader",
            JSON.stringify({ scheme: chosen, followDevice: false }),
          );
        },
        scheme === "High contrast" ? "contrast" : scheme.toLowerCase(),
      );
      await page.goto("/read");
      await expect(page.getByLabel("Guest password")).toBeVisible();
      await shot("read");
      await page.goto(`/read/${parts.find(({ piece_id }) => piece_id === HALL)?.slug}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await shot("read-part");
    });
