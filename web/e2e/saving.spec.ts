import type { Editor } from "@tiptap/core";
import type { BrowserContext, Page, Route } from "@playwright/test";
import type { ApiError } from "../src/api";
import { ModelServer } from "../src/writing/modelServer";
import { longChapter, writeBook, writtenBook } from "./books";
import { addReader, axeViolations, expect, overflow, setUp, test, watchFor } from "./fixtures";
import type { PieceText } from "../src/writing/types";
import { sql } from "./run";
import { isPhone, notSent, toOutline, without, pressSignOut } from "./screen";

/** Every way in which a save can go wrong, against the real server. */

type Dom = HTMLElement & { editor: Editor };

const text = (page: Page) => page.getByRole("textbox", { name: /^Text of/ });
const saved = (page: Page) =>
  expect(page.getByText("All changes saved", { exact: true })).toBeVisible({ timeout: 40_000 });
const alert = (page: Page) => page.getByRole("alert");
const TEXT = "**/api/pieces/3/text";

async function openPiece(page: Page, path = "/write/3") {
  await page.goto(path);
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
}
/** Where it is still open in another place. */
async function takeOver(page: Page) {
  await page.goto("/write/3");
  await page.getByRole("button", { name: "Continue here" }).click();
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
}
/** At the end, where nothing else is changed by it. */
async function type(page: Page, words: string) {
  await text(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(words);
}
const inEditor = (page: Page) =>
  text(page).evaluate((dom) => (dom as Dom).editor.getJSON() as object);

/** Asks the real server from the page, as the app does. */
const ask = (page: Page, method: string, path: string, body?: object) =>
  page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      const answer: unknown = response.status === 204 ? null : await response.json();
      return { status: response.status, answer };
    },
    [method, path, body] as const,
  );
async function stored(page: Page, id = 3): Promise<string> {
  return JSON.stringify((await ask(page, "GET", `/pieces/${id}`)).answer);
}
async function versions(page: Page, id = 3): Promise<{ id: number; reason: string }[]> {
  const { answer } = await ask(page, "GET", `/pieces/${id}/versions`);
  return answer as { id: number; reason: string }[];
}
async function unsentVersions(page: Page): Promise<string> {
  const found = (await versions(page)).filter(({ reason }) => reason === "unsent");
  const texts = await Promise.all(found.map(({ id }) => ask(page, "GET", `/versions/${id}`)));
  return JSON.stringify(texts);
}
const drafts = (page: Page) =>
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

/** Another device with the same person signed in. */
async function another(page: Page, more: object = {}): Promise<[Page, BrowserContext]> {
  const browser = page.context().browser();
  if (browser === null) throw new Error("no browser");
  const context = await browser.newContext({
    ...{ baseURL: new URL(page.url()).origin, viewport: { width: 1280, height: 900 } },
    ...{ storageState: await page.context().storageState(), ...more },
  });
  const problems: string[] = [];
  watchFor(context, problems);
  context.on("close", () => {
    expect(problems).toEqual([]);
  });
  const other = await context.newPage();
  await other.goto("/settings");
  return [other, context];
}
const windows = {
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
};

test.beforeEach(async ({ page, setupUrl, stack, isMobile }) => {
  test.setTimeout(90_000);
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 900 });
  await setUp(page, setupUrl);
  await writeBook(stack.database, writtenBook);
});

test("the connection is lost while writing, and comes back", async ({ page }) => {
  await openPiece(page);
  await type(page, " One.");
  await saved(page);
  await page.context().setOffline(true);
  await page.keyboard.type(" Two.");
  await expect(notSent(page)).toBeVisible();
  if (!isPhone(page))
    await expect(
      page.getByText("Your words are kept on this device", { exact: true }),
    ).toBeVisible();
  await page.keyboard.type(" Three.");
  await expect(text(page)).toBeFocused();
  await page.waitForTimeout(400);
  expect(await drafts(page)).toBe(1);
  await page.context().setOffline(false);
  await saved(page);
  expect(await stored(page)).toContain("moved. One. Two. Three.");
  await expect.poll(() => drafts(page)).toBe(0);
});

test("closed offline right after the last key: opened again, the words are back and sent", async ({
  page,
}) => {
  await openPiece(page);
  await page.context().setOffline(true);
  await type(page, " Written on the train.");
  // As a person closes it, and no question is asked.
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  const closed = page.waitForEvent("close");
  await page.close({ runBeforeUnload: true });
  await closed;
  expect(asked).toEqual([]);
  await page.context().setOffline(false);
  const again = await page.context().newPage();
  await openPiece(again);
  await expect(text(again)).toContainText("Written on the train.");
  await expect(again.getByText(/^Your unsent words from .* are back\.$/)).toBeVisible();
  await saved(again);
  expect(await stored(again)).toContain("Written on the train.");
  await expect.poll(() => drafts(again)).toBe(0);
});

test("closed with a connection right after the last key: nothing is lost, short or long", async ({
  page,
  stack,
}) => {
  await writeBook(stack.database, [{ ...(longChapter[0] as (typeof longChapter)[0]), id: 90 }]);
  for (const id of [3, 90]) {
    const window = await page.context().newPage();
    await openPiece(window, `/write/${id}`);
    await type(window, " The last words.");
    const closed = window.waitForEvent("close");
    await window.close({ runBeforeUnload: true });
    await closed;
  }
  await page.goto("/outline");
  // The short one went by itself, and the draft of the long one is sent from here.
  for (const id of [3, 90])
    await expect.poll(() => stored(page, id), { timeout: 20_000 }).toContain("The last words.");
  await expect.poll(() => drafts(page)).toBe(0);
  expect(await versions(page)).toHaveLength(1);
  // And both are let go of.
  const [other, context] = await another(page);
  for (const id of [3, 90]) await openPiece(other, `/write/${id}`);
  await context.close();
});

test("the server is stopped, as for an update, and started again", async ({ page, stack }) => {
  await openPiece(page);
  await type(page, " One.");
  await stack.stopServer();
  await expect(notSent(page)).toBeVisible();
  await page.keyboard.type(" Two.");
  await stack.startServer();
  await saved(page);
  expect(await stored(page)).toContain("moved. One. Two.");
  await page.reload();
  await expect(text(page)).toContainText("moved. One. Two.");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
});

test("the answer is lost after the save has landed, or the save before it", async ({ page }) => {
  await openPiece(page);
  const fates: ((route: Route) => Promise<void>)[] = [
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    (route) => route.abort(),
    async (route) => {
      await route.fetch();
      await route.fulfill({ status: 502, body: "Bad gateway" });
    },
  ];
  await page.route(TEXT, (route) => fates.shift()?.(route) ?? route.continue());
  await type(page, " One.");
  await expect(notSent(page)).toBeVisible();
  await page.keyboard.type(" Two.");
  await saved(page);
  await page.keyboard.type(" Three.");
  await saved(page);
  expect(fates).toEqual([]);
  expect(JSON.parse(await stored(page))).toMatchObject({ text: await inEditor(page) });
  expect(await unsentVersions(page)).toBe("[]");
});

test("the answer is lost, more is typed, and the window is gone", async ({ page }) => {
  await openPiece(page);
  await page.route(TEXT, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await type(page, " One.");
  await expect(notSent(page)).toBeVisible();
  await page.keyboard.type(" Two.");
  await page.waitForTimeout(600);
  await page.unroute(TEXT);
  await page.context().setOffline(true);
  await page.close();
  await page.context().setOffline(false);
  const again = await page.context().newPage();
  await openPiece(again);
  await expect(text(again)).toContainText("One. Two.");
  await saved(again);
  expect(await stored(again)).toContain("One. Two.");
  expect(await unsentVersions(again)).toBe("[]");
});

test("while a save hangs, writing goes on, and the rest follows it", async ({ page }) => {
  await openPiece(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  let requests = 0;
  await page.route(TEXT, async (route) => {
    requests += 1;
    await held;
    await route.continue();
  });
  await type(page, " One.");
  await expect(page.getByText("Saving…")).toBeVisible();
  await page.keyboard.type(" Two.");
  await page.waitForTimeout(3000);
  expect(requests).toBe(1);
  release();
  await saved(page);
  expect(await stored(page)).toContain("One. Two.");
});

test("the session ends: the sign-in opens over the page, and then the save goes through", async ({
  page,
  stack,
  passkeys,
}) => {
  test.skip(!passkeys, without.passkeys);
  await openPiece(page);
  // The page still asks for the sources, and the dialog would open before anything is typed.
  await page.waitForLoadState("networkidle");
  await sql(`USE ${stack.database}; DELETE FROM login_sessions;`);
  await type(page, " One.");
  const dialog = page.getByRole("dialog", { name: "Sign in to go on" });
  await expect(dialog).toBeVisible();
  await expect(text(page)).toContainText("One."); // it can still be read behind it
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await text(page).focus();
  await page.keyboard.type(" Two.");
  await page.getByRole("button", { name: "Sign in" }).click();
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog).toHaveCount(0);
  await saved(page);
  expect(await stored(page)).toContain("One. Two.");
  await page.keyboard.type(" Three.");
  await saved(page);
});

test("a different person signs in there: they see nothing of it, and it waits for its owner", async ({
  page,
  stack,
  newDevice,
  passkeys,
}) => {
  test.skip(!passkeys, without.passkeys);
  await openPiece(page);
  // The second person has the only passkey that is on this device now.
  await sql(`USE ${stack.database};
    INSERT INTO users (handle, display_name, role, created_at)
      VALUES (RANDOM_BYTES(64), 'Second Person', 'admin', UTC_TIMESTAMP());
    UPDATE users SET role = 'contributor' WHERE display_name = 'Test Admin';`);
  const link = await stack.setupLink();
  await sql(`USE ${stack.database}; UPDATE users SET role = 'admin';`);
  const first = await newDevice();
  const theirs = await page.context().newPage();
  const cdp = await page.context().newCDPSession(theirs);
  const authenticatorId = await addReader(cdp);
  await theirs.goto(link);
  await theirs.getByRole("button", { name: "Create passkey" }).click();
  await theirs.getByLabel("I have saved or printed this code").check();
  await theirs.getByRole("button", { name: "Continue" }).click();
  await expect(theirs.getByText("Second Person")).toBeVisible();
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  for (const credential of credentials)
    await first.cdp.send("WebAuthn.addCredential", {
      ...{ authenticatorId: first.authenticatorId, credential },
    });
  await theirs.close();

  await sql(`USE ${stack.database}; DELETE FROM login_sessions;`);
  await type(page, " Only mine.");
  await page
    .getByRole("dialog", { name: "Sign in to go on" })
    .getByRole("button", { name: "Sign in" })
    .click();
  await expect(page.getByText("Second Person")).toBeVisible();
  await expect(page).toHaveURL(/\/outline$/);
  await page.waitForTimeout(1500);
  await expect(page.getByText(/not been sent/)).toHaveCount(0);
  expect(await drafts(page)).toBe(1);
  await takeOver(page);
  await expect(text(page)).not.toContainText("Only mine.");
  expect(await stored(page)).not.toContain("Only mine.");
  expect(await unsentVersions(page)).toBe("[]");
  expect(await drafts(page)).toBe(1);
});

test("another device goes on writing: this one says so, and keeps its words", async ({ page }) => {
  await openPiece(page);
  const [other, context] = await another(page, windows);
  await other.goto("/write/3");
  await expect(other.getByText(/This is open on/)).toBeVisible();
  await other.getByRole("button", { name: "Continue here" }).click();
  await expect(text(other)).toHaveAttribute("contenteditable", "true");
  await type(other, " From the other.");
  await saved(other);

  await type(page, " From here.");
  await expect(alert(page)).toContainText("You went on writing on Chrome on Windows.");
  await expect(alert(page)).toContainText("kept with the earlier versions");
  await expect(text(page)).toHaveAttribute("contenteditable", "false");
  expect(await unsentVersions(page)).toContain("From here.");
  expect(await drafts(page)).toBe(0);
  await page.getByRole("button", { name: "Continue here" }).click();
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  await expect(text(page)).toContainText("From the other.");
  await expect(text(page)).not.toContainText("From here.");
  await type(page, " And on.");
  await saved(page);
  expect(await stored(page)).toContain("From the other. And on.");
  await context.close();
});

test("the outline moves a section away while its chapter is open and typed in", async ({
  page,
}) => {
  await openPiece(page);
  const [other, context] = await another(page);
  const { status } = await ask(other, "POST", "/outline/move", {
    item: { piece_id: 3, heading_id: "gathering000" },
    to: { piece_id: 4 },
  });
  expect(status).toBe(200);
  await type(page, " Not to be lost.");
  await expect(alert(page)).toContainText("the text was changed in another place");
  // The text as it is now is there by itself, to go on in.
  await expect(text(page)).not.toContainText("The first gathering");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
  expect(await unsentVersions(page)).toContain("Not to be lost.");
  expect(await stored(page, 4)).toContain("The first gathering");
  expect(await stored(page)).not.toContain("The first gathering");
  await page.getByRole("button", { name: "Make a loose piece" }).click();
  await page.getByRole("link", { name: "Open it" }).click();
  await expect(text(page)).toContainText("Not to be lost.");
  await context.close();
});

test("changed on another device while this one was closed with unsent words", async ({
  page,
  stack,
}) => {
  await openPiece(page);
  const [other, context] = await another(page);
  // Not setOffline(), which lets some of what a closing page sends get through.
  await stack.stopServer();
  await type(page, " Not to be lost.");
  await page.waitForTimeout(600);
  await page.close();
  await stack.startServer();
  await takeOver(other);
  await type(other, " Newer.");
  await saved(other);
  await other.goto("/settings");
  const again = await page.context().newPage();
  await openPiece(again);
  await expect(text(again)).toContainText("Newer.");
  await expect(text(again)).not.toContainText("Not to be lost.");
  await expect(alert(again)).toContainText("the text was changed in another place");
  await expect(again.getByRole("button", { name: "Copy the words" })).toBeVisible();
  expect(await unsentVersions(again)).toContain("Not to be lost.");
  expect(await drafts(again)).toBe(0);
  await context.close();
});

test("deleted for good meanwhile: the words are offered, and become a loose piece", async ({
  page,
}) => {
  await openPiece(page);
  const [other, context] = await another(page);
  await ask(other, "POST", "/outline/trash", { item: { piece_id: 3 } });
  await ask(other, "DELETE", "/outline/trash/3");
  await context.close();
  await type(page, " All that is left.");
  await expect(alert(page)).toContainText("it is no longer there");
  await expect(alert(page)).toContainText("only on this device");
  await page.reload();
  await page.goto("/outline"); // it is offered there too
  await expect(alert(page)).toContainText("it is no longer there");
  expect(await drafts(page)).toBe(1);
  await page.getByRole("button", { name: "Make a loose piece" }).click();
  await page.getByRole("link", { name: "Open it" }).click();
  await expect(text(page)).toContainText("All that is left.");
  await expect.poll(() => drafts(page)).toBe(0);
});

test("two windows of one browser: each has its own draft, and the second takes nothing", async ({
  page,
}) => {
  await openPiece(page);
  await page.context().setOffline(true);
  await type(page, " First window.");
  await expect(notSent(page)).toBeVisible();
  await page.route(TEXT, (route) => route.abort());
  await page.context().setOffline(false);
  const second = await page.context().newPage();
  await second.goto("/write/3");
  await expect(second.getByText(/This is open on/)).toBeVisible();
  await expect(second.getByText(/not been sent/)).toHaveCount(0);
  await expect(text(second)).not.toContainText("First window.");
  expect(await drafts(second)).toBe(1);
  await page.unroute(TEXT);
  await saved(page);
  await second.close();
  expect(await stored(page)).toContain("First window.");
});

for (const [what, breaks] of [
  [
    "missing",
    () => {
      Object.defineProperty(window, "indexedDB", { value: undefined });
    },
  ],
  [
    "full",
    () => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    },
  ],
] as const)
  test(`the browser's storage is ${what}: it warns, and saving works`, async ({ page }) => {
    await page.addInitScript(breaks);
    await openPiece(page);
    await type(page, " One.");
    await expect(alert(page)).toContainText("cannot keep your words");
    await saved(page);
    expect(await stored(page)).toContain("One.");
    await page.context().setOffline(true);
    await page.keyboard.type(" Two.");
    const more = isPhone(page) ? "Not saved yet" : "Keep this window open";
    await expect(page.getByText(more, { exact: true })).toBeVisible();
    // Only now is there something to lose by closing it.
    const asked = page.waitForEvent("dialog");
    void page.close({ runBeforeUnload: true });
    await (await asked).dismiss();
    await page.context().setOffline(false);
    await saved(page);
  });

for (const [status, error, words] of [
  [413, "too_large", "too much to send"],
  [422, "bad_text", "could not accept something"],
  [422, "some_new_code", "did not accept this text"],
] as const)
  test(`refused with ${error}: said plainly, and the draft stays`, async ({ page }) => {
    await openPiece(page);
    await page.route(TEXT, (route) => route.fulfill({ status, json: { error } }));
    await type(page, " One.");
    await expect(alert(page)).toContainText(words);
    await expect(alert(page)).toContainText("kept on this device");
    await expect(text(page)).toHaveAttribute("contenteditable", "true");
    expect(await drafts(page)).toBe(1);
    await page.unroute(TEXT);
    // After an update of the page, say.
    await page.reload();
    await expect(text(page)).toContainText("One.");
    await saved(page);
    expect(await stored(page)).toContain("One.");
  });

/** The browser has no more room: what is there can be read, and nothing can be added. */
const full = () => {
  IDBObjectStore.prototype.put = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
};
async function deleteForGood(page: Page) {
  await ask(page, "POST", "/outline/trash", { item: { piece_id: 3 } });
  await ask(page, "DELETE", "/outline/trash/3");
}
/** Closes it as a person does, and tells whether it asked before that. */
async function closing(page: Page): Promise<boolean> {
  let asked = false;
  page.on("dialog", (dialog) => {
    asked = true;
    void dialog.accept();
  });
  const closed = page.waitForEvent("close");
  await page.close({ runBeforeUnload: true });
  await closed;
  return asked;
}
/**
 * Not only the address: that is new a moment before the page is, whose own notice has much the same
 * words. Until the outline offers them, the words are still on their way to the server.
 */
async function offeredOnOutline(page: Page) {
  await expect(page).toHaveURL(/outline$/);
  await expect(page.getByRole("heading", { name: "Outline", exact: true })).toBeVisible();
  await expect(alert(page)).toContainText("What you wrote in “A rented hall”");
  await expect(alert(page)).toContainText("only in this window");
}
const makeLoose = (page: Page) => page.getByRole("button", { name: "Make a loose piece" });

test("deleted for good and nothing can be kept: a loose piece gets all the words", async ({
  page,
}) => {
  await openPiece(page);
  await page.route(TEXT, (route) => route.abort());
  await type(page, " Early.");
  await page.waitForTimeout(600);
  await page.evaluate(full);
  await type(page, " Late.");
  await page.waitForTimeout(600);
  await deleteForGood(page);
  await page.unroute(TEXT);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(alert(page)).toContainText("only in this window");
  // The first try gets no further than the empty piece.
  await page.route("**/api/pieces/*/editing", (route) => route.abort());
  await makeLoose(page).click();
  await expect(page.getByText(/could not be put in it yet/)).toBeVisible();
  await page.unroute("**/api/pieces/*/editing");
  await makeLoose(page).click();
  await expect(page.getByText("The words are a loose piece now.")).toBeVisible();
  const { answer } = await ask(page, "GET", "/outline");
  const loose = (answer as { loose: { id: number; title: string; words: number }[] }).loose;
  const made = loose.filter(({ title }) => title === "A rented hall");
  expect(made).toHaveLength(1);
  expect(await stored(page, made[0]?.id)).toContain("Early. Late.");
  await page.getByRole("link", { name: "Open it" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(text(page)).toContainText("Early. Late.");
  await expect(text(page)).toHaveAttribute("contenteditable", "true");
});

test("refused and nothing can be kept: the words go along to the outline, and closing asks", async ({
  page,
}) => {
  await page.addInitScript(full);
  await openPiece(page);
  await page.route(TEXT, (route) => route.fulfill({ status: 413, body: "x" }));
  await type(page, " Too much.");
  await expect(alert(page)).toContainText("only in this window");
  await toOutline(page);
  const dialog = page.getByRole("dialog", { name: "Your last words are not saved" });
  await expect(dialog).toContainText("The server did not accept them");
  await expect(dialog).not.toContainText("until they are sent");
  await dialog.getByRole("button", { name: "Go on" }).click();
  await offeredOnOutline(page);
  await page.unroute(TEXT);
  await page.getByRole("link", { name: "Open it" }).click();
  await expect(text(page)).toContainText("Too much.");
  await saved(page);
  expect(await stored(page)).toContain("Too much.");
  expect(await closing(page)).toBe(false);
});

test("only in this window, and on another page of it: closing asks, and so does signing out", async ({
  page,
}) => {
  await page.addInitScript(full);
  await openPiece(page);
  await deleteForGood(page);
  await type(page, " Nowhere else.");
  await expect(alert(page)).toContainText("only in this window");
  await toOutline(page);
  await page.getByRole("dialog").getByRole("button", { name: "Go on" }).click();
  await offeredOnOutline(page);
  await pressSignOut(page);
  await expect(page.getByRole("dialog")).toContainText("Copy them first");
  await page.getByRole("button", { name: "Stay here" }).click();
  expect(await closing(page)).toBe(true);
});

test("someone else signs in where nothing can be kept: the page says so before it changes", async ({
  page,
  passkeys,
}) => {
  test.skip(!passkeys, without.passkeys);
  await page.addInitScript(full);
  await openPiece(page);
  const signedOut = { status: 401, json: { error: "not_signed_in" } };
  await page.route(TEXT, (route) => route.fulfill(signedOut));
  await type(page, " Only mine.");
  const other = {
    ...{ user_key: "other", display_name: "Second Person", role: "admin" },
    ...{ passkey_count: 1, needs_recovery_code: false },
  };
  await page.route("**/api/auth/verify", (route) => route.fulfill({ json: other }));
  const dialog = page.getByRole("dialog", { name: "Sign in to go on" });
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByRole("heading", { name: "Test Admin has words here that are not saved" }),
  ).toBeVisible();
  expect(await page.content()).not.toContain("Only mine");
  expect(await page.content()).not.toContain("wet Sunday");
  // Their owner comes back.
  await page.unroute("**/api/auth/verify");
  await page.unroute(TEXT);
  await page.getByRole("button", { name: "Sign in as Test Admin" }).click();
  await expect(text(page)).toContainText("Only mine.");
  await saved(page);
  expect(await stored(page)).toContain("Only mine.");
});

for (const isOpen of [true, false])
  test(`combined with another elsewhere while ${isOpen ? "open" : "closed"} here: it says where`, async ({
    page,
  }) => {
    await openPiece(page, "/write/4");
    const [other, context] = await another(page);
    await page.route("**/api/pieces/4/**", (route) => route.abort());
    await type(page, " Not to be lost.");
    await page.waitForTimeout(600);
    if (!isOpen) await page.goto("about:blank");
    const { status } = await ask(other, "POST", "/outline/reshape", {
      ...{ item: { piece_id: 4 }, combine_with_previous: true },
    });
    expect(status).toBe(200);
    await page.unroute("**/api/pieces/4/**");
    if (isOpen) await page.evaluate(() => window.dispatchEvent(new Event("online")));
    else await page.goto("/outline");
    await expect(alert(page)).toContainText("combined with “A rented hall”");
    await expect(alert(page)).toContainText("kept with the earlier versions");
    expect(await unsentVersions(page)).toContain("Not to be lost.");
    expect(await drafts(page)).toBe(0);
    await context.close();
  });

test("the storage cannot be read at first: that is said, and the words are found later", async ({
  page,
  stack,
}) => {
  await openPiece(page);
  await stack.stopServer();
  await type(page, " From before.");
  await page.waitForTimeout(600);
  await page.close();
  await stack.startServer();
  const again = await page.context().newPage();
  await again.addInitScript(() => {
    const open = IDBFactory.prototype.open; // eslint-disable-line @typescript-eslint/unbound-method
    IDBFactory.prototype.open = function (...given) {
      if (performance.now() < 8_000) throw new Error("not now");
      return open.apply(this, given);
    };
  });
  await again.goto("/outline");
  await expect(again.getByText(/could not be looked for/)).toBeVisible();
  await expect.poll(() => stored(again), { timeout: 45_000 }).toContain("From before.");
  await expect(again.getByText(/could not be looked for/)).toHaveCount(0);
});

test("words that only this device has are discarded only after a question", async ({ page }) => {
  await openPiece(page);
  await deleteForGood(page);
  await type(page, " All that is left.");
  await page.getByRole("button", { name: "Discard" }).click();
  const dialog = page.getByRole("dialog", { name: "Discard these words?" });
  await expect(dialog).toContainText(/They begin with “.+…”, and are \d+ words/);
  await dialog.getByRole("button", { name: "Keep them" }).click();
  expect(await drafts(page)).toBe(1);
  await page.getByRole("button", { name: "Discard" }).click();
  await dialog.getByRole("button", { name: "Discard them" }).click();
  await expect(alert(page)).toHaveCount(0);
  await expect.poll(() => drafts(page)).toBe(0);
  await page.goto("/outline");
  await page.waitForTimeout(800);
  await expect(alert(page)).toHaveCount(0);
});

test("an updated site is told of in a pause, once all is saved, and loaded only when asked", async ({
  page,
}) => {
  await openPiece(page);
  // Of this build itself nothing is said, and nobody keeps the answer.
  const own = await page.locator("meta[name=build]").getAttribute("content");
  expect(await (await page.request.get("/build.json")).json()).toEqual({ build: own });
  await page.clock.install();
  await page.route("**/build.json", (route) => route.fulfill({ json: { build: "another" } }));
  await page.clock.runFor(61_000);
  const asked = page.waitForRequest("**/build.json");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await asked;
  const notice = page.getByRole("region", { name: "Newer version" });
  await expect
    .poll(async () => {
      await page.clock.runFor(2_000);
      return notice.count();
    })
    .toBe(1);
  await expect(notice).toContainText("A newer version of the site is ready.");
  expect(await axeViolations(page)).toEqual([]);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.route(TEXT, (route) => route.abort());
  await type(page, " Not sent yet.");
  await expect(notice).toHaveCount(0);
  await page.clock.runFor(30_000);
  await expect(notice).toHaveCount(0);
  await page.unroute(TEXT);
  await page.clock.runFor(60_000);
  await expect.poll(() => stored(page)).toContain("Not sent yet.");
  await page.clock.runFor(12_000);
  const loaded = page.waitForEvent("load");
  await notice.getByRole("button", { name: "Reload" }).click();
  await loaded;
  await expect(page.getByRole("textbox", { name: /^Text of/ })).toContainText("Not sent yet.");
});

test("the stand-in server of the unit tests answers as the real one", async ({ page, stack }) => {
  const doc = (words: string) => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: words }] }],
  });
  const model = new ModelServer();
  model.add(4, doc("start"));
  model.isBad = (text) => JSON.stringify(text).includes("\\u0000");
  const tokens: Record<string, { real: string; model: string }> = {};
  const [other, context] = await another(page);
  const token = (name: string) => tokens[name] ?? { real: "1.x", model: "1.x" };
  const asModel = (work: () => unknown) => {
    try {
      return work();
    } catch (cause) {
      return (cause as ApiError).code;
    }
  };
  const real = async (method: string, path: string, body?: object) => {
    const { answer } = await ask(other, method, path, body);
    const { error } = (answer ?? {}) as { error?: string };
    return error ?? answer;
  };
  const open = async (name: string, take: boolean) => {
    const theirs = await real("POST", "/pieces/4/editing", { device: name, take });
    const ours = asModel(() => model.open(1, 4, name, take));
    if (typeof theirs === "string" || typeof ours === "string") {
      expect(ours, `open ${name}`).toBe(theirs);
      return;
    }
    tokens[name] = {
      real: (theirs as { token: string }).token,
      model: (ours as { token: string }).token,
    };
    expect((ours as { piece: { revision: number } }).piece.revision).toBe(
      (theirs as { piece: { revision: number } }).piece.revision,
    );
  };
  const save = async (name: string, revision: number, words: string) => {
    const body = { token: token(name).real, revision, text: doc(words) };
    const theirs = await real("PUT", "/pieces/4/text", body);
    const ours = asModel(() => model.save(1, 4, token(name).model, revision, doc(words)));
    const plain = (answer: unknown) =>
      typeof answer === "string" ? answer : (answer as { revision: number }).revision;
    expect(plain(ours), `save ${name} ${revision} ${words}`).toBe(plain(theirs));
    return plain(ours);
  };
  const leave = async (name: string) => {
    await real("POST", "/pieces/4/editing/leave", { token: token(name).real });
    model.leave(1, 4, token(name).model);
  };
  const aside = async (words: string) => {
    const theirs = await real("POST", "/pieces/4/versions", { text: doc(words), reason: "unsent" });
    const ours = asModel(() => model.setAside(1, 4, doc(words)));
    expect(typeof ours === "string" ? ours : "kept").toBe(
      typeof theirs === "string" ? theirs : "kept",
    );
  };

  await open("a", false);
  expect(await save("a", 1, "one")).toBe(2);
  expect(await save("a", 1, "one")).toBe(2); // the very same once more
  expect(await save("a", 1, "two")).toBe("changed_since");
  expect(await save("a", 2, "two")).toBe(3);
  await open("b", false);
  await open("b", true);
  expect(await save("a", 3, "three")).toBe("moved_elsewhere");
  expect(await save("b", 3, "three")).toBe(4);
  await leave("b");
  expect(await save("a", 4, "four")).toBe(5); // nobody has it, so an old window may
  expect(await save("a", 5, "bad\0")).toBe("bad_text");
  // An earlier version is brought back, by the window that has it, by another, and by anyone.
  const four = (await real("POST", "/pieces/4/versions", { name: "four" })) as { id: number };
  const restore = async (name: string, now: number | string) => {
    const kept = async () =>
      (await versions(other, 4)).filter(({ reason }) => reason === "restore").length;
    const [theirKept, ourKept] = [await kept().catch(() => 0), model.versions.length];
    const body = { version_id: four.id, token: token(name).real };
    const theirs = await real("POST", "/pieces/4/restore", body);
    const ours = asModel(() => {
      model.restore(1, 4, token(name).model, doc("four"));
      return model.read(1, 4);
    });
    if (typeof now === "string") {
      expect([theirs, ours], `restore ${name}`).toEqual([now, now]);
      return;
    }
    const plain = (answer: unknown) => {
      const { revision, text, editing } = answer as PieceText;
      return { revision, text, isOpen: editing !== null };
    };
    expect(plain(theirs), `restore ${name}`).toMatchObject({ revision: now, text: doc("four") });
    expect(plain(ours), `restore ${name}`).toEqual(plain(theirs));
    expect(model.versions.length - ourKept).toBe((await kept()) - theirKept);
  };
  expect(await save("a", 5, "more")).toBe(6);
  await restore("a", 7);
  await restore("a", 7); // it is the same already
  expect(await save("a", 7, "on")).toBe(8); // who has it goes on with it
  await restore("b", "open_elsewhere");
  await leave("a");
  await restore("b", 9);
  await save("a", 8, "late");
  await save("a", 9, "an old window");
  await leave("a");
  // The outline changes it.
  await sql(
    `USE ${stack.database}; UPDATE pieces SET revision = revision + 1, text = JSON_SET(text, '$.content[0].content[0].text', 'five'), editor_hash = NULL, editor_id = NULL WHERE id = 4;`,
  );
  model.outlineChanges(1, 4, () => doc("five"));
  expect(await save("a", 5, "six")).toBe("changed_since");
  await aside("six");
  await aside("six");
  expect((await versions(other, 4)).filter(({ reason }) => reason === "unsent")).toHaveLength(1);
  await aside("bad\0");
  await real("POST", "/outline/trash", { item: { piece_id: 4 } });
  const row = model.rows.get(4);
  if (row !== undefined) row.place = "trash";
  expect(await save("a", 6, "seven")).toBe("in_trash");
  await open("a", true);
  await restore("a", "in_trash");
  await aside("seven");
  await real("POST", "/outline/put-back", { item: { piece_id: 4 } });
  if (row !== undefined) row.place = "body";
  await real("POST", "/outline/reshape", { item: { piece_id: 4 }, combine_with_previous: true });
  model.add(3, doc("before"));
  model.combine(1, 4, 3, (first) => first);
  expect(await save("a", 6, "seven")).toBe("not_found");
  await open("a", true);
  await aside("in another one");
  await real("POST", "/outline/trash", { item: { piece_id: 3 } });
  await aside("which is in the trash");
  await real("DELETE", "/outline/trash/3");
  model.deleteForGood(3);
  expect(await save("a", 6, "seven")).toBe("not_found");
  await open("a", true);
  await restore("a", "not_found");
  await aside("eight");
  await context.close();
});

// --- pictures, to look at: SHOTS_DIR=somewhere npx playwright test saving -g notices

for (const scheme of ["Light", "Dark", "High contrast"])
  for (const width of [390, 1280])
    test(`the notices in ${scheme} at ${width}`, async ({ page, stack, passkeys }) => {
      test.skip(!passkeys, without.passkeys);
      const folder = process.env.SHOTS_DIR ?? "";
      test.skip(folder === "" && !(scheme === "Light" && width === 390), "only with SHOTS_DIR");
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme, exact: true }).check();
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
      const shot = async (name: string) => {
        await page.waitForTimeout(250);
        expect(await overflow(page), name).toBe(0);
        expect(await axeViolations(page), name).toEqual([]);
        if (folder === "") return;
        const look = scheme.toLowerCase().replace(" ", "-");
        await page.screenshot({ path: `${folder}/${name}-${look}-${width}.png` });
      };
      const offline = "Not saved yet: no connection";
      const refuse = (status: number, error: string) =>
        page.route(TEXT, (route) => route.fulfill({ status, json: { error } }));

      await openPiece(page);
      await shot("saved");
      await page.context().setOffline(true);
      await type(page, " One.");
      await expect(page.getByText(width === 390 ? "Offline, kept here" : offline)).toBeVisible();
      await shot("offline");
      await page.waitForTimeout(500);
      // Before it is online again, or the words may be sent at once.
      await page.route(TEXT, (route) => route.abort());
      await page.context().setOffline(false);
      await page.goto("/write/4");
      await expect(page.getByText(/not been sent yet/)).toBeVisible();
      await shot("waiting");
      await page.goto("/outline");
      await expect(page.getByText(/not been sent yet/)).toBeVisible();
      await shot("waiting-outline");
      await page.unroute(TEXT);
      await openPiece(page);
      await expect(page.getByText(/are back/)).toBeVisible();
      await saved(page);
      await shot("back");

      await refuse(422, "bad_text");
      await type(page, " Two.");
      await expect(alert(page)).toBeVisible();
      await shot("refused");
      await page.unroute(TEXT);
      await type(page, " Three.");
      await saved(page);

      await refuse(409, "changed_since");
      await type(page, " Four.");
      await expect(alert(page)).toContainText("changed in another place. It is kept");
      await expect(text(page)).toHaveAttribute("contenteditable", "true");
      await shot("changed");
      await page.unroute(TEXT);
      await page.getByRole("button", { name: "Make a loose piece" }).click();
      await expect(page.getByText("The words are a loose piece now.")).toBeVisible();
      await shot("loose-piece");
      await page.getByRole("button", { name: "Close" }).click();

      const [other, context] = await another(page, windows);
      await other.goto("/write/3");
      await other.getByRole("button", { name: "Continue here" }).click();
      await expect(text(other)).toHaveAttribute("contenteditable", "true");
      await type(page, " Five.");
      await expect(alert(page)).toContainText("Chrome on Windows");
      await shot("moved");
      await page.getByRole("button", { name: "Continue here" }).click();
      await expect(text(page)).toHaveAttribute("contenteditable", "true");
      await context.close();

      await sql(`USE ${stack.database}; DELETE FROM login_sessions;`);
      await type(page, " Six.");
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot("sign-in");
      await page.getByRole("button", { name: "Not now" }).click();
      await expect(alert(page)).toContainText("signed out");
      await shot("sign-in-put-off");
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Sign in" }).click();
      await saved(page);

      await page.addInitScript(() => {
        Object.defineProperty(window, "indexedDB", { value: undefined });
      });
      await openPiece(page);
      await expect(alert(page)).toContainText("cannot keep your words");
      await shot("no-storage");
      await page.context().setOffline(true);
      await type(page, " Seven.");
      await expect(page.getByText(width === 390 ? "Not saved yet" : offline).last()).toBeVisible();
      await page
        .getByRole(width === 390 ? "button" : "link", {
          name: width === 390 ? "Chapters" : "2. Breaking ground",
        })
        .first()
        .click();
      if (width === 390)
        await page.getByRole("dialog").getByRole("link", { name: "2. Breaking ground" }).click();
      await expect(page.getByRole("dialog")).toContainText("Your last words are not saved");
      await shot("leaving");
      await page.getByRole("button", { name: "Stay here" }).click();
      await page.context().setOffline(false);
      await saved(page);
    });
