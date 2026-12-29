import { readFile } from "node:fs/promises";
import { writeBook } from "./books";
import { axeViolations, expect, setUp, test } from "./fixtures";

/** The book as an app of its own on a phone, tablet, or computer. */

test("the browser finds nothing that keeps the book from being installed", async ({
  playwright,
  launchOptions,
  stack,
}) => {
  // With a profile of its own: a private window, as the other tests have, can install nothing.
  const browser = await playwright.chromium.launchPersistentContext("", launchOptions);
  try {
    const page = await browser.newPage();
    await page.goto(stack.origin);
    const cdp = await browser.newCDPSession(page);
    const { url, errors, data } = await cdp.send("Page.getAppManifest");
    expect(errors).toEqual([]);
    expect(url).toBe(`${stack.origin}/manifest.json`);
    expect(JSON.parse(data ?? "")).toMatchObject({ name: "CLC Book", display: "standalone" });
    const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
    expect(installabilityErrors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("every icon is there, in the size that is said", async ({ page, stack }) => {
  await page.goto(stack.origin);
  const manifest = JSON.parse(
    await readFile(new URL("../dist/manifest.json", import.meta.url), "utf8"),
  ) as { icons: { src: string; sizes: string }[] };
  const apple = page.locator('link[rel="apple-touch-icon"]');
  const icons = [
    ...manifest.icons,
    { src: (await apple.getAttribute("href")) ?? "", sizes: "180x180" },
  ];
  for (const { src, sizes } of icons) {
    const size = await page.evaluate(async (from) => {
      const image = new Image();
      image.src = from;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, src);
    expect(size, src).toBe(sizes);
  }
});

test("a PDF goes to the system's sheet in the app on an iPhone", async ({
  page,
  setupUrl,
  stack,
}) => {
  // A stand-in for the iPhone, which nothing here can be. The page and the server are real.
  await page.addInitScript(() => {
    const shared: object[] = [];
    Object.assign(window, { shared });
    Object.defineProperty(navigator, "standalone", { value: true });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5 });
    navigator.share = async (what) => {
      const file = what?.files?.[0];
      if (file === undefined) throw new Error("nothing to share");
      if (
        shared.push({ name: file.name, type: file.type, start: (await file.text()).slice(0, 5) }) <
        2
      )
        throw new DOMException("", "NotAllowedError"); // it took too long
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await setUp(page, setupUrl);
  await writeBook(stack.database, [{ id: 1, kind: "chapter", title: "A rented hall", words: 8 }]);
  await page.goto("/export");
  await page.getByRole("button", { name: "Make PDF" }).click();
  const press = page.getByRole("button", { name: /^Download/ });
  await press.click({ timeout: 30_000 });
  await expect(page.getByText("Ready. Press Download again.")).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await press.click();
  await expect(page.getByText(/^Ready/)).toBeHidden();
  const file = {
    name: expect.stringMatching(/editing draft, \d{4}-\d\d-\d\d\.pdf$/) as unknown,
    ...{ type: "application/pdf", start: "%PDF-" },
  };
  expect(await page.evaluate(() => (window as unknown as { shared: object[] }).shared)).toEqual([
    file,
    file,
  ]);
});
