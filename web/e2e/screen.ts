import { expect, type Page } from "@playwright/test";

/** What differs for a test between a wide window, a tablet, and a phone. */

/** Why a test is left out there. */
export const without = {
  sides: "a phone has no chapters and details beside the page, which this is about",
  keys: "a phone has no keys before its text is tapped, so nothing can be typed on the way",
  passkeys: "only Chromium has a stand-in for a passkey to sign in with",
  devtools: "only Chromium can be told to do this, by its own developer tools",
  clipboard: "only Chromium lets a test read the clipboard",
  wheel: "WebKit has no mouse wheel on a tablet or phone",
  engine: "this is about the server and the order of saving, which is the same in every browser",
  speed: "the limit is for Chromium, and is measured there",
};

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

/** On a phone they are in a sheet over the page, until one of its links is followed. */
async function show(page: Page, name: "Chapters" | "Details") {
  if (!isPhone(page)) return;
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}
/** Follows a link in the list of chapters. */
export async function toChapter(page: Page, name: string | RegExp) {
  await show(page, "Chapters");
  const list = isPhone(page)
    ? page.getByRole("dialog", { name: "Chapters" })
    : page.getByRole("navigation", { name: "Chapters" });
  await list.getByRole("link", { name }).click();
}
export async function toVersions(page: Page) {
  await show(page, "Details");
  await page.getByRole("link", { name: "Earlier versions" }).click();
}
/** From the list of chapters. The bar of a phone has no other way there either. */
export async function toOutline(page: Page) {
  await show(page, "Chapters");
  await page.getByRole("link", { name: "Open outline" }).click();
}
/** Narrow windows have it in a list behind a button, wherever the bar has its links. */
export async function pressSignOut(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) >= 768) {
    await page.locator(".bar").getByRole("button", { name: "Sign out" }).click();
    return;
  }
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: /^Sign out/ }).click();
}
/** Narrow windows have it in that list too. */
export async function toSettings(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) >= 768) {
    await page.getByRole("link", { name: "Settings" }).click();
    return;
  }
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
}
/** From one version, which has a phone's whole page, first to the list of them. */
export async function backFromVersion(page: Page) {
  if (isPhone(page)) await page.getByRole("link", { name: "All earlier versions" }).click();
  await page.getByRole("link", { name: /^Back to/ }).click();
}
/** Undoes that, with the Back button. */
export async function againToVersion(page: Page) {
  await page.goBack();
  if (!isPhone(page)) return;
  await expect(page.getByRole("link", { name: /^Back to/ })).toBeVisible();
  await page.goBack();
}

/** Unsaved, for want of a connection or a server. A phone has room for fewer words. */
export const notSent = (page: Page) =>
  page.getByText(isPhone(page) ? /^(Offline|Not sent), kept here$/ : /^Not saved yet: /);

/**
 * With a finger the text waits for a tap, or the keyboard would cover the page as it opens.
 * Here the cursor is put where a mouse would have found it.
 */
export async function intoText(page: Page, isMobile: boolean) {
  const text = page.getByRole("textbox", { name: /^Text of/ });
  await expect(text).toHaveAttribute("contenteditable", "true");
  if (isMobile) {
    await expect(text).not.toBeFocused();
    // As a tap does, which goes where the finger is and does not scroll there.
    await text.evaluate((dom) => {
      dom.focus({ preventScroll: true });
    });
  }
  await expect(text).toBeFocused();
}

/** The keys of the app itself, which are ⌘ and ⌥ with a digit on what Apple makes. */
export async function pressForApp(page: Page, digit: string) {
  const isApple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await page.keyboard.press(`${isApple ? "Meta" : "Control"}+Alt+${digit}`);
}

/** What the app calls the device of the test. */
export async function deviceHere(page: Page): Promise<string> {
  const agent = await page.evaluate(() => navigator.userAgent);
  const system = ["iPhone", "iPad", "Mac"].find((one) => agent.includes(one)) ?? "Linux";
  return `${agent.includes("Chrome") ? "Chrome" : "Safari"} on ${system}`;
}
