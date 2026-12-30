import { block, footnote, heading, line, said, words } from "../src/writing/sampleText";
import { smallBook, writeBook, writtenBook } from "./books";
import type { Page } from "@playwright/test";
import { axeViolations, expect, overflow, setUp, test } from "./fixtures";
import { addPeople } from "./people";
import { isPhone, pressSignOut } from "./screen";
import { addSources, mixedSources } from "./sources";

const sizes = [
  [390, 844],
  [820, 1180],
  [1280, 800],
] as const;

/** In every scheme, last in the light one, as it is now. With SHOTS_DIR it is also there to look at. */
const looking = (page: Page, width: number, about = "") => {
  let number = 0;
  return async (name: string) => {
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    number += 1;
    const chosen = await page.evaluate(() => document.documentElement.dataset.scheme);
    for (const scheme of ["dark", "contrast", chosen]) {
      await page.evaluate((one) => (document.documentElement.dataset.scheme = one), scheme);
      expect(await axeViolations(page), `${name}, ${scheme}`).toEqual([]);
      if (process.env.SHOTS_DIR)
        await page.screenshot({
          path: `${process.env.SHOTS_DIR}/${about}${String(number).padStart(2, "0")}-${name}-${scheme}-${width}.png`,
          fullPage: !(await page.getByRole("dialog").isVisible()),
        });
    }
  };
};

for (const [width, height] of sizes)
  test(`people and places from the first to two that are one, at ${width}`, async ({
    page,
    setupUrl,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const dialog = page.getByRole("dialog");
    const isSaved = () => expect(page.getByText("All changes saved")).toBeVisible();
    const isFine = looking(page, width);

    await page.getByRole("link", { name: "People and places" }).click();
    await expect(page.getByText(/This is the list of the people and places/)).toBeVisible();
    const bar = await page.locator(".bar").boundingBox();
    expect(bar?.height).toBeLessThan(64);
    await isFine("empty");
    await page.getByRole("link", { name: "Add a person, place, or thing" }).click();
    await button("Save").click();
    await expect(page.getByLabel("Name", { exact: true })).toBeFocused();
    await isFine("no-name");
    await page.keyboard.type("Thomas van Avery");
    await isFine("turn");
    await button("Write it as “van Avery, Thomas”").click();
    await page.getByLabel("Other name").fill("Tom");
    await button("Add another name").click();
    await page.keyboard.type("Brother Avery");
    await page.getByRole("group", { name: "Other name 2 of 2" }).getByRole("checkbox").check();
    await page.getByLabel("Private notes").fill("Ask Ruth about him.");
    await isFine("typed");
    await button("Save").click();
    await isSaved();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("van Avery, Thomas");

    // Found the way it is said, and without the accent.
    await addPeople(page);
    await page.getByRole("link", { name: "All people and places" }).click();
    await expect(page.getByText("8 in the list")).toBeVisible();
    await isFine("list");
    await page.getByRole("searchbox").fill("zoe simek");
    await expect(page.getByText("1 of 8 in the list")).toBeVisible();
    await page.getByRole("searchbox").fill("thomas avery");
    await expect(page.getByText("2 of 8 in the list")).toBeVisible();
    await page.getByRole("link", { name: "Avery, Thomas", exact: true }).click();

    // A reload with something that is not saved, and an earlier version.
    const name = page.getByLabel("Name", { exact: true });
    await name.fill("Avery, Thomas B.");
    await expect(page.getByText("Not saved yet")).toBeVisible();
    await page.reload();
    await expect(name).toHaveValue("Avery, Thomas B.");
    await isFine("not-saved");
    await button("Save").click();
    await isSaved();
    await button("Earlier versions").click();
    await expect(button(/^Put back/)).toBeVisible();
    await isFine("versions");

    // Twice in the list.
    await button("Merge with another").click();
    await expect(page.getByLabel("Find the other one")).toBeFocused();
    await page.keyboard.type("avery");
    await isFine("find");
    await dialog.getByRole("button", { name: /^Avery, T\. B\./ }).click();
    // Not on a button, so that a key held too long merges nothing.
    await expect(dialog.getByRole("heading", { name: "Merge these two?" })).toBeFocused();
    await isFine("side-by-side");
    const sides = dialog.getByRole("region");
    const [one, other] = [await sides.nth(0).boundingBox(), await sides.nth(1).boundingBox()];
    if (one === null || other === null) throw new Error("not to be seen");
    if (isPhone(page)) expect(other.y).toBeGreaterThan(one.y);
    else expect(other.y).toBe(one.y);
    await button("The other way around").click();
    await dialog.getByRole("button", { name: "Merge", exact: true }).click();
    await expect(page.getByText("“Avery, Thomas B.” is merged into this one now.")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Avery, T. B.");
    await expect(page.getByLabel("Private notes")).toHaveValue(/^On the list of 1951\.\n\nAvery,/);
    await isFine("merged");
    await page.getByRole("link", { name: "Avery, Thomas B." }).click();
    await expect(page.getByText(/^This was merged into/)).toBeVisible();
    await isFine("goes");
    await button("Take apart again").click();
    await expect(page.getByText(/^This is in the list again/)).toBeVisible();
    await isFine("apart");

    await page.locator(".source-head").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("“Avery, Thomas B.” was removed.")).toBeVisible();
    await button("Removed").click();
    await isFine("removed");
    await button("Undo").click();
    await expect(page.getByRole("link", { name: "Avery, Thomas B." })).toBeFocused();
  });

for (const [width, height] of sizes)
  test(`what is known of a person, with its source, at ${width}`, async ({ page, setupUrl }) => {
    test.setTimeout(90_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const [id] = await addPeople(page);
    await addSources(page, mixedSources);
    await page.goto(`/people/${id}`);
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const group = (name: string) => page.getByRole("group", { name });
    const isFine = looking(page, width, "facts-");
    await expect(page.getByLabel("Biography")).toHaveValue("");
    await isFine("empty");
    await button("Born").click();
    await expect(group("Born").getByLabel("Date")).toBeFocused();
    await page.keyboard.type("5/3/1901");
    await group("Born")
      .getByLabel("Where, and what else is known")
      .fill("Springfield, by the mill");
    await button("Role").click();
    await expect(group("Role").getByLabel("What the role was")).toBeFocused();
    await page.keyboard.type("Miller");
    await group("Role").getByLabel("From").fill("about 1950");
    await group("Role").getByLabel("To").fill("the year of the flood");
    await button("Name its source for Born").click();
    await expect(page.getByLabel("Find a source")).toBeFocused();
    await isFine("which-source");
    await page.keyboard.type("rivers");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(group("Born").getByLabel("Pages")).toBeFocused();
    await page.keyboard.type("12–14");
    await page
      .getByLabel("Biography")
      .fill("Born near the river, or so his sister wrote.\n\nHe kept the mill for ten years.");
    await isFine("typed");
    await button("Save").click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    await page.reload();
    await expect(group("Born").getByLabel("Date")).toHaveValue("May 3, 1901");
    await button("Remove Role").click();
    await page.getByLabel("Biography").fill("Another one.");
    await button("Save").click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    await button("Earlier versions").click();
    await expect(page.getByText(/Role: about 1950 to the year of the flood, Miller/)).toBeVisible();
    await isFine("earlier");
    await button("Merge with another").click();
    await page.keyboard.type("avery");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^Avery, T\. B\./ })
      .click();
    await isFine("side-by-side");
    await button("Cancel").click();
    await group("Born")
      .getByRole("link", { name: /^Rivers, Roads/ })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Rivers, Roads/);
  });

const tagged = (text: string, id: string, subject_id: number, listed = true) => ({
  ...{ type: "text", text },
  marks: [{ type: "tag", attrs: { id: id.padEnd(12, "0"), subject_id, sub: "", listed } }],
});

for (const [width, height] of sizes)
  test(`the family of a person, and where the book names them, at ${width}`, async ({
    page,
    setupUrl,
    stack,
  }) => {
    test.setTimeout(90_000);
    await setUp(page, setupUrl);
    await page.setViewportSize({ width, height });
    const [thomas = 0, , zoe = 0] = await addPeople(page);
    const long = "Then Thomas Avery came with the piano. ".repeat(12).trim();
    const text = block(
      "doc",
      heading(1, "The first gathering", "gathering"),
      line(tagged("Tom", "tom", thomas), words(" tuned the piano.")),
      line(tagged(long, "long", thomas)),
      line(
        words("The end."),
        footnote("fn", said(words("So says "), tagged("Tom", "note", thomas, false))),
      ),
    );
    await writeBook(
      stack.database,
      smallBook.map((piece) => (piece.id === 3 ? { ...piece, text, words: 40 } : piece)),
    );
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const dialog = page.getByRole("dialog");
    const family = page.getByRole("region", { name: "Family" });
    const places = page.getByRole("region", { name: "Where the book names them" });
    const isFine = looking(page, width, "family-");
    await page.goto(`/people/${zoe}`);
    await expect(places.getByText("No place is tagged with them yet.")).toBeVisible();
    await isFine("empty");

    await page.goto(`/people/${thomas}`);
    await expect(places.getByText(/^3 places in 1 text\. 1 of them/)).toBeVisible();
    await button(/^Parent$/).click();
    await expect(page.getByLabel("Find a person")).toBeFocused();
    await isFine("find");
    await page.keyboard.type("Joan van Avery");
    await button("New person").click();
    await expect(dialog.getByLabel("Name")).toHaveValue("van Avery, Joan");
    await isFine("make");
    await page.keyboard.press("Enter");
    await expect(family.getByRole("listitem")).toHaveText(/^Child of van Avery, Joan/);
    await button("Someone else").click();
    await expect(page.getByLabel("What Thomas Avery is to them")).toBeFocused();
    await page.keyboard.type("godfather of");
    await isFine("other");
    await page.getByLabel("Find a person").fill("zoe");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(family.getByRole("listitem")).toHaveCount(2);

    await button("Merge with another").click();
    await dialog.getByRole("button", { name: /^Springfield/ }).click();
    await button("The other way around").click();
    await expect(dialog.getByText(/is a place, and would then have a family\.$/)).toBeVisible();
    await isFine("merge");
    await button("Cancel").click();

    // From the other side, where nobody is made a parent of their own parent.
    await family.getByRole("link", { name: "van Avery, Joan" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("van Avery, Joan");
    await expect(family.getByRole("listitem")).toHaveText(/^Parent of Avery, Thomas/);
    await button(/^Parent$/).click();
    await page.keyboard.type("thomas av");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("a parent of their own parent");
    await isFine("refused");
    await button("Cancel").click();
    await page.locator(".source-head").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByText("“van Avery, Joan” was removed.")).toBeVisible();

    await page.goto(`/people/${thomas}`);
    await expect(family.getByText("removed", { exact: true })).toBeVisible();
    await button("Take off Godfather of Šimek, Zoë").click();
    await expect(button("Undo")).toBeFocused();
    await isFine("family");
    await button("Undo").click();
    await expect(family.getByRole("listitem")).toHaveCount(2);
    await expect(button(/^Parent$/)).toBeFocused();

    await expect(places.getByRole("link", { name: /^Then Thomas .* …$/ })).toBeVisible();

    // Into the text, also to a tag in a footnote.
    await expect(places.getByText("in a footnote, passing mention")).toBeVisible();
    await places.getByRole("link", { name: "Tom" }).last().click();
    await expect(page).toHaveURL(/\/write\/3/);
    await expect(page.getByRole("textbox", { name: /^Text of/ })).toBeVisible();
    // Narrower, the details are behind a button.
    if (width >= 1280)
      await expect(page.getByRole("region", { name: "Details" })).toContainText("Avery, Thomas");
  });

test("two windows on one record, and signing out with something that is not saved", async ({
  page,
  setupUrl,
  passkeys,
}) => {
  await setUp(page, setupUrl);
  const [id] = await addPeople(page);
  await page.goto(`/people/${id}`);
  const other = await page.context().newPage();
  await other.goto(`/people/${id}`);
  await page.getByLabel("Name", { exact: true }).fill("Mine");
  await other.getByLabel("Private notes").fill("Theirs");
  await other.getByRole("button", { name: "Save" }).click();
  await expect(other.getByText("All changes saved")).toBeVisible();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toContainText("The other: Theirs");
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Take the other" }).click();
  await expect(page.getByLabel("Private notes")).toHaveValue("Theirs");
  await page.getByRole("button", { name: "Bring mine back" }).click();
  await pressSignOut(page);
  await expect(page.getByRole("dialog")).toContainText("What you typed under People and places");
  await page.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  if (!passkeys) return; // WebKit has none to sign in with here
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("link", { name: "People and places" })).toBeVisible();
  await page.goto(`/people/${id}`);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Mine");
});

test("on a phone the way there is in the chapters beside the text too", async ({
  page,
  setupUrl,
  stack,
}) => {
  await setUp(page, setupUrl);
  await writeBook(stack.database, writtenBook);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/write/3");
  await page.getByRole("button", { name: "Chapters", exact: true }).click();
  expect(await axeViolations(page)).toEqual([]);
  if (process.env.SHOTS_DIR)
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/99-chapters-390.png` });
  await page.getByRole("dialog").getByRole("link", { name: "People and places" }).click();
  await expect(page.getByRole("heading", { name: "People and places" })).toBeVisible();
});
