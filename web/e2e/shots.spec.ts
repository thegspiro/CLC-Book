import { axeViolations, expect, overflow, setUp, test } from "./fixtures";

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
      await heading("Welcome");

      // Signed in, each person's scheme being their own
      await page.goto("/settings");
      const names = { light: "Light", dark: "Dark", contrast: "High contrast" };
      await page
        .getByRole("radio", { name: names[scheme as keyof typeof names], exact: true })
        .check();
      await shot("settings-viewing");
      await page.goto("/");
      await heading("Welcome");
      await shot("home-one-passkey");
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
      await page.goto("/");
      await heading("Welcome");
      await shot("home");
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
      await page.goto("/");
      await expect(page.getByRole("region", { name: "Backups need attention" })).toBeVisible();
      await shot("home-backups-warning");
      await page.unroute("**/api/backups/status");
      await page.goto("/");
      await heading("Welcome");
      await page.route("**/api/auth/sign-out", (route) => route.abort());
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.getByRole("alert")).toBeVisible();
      await shot("sign-out-failed");
      await page.unroute("**/api/auth/sign-out");
      await page.goto("/nowhere");
      await heading("There is no page here");
      await shot("not-found");

      // Signed out
      await page.getByRole("button", { name: "Sign out" }).click();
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
      await heading("Welcome");
      await shot("home-after-recovery");
      await page.route("**/api/me", (route) =>
        route.fulfill({ status: 503, json: { error: "unavailable" } }),
      );
      await page.goto("/");
      await heading("The book cannot be reached");
      await shot("problem");
      await page.route("**/api/site", (route) =>
        route.fulfill({ json: { public_origin: "https://book.example.org" } }),
      );
      await page.goto("/");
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
  await page.goto("/");
  await expect(page.getByText("Opening the book")).toBeVisible();
  await page.screenshot({ path: `${folder}/91-waiting-light-390.png` });
});
