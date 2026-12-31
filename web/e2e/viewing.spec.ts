import { writeBook, writtenBook } from "./books";
import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, setUpAndSignOut, test } from "./fixtures";
import { pressSignOut } from "./screen";

const schemes = ["Light", "Dark", "High contrast"] as const;

async function openAt(page: Page, path: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const width of [390, 820, 1280])
  test(`no sideways scrolling at ${width}`, async ({ page, setupUrl }) => {
    await setUp(page, setupUrl);
    for (const scheme of schemes) {
      await page.goto("/settings");
      await page.getByRole("radio", { name: scheme }).check();
      for (const path of [
        "/outline",
        "/settings",
        "/settings/passkeys",
        "/settings/recovery-code",
      ]) {
        await openAt(page, path, width);
        expect(await overflow(page)).toBe(0);
        expect(await axeViolations(page)).toEqual([]);
      }
    }
  });

for (const width of [390, 820, 1280])
  test(`no sideways scrolling before signing in at ${width}`, async ({ page, setupUrl }) => {
    const check = async () => {
      expect(await overflow(page)).toBe(0);
      expect(await axeViolations(page)).toEqual([]);
    };
    await openAt(page, setupUrl, width);
    await page.getByRole("button", { name: "Create passkey" }).waitFor();
    await check();
    await page.getByRole("button", { name: "Create passkey" }).click();
    await expect(page.locator(".code")).toHaveText(/-/);
    await check();
    await page.getByLabel("I have saved or printed this code").check();
    await page.getByRole("button", { name: "Continue" }).click();
    // The screen before it has a "Sign out" too, which only asks.
    await page.getByRole("heading", { name: "Outline", exact: true }).waitFor();
    await pressSignOut(page);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await check();
    await page.getByRole("link", { name: "Use my recovery code" }).click();
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await check();
  });

for (const width of [390, 820])
  test(`everything to press is at least 44 pixels high at ${width}`, async ({
    page,
    setupUrl,
    stack,
  }) => {
    const check = async (heading: string) => {
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      const small = await page
        .locator("a:visible, button:visible, label:has(input:visible), input:not([type]):visible")
        .evaluateAll((all) =>
          all
            .filter((e) => e.getBoundingClientRect().height < 44)
            .map((e) => `${e.textContent} ${e.getBoundingClientRect().height}`),
        );
      expect(small, heading).toEqual([]);
    };
    await openAt(page, "/setup", width);
    await check("Open your setup link again");
    await page.goto("about:blank");
    await openAt(page, "/setup#not-a-token", width);
    await check("This setup link no longer works");
    await page.goto("about:blank");
    await openAt(page, setupUrl, width);
    await check("Welcome, Test Admin");
    await page.getByRole("button", { name: "Create passkey" }).click();
    await expect(page.locator(".code")).toBeVisible();
    await check("Print your recovery code");
    await page.getByLabel("I have saved or printed this code").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await check("Outline");
    for (const [path, heading] of [
      ["/settings", "Viewing"],
      ["/settings/passkeys", "Passkeys"],
      ["/settings/recovery-code", "Recovery code"],
      ["/nowhere", "There is no page here"],
    ] as const) {
      await openAt(page, path, width);
      await check(heading);
    }
    await pressSignOut(page);
    await check("Sign in");
    await page.getByRole("link", { name: "Use my recovery code" }).click();
    await check("Use your recovery code");
    await page.route("**/api/me", (route) =>
      route.fulfill({ status: 503, json: { error: "unavailable" } }),
    );
    await openAt(page, "/", width);
    await check("The book cannot be reached");
    await page.route("**/api/site", (route) =>
      route.fulfill({ json: { public_origin: "https://book.example.org" } }),
    );
    await openAt(page, stack.origin, width);
    await check("This is not the book’s address");
  });

for (const width of [390, 1280])
  test(`the Tab key goes through the bar as the eye does at ${width}`, async ({
    page,
    setupUrl,
  }) => {
    await setUp(page, setupUrl);
    await openAt(page, "/settings", width);
    const places = await page
      .locator(".bar a:visible, .bar button:visible")
      .evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((r) => [r.top, r.left]));
    const sorted = places.toSorted(([a = 0, b = 0], [c = 0, d = 0]) => a - c || b - d);
    // Write, Sources, People, Photos, Export, Sharing, Settings, and the way out. A phone has the
    // last three in a list behind one button.
    expect(places).toHaveLength(width < 768 ? 6 : 8);
    expect(places).toEqual(sorted);
  });

test("the bar is one line between a phone and a desk, with nothing of it cut off", async ({
  page,
  setupUrl,
  stack,
}) => {
  test.setTimeout(60_000);
  await setUp(page, setupUrl);
  await writeBook(stack.database, writtenBook);
  // As narrow as if every font were a little wider: on another computer they are.
  await page.addInitScript(() => {
    addEventListener("resize", () => {
      const bar = document.querySelector<HTMLElement>(".bar");
      const isBroad = innerWidth >= 768;
      if (bar) bar.style.setProperty("margin-inline-end", isBroad ? "30px" : "0");
    });
  });
  const isWhole = async (what: string) => {
    const bar = await page.locator(".bar").boundingBox();
    expect(bar?.height, what).toBeLessThan(64);
    const out = await page.locator(".bar :is(a, button, .save-state)").evaluateAll((all) => {
      const edge = document.querySelector(".bar")?.getBoundingClientRect().right ?? 0;
      return all
        .map((one) => ({ name: one.textContent, box: one.getBoundingClientRect() }))
        .filter(({ box }) => box.top < 0 || box.bottom > 62 || box.right > edge)
        .map(({ name }) => name);
    });
    expect(out, what).toEqual([]);
    const lines = await page
      .locator(".bar .button")
      .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
    for (const height of lines) expect(height, what).toBeLessThan(46);
  };
  for (const path of ["/settings", "/write/3"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    // Somebody may have a longer name than the one here.
    await page.locator(".account-name").evaluate((name) => {
      name.textContent = "Margaret Annabelle Worthington";
    });
    for (const width of [576, 640, 768, 820, 960, 980, 1024, 1088, 1152, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(100);
      await isWhole(`${path} at ${width}`);
    }
  }
  // The longest that it says of saving.
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 503, json: { error: "unavailable" } }),
  );
  await page.getByRole("textbox", { name: /^Text of/ }).click();
  await page.keyboard.type("Mud ");
  await expect(page.getByText("Not saved yet: the server is not ready")).toBeVisible();
  const isWholeAtEach = async (what: string) => {
    for (let width = 768; width <= 1280; width += 16) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(50);
      await isWhole(`${what} at ${width}`);
    }
  };
  await isWholeAtEach("not saved");
  await page.unroute("**/api/**");
  await page.context().clearCookies();
  await page.keyboard.type("Mud ");
  await expect(page.locator(".bar").getByText("Sign in to save")).toBeVisible();
  await isWholeAtEach("signed out");
});

test("the bar has the form of a phone as soon as the window is that narrow", async ({
  page,
  setupUrl,
  stack,
}) => {
  // The page itself learns the width only a moment later than its styles. Here it never does.
  await page.addInitScript(() => {
    const first = new Map<string, boolean>();
    const real = matchMedia;
    window.matchMedia = (query) => {
      const list = real(query);
      if (!first.has(query)) first.set(query, list.matches);
      Object.defineProperty(list, "matches", { value: first.get(query) });
      return list;
    };
  });
  await setUp(page, setupUrl);
  await writeBook(stack.database, writtenBook);
  await openAt(page, "/write/3", 1280);
  await page.setViewportSize({ width: 390, height: 844 });
  const over = await page.locator(".bar").evaluate((bar) => bar.scrollWidth - bar.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
});

test("the bar of a phone is one line, with the account in a list behind a button", async ({
  page,
  setupUrl,
}) => {
  await setUp(page, setupUrl);
  for (const width of [390, 360])
    for (const path of ["/outline", "/sources", "/people", "/photos", "/export", "/settings"]) {
      await openAt(page, path, width);
      const bar = await page.locator(".bar").boundingBox();
      expect(bar?.height, `${path} at ${width}`).toBeLessThan(64);
    }
  for (const width of [390, 320]) {
    await openAt(page, "/settings", width);
    await page.getByRole("button", { name: "Account" }).click();
    await expect(page.getByRole("menuitem", { name: /Signed in as Test Admin/ })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Account" })).toBeFocused();
  }
  await pressSignOut(page);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("text in the settings keeps to a width that can be read", async ({ page, setupUrl }) => {
  await setUp(page, setupUrl);
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const path of ["/settings", "/settings/passkeys", "/settings/recovery-code"]) {
    await page.goto(path);
    const text = page.locator(".section > p").first();
    await expect(text).toHaveCSS("max-width", "672px");
  }
});

test("the chosen scheme is there before the app starts, also when signed out", async ({
  page,
  setupUrl,
}) => {
  await setUp(page, setupUrl);
  await page.goto("/settings");
  await page.getByRole("radio", { name: "Dark" }).check();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  // With the app itself held back, only the script in the page can have done it.
  await page.route("**/*.js", (route) => route.abort());
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.headers()["content-security-policy"]).toContain("script-src 'self' 'sha256-");
  await expect(page.locator("html")).toHaveAttribute("data-scheme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(32, 34, 38)");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#202226");
});

test("follows the device between light and dark", async ({ page, setupUrl }) => {
  await setUp(page, setupUrl);
  await page.goto("/settings");
  await page.getByRole("checkbox", { name: /my device/ }).check();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();
  // Choosing the one already checked keeps it, here with the space bar.
  const follow = page.getByRole("checkbox", { name: /my device/ });
  await page.getByRole("radio", { name: "Light" }).focus();
  await page.keyboard.press("Space");
  await expect(follow).not.toBeChecked();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();
  // And by a click.
  await follow.check();
  await page.getByRole("radio", { name: "Dark" }).click();
  await expect(follow).not.toBeChecked();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
});

test("nothing moves while pages load", async ({ page, setupUrl }) => {
  await setUpAndSignOut(page, setupUrl);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Test Admin")).toBeVisible();
  await page.route("**/api/passkeys", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  for (const path of ["/outline", "/settings", "/settings/passkeys"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    if (path.endsWith("passkeys")) await expect(page.getByText("only passkey")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const shift = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let sum = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries())
              sum += (entry as PerformanceEntry & { value: number }).value;
          }).observe({ type: "layout-shift", buffered: true });
          setTimeout(() => {
            resolve(sum);
          }, 200);
        }),
    );
    expect(shift, path).toBeLessThan(0.001);
  }
});
