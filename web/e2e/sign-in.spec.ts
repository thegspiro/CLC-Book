import { expect, setUp, setUpAndSignOut, test } from "./fixtures";

const recoveryHeading = { name: "Print your recovery code" };

test("setup, recovery code, sign out, sign in", async ({ page, setupUrl }) => {
  await page.goto(setupUrl);
  await page.getByRole("button", { name: "Create passkey" }).click();
  await expect(page.getByRole("heading", recoveryHeading)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", recoveryHeading)).toBeVisible();
  await page.getByLabel("I have saved or printed this code").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Test Admin")).toBeVisible();
});

test("signing out before the code is saved asks first", async ({ page, setupUrl }) => {
  await page.goto(setupUrl);
  await page.getByRole("button", { name: "Create passkey" }).click();
  await expect(page.locator(".code")).toHaveText(/-/);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign out now?" })).toBeFocused();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(page.getByRole("heading", recoveryHeading)).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign out anyway" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("recovery code signs in and asks for a new code", async ({ page, setupUrl }) => {
  const code = await setUpAndSignOut(page, setupUrl);
  await page.getByRole("link", { name: "Use my recovery code" }).click();
  await page.getByLabel("Recovery code").fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", recoveryHeading)).toBeVisible();
});

test("the setup token leaves the address and the history", async ({ page, setupUrl }) => {
  const token = new URL(setupUrl).hash;
  expect(token.length).toBeGreaterThan(20);
  await page.goto(setupUrl);
  await expect(page.getByRole("button", { name: "Create passkey" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  const kept = await page.evaluate(() =>
    JSON.stringify([history.state, localStorage, sessionStorage]),
  );
  expect(kept).not.toContain(token.slice(1));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Open your setup link again" })).toBeVisible();
  // It has not been used up.
  await page.goto("about:blank");
  await page.goto(setupUrl);
  await expect(page.getByRole("heading", { name: "Welcome, Test Admin" })).toBeVisible();
});

test("cancelling the passkey prompt goes quietly back to the button", async ({
  page,
  setupUrl,
}) => {
  await page.addInitScript(() => {
    navigator.credentials.create = () =>
      Promise.reject(new DOMException("cancelled", "NotAllowedError"));
  });
  await page.goto(setupUrl);
  const button = page.getByRole("button", { name: "Create passkey" });
  const asked = page.waitForResponse("**/api/setup/options");
  await button.click();
  await asked;
  await expect(button).not.toHaveAttribute("aria-disabled");
  await expect(button).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("signing in returns to the page asked for, and never leaves the site", async ({
  page,
  setupUrl,
  stack,
}) => {
  const code = await setUpAndSignOut(page, setupUrl);
  await page.goto("/settings/passkeys");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Passkeys", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();

  await page.goto(`${stack.origin}//evil.example/x`);
  await page.getByRole("link", { name: "Use my recovery code" }).click();
  await page.getByLabel("Recovery code").fill(code.toLowerCase().replaceAll("-", " "));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", recoveryHeading)).toBeVisible();
  expect(new URL(page.url()).origin).toBe(stack.origin);
});

test("a second passkey can be added, and the first removed", async ({
  page,
  setupUrl,
  newDevice,
}) => {
  await setUp(page, setupUrl);
  await page.getByRole("link", { name: "Add a second passkey" }).click();
  await expect(page.getByText("only passkey")).toBeVisible();
  // The first device refuses a second passkey for the same person.
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByRole("alert")).toContainText("already has a passkey");

  await newDevice();
  await page.getByLabel("Name for the new passkey").fill("Tablet");
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByText("Tablet was added.")).toBeVisible();
  await page
    .getByRole("button", { name: /^Remove / })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page
    .getByRole("button", { name: /^Remove / })
    .first()
    .click();
  await dialog.getByRole("button", { name: "Remove passkey" }).click();
  await expect(page.getByText("was removed.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: "Tablet" })).toBeVisible();
  await expect(page.getByText("only passkey")).toBeVisible();
});

test("a setup link for someone who has passkeys mentions the lost device", async ({
  page,
  setupUrl,
  newDevice,
  stack,
}) => {
  await setUp(page, setupUrl);
  await newDevice();
  await setUp(page, await stack.setupLink());
  await expect(page.getByText("If you lost a device")).toBeVisible();
  // Said until the person has looked at their passkeys.
  await page.getByRole("link", { name: "Go to passkeys" }).click();
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(2);
  await page.getByRole("link", { name: "Write" }).click();
  await expect(page.getByRole("heading", { name: "Outline" })).toBeVisible();
  await expect(page.getByText("If you lost a device")).toBeHidden();
});

test("the printed page is black on white, with only what is needed", async ({
  page,
  setupUrl,
  stack,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("clc.viewing.last", '{"scheme":"dark","followDevice":false}');
  });
  await page.goto(setupUrl);
  await page.getByRole("button", { name: "Create passkey" }).click();
  await expect(page.locator(".code")).toHaveText(/-/);
  const code = (await page.locator(".code").textContent()) ?? "";
  await page.evaluate(() => {
    document.documentElement.dataset.scheme = "dark";
  });
  await page.emulateMedia({ media: "print" });
  const printed = (await page.locator("body").innerText()).split("\n").filter(Boolean);
  expect(printed).toHaveLength(3);
  expect(printed[0]).toBe(code);
  expect(printed[1]).toBe(stack.origin);
  expect(printed[2]?.match(/\./g)).toHaveLength(2);
  const colors = await page
    .locator(".print-sheet")
    .evaluate((sheet) => [
      ...[...sheet.children].map((line) => getComputedStyle(line).color),
      getComputedStyle(document.body).backgroundColor,
    ]);
  expect([...new Set(colors)]).toEqual(["rgb(0, 0, 0)", "rgb(255, 255, 255)"]);
});
