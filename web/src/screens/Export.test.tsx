import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../App";
import type { BookLayout, Check, Pdf } from "../exports/types";
import { forgetChoices } from "../exports/WhatToInclude";
import { emptyOutline, fakeServer, me } from "../testing";
import { sample } from "../writing/sample";
import { unsaved, unsavedOf } from "../writing/unsaved";

const site = { public_origin: "https://book.example.org" };

const layout: BookLayout = {
  ...{ look: "open", page_size: "6x9", title: "A Hall of Our Own", subtitle: "", author: "" },
  ...{ looks: ["open", "old_style", "modern"], page_sizes: ["6x9", "5.5x8.5", "7x10"] },
};
const pdf = (id: number, more: Partial<Pdf> = {}): Pdf => ({
  ...{ id, layout: "draft", state: "done", error: null, created_at: "2026-12-29T10:00:00Z" },
  ...{ by: "Test Admin", title: "", pieces: null, pages: 212, bytes: 1_200_000 },
  ...{ notices: [], may_delete: true },
  ...more,
});
const place = (piece_id: number | null, excerpt = "", heading_id: string | null = null) => ({
  ...{ piece_id, heading_id, excerpt, title: "A rented hall" },
});
const contributor = { ...me, user_key: "c", display_name: "Test Contributor", role: "contributor" };

afterEach(() => {
  vi.useRealTimers();
  unsaved.clear();
  forgetChoices();
});

function serve(given: {
  who?: object;
  pdfs?: Pdf[];
  checks?: Check[];
  routes?: Parameters<typeof fakeServer>[0];
}) {
  const now = { exports: given.pdfs ?? [], stalled: false };
  const server = fakeServer({
    "GET /me": given.who ?? me,
    "GET /outline": sample(),
    "GET /exports": () => ({ ...now }),
    "GET /exports/layout": layout,
    "POST /exports/checks": { checks: given.checks ?? [] },
    "POST /exports": () => {
      const made = pdf(9, { state: "waiting", pages: null, bytes: null });
      now.exports = [made, ...now.exports];
      return made;
    },
    ...given.routes,
  });
  return Object.assign(server, { now });
}
async function open(path = "/export", heading = "Export") {
  history.replaceState(null, "", path);
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1, name: heading });
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const region = (name: string) => within(screen.getByRole("region", { name }));
const seconds = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * 1000));
const see = (visible: boolean) => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(visible ? "visible" : "hidden");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

// --- who sees it

test("an admin finds it in the menu", async () => {
  serve({});
  await open();
  const link = screen.getByRole("link", { name: "Export" });
  expect(link.getAttribute("aria-current")).toBe("page");
  expect(document.querySelectorAll(".button-main")).toHaveLength(1);
});

test("a reviewer has neither the link nor the page", async () => {
  const { calls } = serve({ who: { ...me, role: "reviewer" } });
  await open("/export", "There is no page here");
  expect(screen.queryByRole("link", { name: "Export" })).toBeNull();
  expect(calls.some((call) => call.includes("/exports"))).toBe(false);
});

test("a contributor sees the look, and no way to change it", async () => {
  serve({ who: contributor, checks: [{ code: "no_title", count: 1, places: [] }] });
  await open();
  expect(await screen.findByText("Plain and open")).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Change/ })).toBeNull();
  const checks = region("Before you print");
  await checks.findByText(/The book has no title yet/);
  expect(checks.queryByRole("link")).toBeNull();
  expect(checks.getByText(/The person who runs the book can change it/)).toBeTruthy();
});

test("a contributor has no page for changing it", async () => {
  serve({ who: contributor });
  await open("/export/layout", "There is no page here");
});

// --- the checks

test("all is well", async () => {
  serve({});
  await open();
  expect(await region("Before you print").findByText("Nothing needs another look")).toBeTruthy();
});

test("Review goes to the only place, or opens the list of several", async () => {
  serve({
    checks: [
      {
        code: "come_back",
        count: 60,
        places: [place(11, "never asked", "findingahome"), place(12)],
      },
      { code: "nothing_written", count: 1, places: [place(12)] },
      { code: "missing_characters", count: 1, places: [place(null, "漢")] },
    ],
  });
  await open();
  const checks = region("Before you print");
  const link = await checks.findByRole("link", { name: /^Review ?1 chapter or page/ });
  expect(link.getAttribute("href")).toBe("/write/12");
  const title = checks.getByRole("link", { name: /^Review ?1 character/ });
  expect(title.getAttribute("href")).toBe("/export/layout");
  const many = checks.getByRole("button", { name: /^Review ?60 places/ });
  expect(many.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(many);
  expect(many.getAttribute("aria-expanded")).toBe("true");
  const first = checks.getByRole("link", { name: /Finding a home/ });
  expect(first.getAttribute("href")).toBe("/write/11#findingahome");
  expect(first.textContent).toContain("never asked");
  expect(checks.getByText("And 58 more")).toBeTruthy();
});

test("they follow the choice, which is kept while the page is open", async () => {
  const server = serve({});
  await open();
  await waitFor(() => {
    expect(server.bodies["POST /exports/checks"]).toEqual({ piece_ids: null });
  });
  fireEvent.click(screen.getByRole("radio", { name: "Only some chapters" }));
  expect(region("Before you print").getByText(/Choose at least one/)).toBeTruthy();
  const list = within(screen.getByRole("group", { name: "Which ones" }));
  expect(list.getAllByRole("checkbox").map((box) => box.parentElement?.textContent)).toEqual([
    ...["Preface", "1. A rented hall", "2. Breaking ground", "3. The new building", "Missions"],
  ]);
  for (const name of ["Part one: Beginnings", "Loose pieces"])
    expect(list.getByRole("group", { name })).toBeTruthy();
  fireEvent.click(list.getByRole("checkbox", { name: "Missions" }));
  fireEvent.click(list.getByRole("checkbox", { name: "1. A rented hall" }));
  await waitFor(() => {
    // As they stand in the book.
    expect(server.bodies["POST /exports/checks"]).toEqual({ piece_ids: [11, 30] });
  });
  expect(server.names["POST /exports/checks"]).toBe("a");
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("link", { name: "Export" }));
  const again = await screen.findByRole<HTMLInputElement>("checkbox", { name: "Missions" });
  expect(again.checked).toBe(true);
});

test("checks that fail say so, and can be tried again", async () => {
  const server = serve({
    routes: { "POST /exports/checks": { error: "unavailable", status: 503 } },
  });
  await open();
  const checks = region("Before you print");
  await checks.findByText(/The server is not ready/);
  server.routes["POST /exports/checks"] = { checks: [] };
  fireEvent.click(checks.getByRole("button", { name: "Try again" }));
  expect(await checks.findByText("Nothing needs another look")).toBeTruthy();
});

// --- making one

test("it is being made at once, and done without reloading", async () => {
  const server = serve({});
  await open();
  await screen.findByText(/There are none yet/);
  vi.useFakeTimers();
  fireEvent.click(button("Make PDF"));
  await seconds(0);
  expect(server.bodies["POST /exports"]).toEqual({ layout: "draft", piece_ids: null });
  expect(server.names["POST /exports"]).toBe("a");
  const list = region("Your PDFs");
  expect(list.getByText("Being made")).toBeTruthy();
  expect(list.queryByRole("link", { name: /^Download/ })).toBeNull();
  const asked = server.count("GET /exports");
  await seconds(2);
  expect(server.count("GET /exports")).toBe(asked + 1);
  server.now.exports = [pdf(9)];
  await seconds(2);
  expect(list.getByText(/212 pages, 1.2 MB/)).toBeTruthy();
  const link = list.getByRole("link", { name: /^Download/ });
  expect(link.getAttribute("href")).toBe("/api/exports/9/file");
  expect(screen.getByText(/Your PDF is ready/).getAttribute("role")).toBe("status");
  await seconds(20);
  expect(server.count("GET /exports")).toBe(asked + 2);
});

test("nothing is asked for while the page is out of sight", async () => {
  const server = serve({ pdfs: [pdf(1, { state: "running" })] });
  await open();
  await screen.findByText("Being made");
  vi.useFakeTimers();
  see(false);
  const asked = server.count("GET /exports");
  await seconds(20);
  expect(server.count("GET /exports")).toBe(asked);
  see(true);
  await seconds(0);
  expect(server.count("GET /exports")).toBe(asked + 1);
});

test("an answer from before a PDF was asked for does not take it away", async () => {
  let answer: (value: object) => void = () => undefined;
  const server = serve({});
  await open();
  await screen.findByText(/There are none yet/);
  server.routes["GET /exports"] = () => new Promise<object>((resolve) => (answer = resolve));
  see(true);
  fireEvent.click(button("Make PDF"));
  await screen.findByText("Being made");
  await act(async () => {
    answer({ exports: [], stalled: false });
    await Promise.resolve();
  });
  expect(screen.getByText("Being made")).toBeTruthy();
});

test("nothing chosen, and too many at once", async () => {
  const server = serve({
    routes: { "POST /exports": { error: "too_many_exports", status: 409 } },
  });
  await open();
  fireEvent.click(screen.getByRole("radio", { name: "Only some chapters" }));
  fireEvent.click(button("Make PDF"));
  expect((await screen.findByRole("alert")).textContent).toContain("Choose at least one");
  expect(server.count("POST /exports")).toBe(0);
  fireEvent.click(screen.getByRole("radio", { name: "The whole book" }));
  fireEvent.click(button("Make PDF"));
  expect((await screen.findByText(/Wait until one of them is done/)).textContent).toBeTruthy();
});

test("what is not saved is named first", async () => {
  const server = serve({});
  unsavedOf("a").titles.set("11", "A borrowed hall");
  await open();
  await screen.findByText(/There are none yet/);
  await screen.findByText("Nothing needs another look");
  fireEvent.click(button("Make PDF"));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/the title of “A rented hall”/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Not yet" }));
  expect(server.count("POST /exports")).toBe(0);
  fireEvent.click(button("Make PDF"));
  fireEvent.click(button("Make it without them"));
  expect(await screen.findByText("Being made")).toBeTruthy();
});

test.each([
  ["gave_up", /only some chapters/],
  ["took_too_long", /two or more parts/],
  ["typesetting_failed", /one chapter at a time/],
  ["server_error", /Make it again/],
  ["no_room", /Delete PDFs/],
  ["needs_sources", /Leave out/],
  ["pieces_gone", /make it again/],
  ["something_new", /Make it again/],
])("a failure says what to do next: %s", async (error, words) => {
  serve({ pdfs: [pdf(1, { state: "failed", error, pages: null, bytes: null })] });
  await open();
  const list = region("Your PDFs");
  expect(await list.findByText("Not made")).toBeTruthy();
  expect(list.getByText(words)).toBeTruthy();
  expect(list.queryByRole("link")).toBeNull();
});

test("only two answers in a row say that nothing makes PDFs", async () => {
  const server = serve({ pdfs: [pdf(1, { state: "waiting" })] });
  server.now.stalled = true;
  await open();
  await screen.findByText("Being made");
  vi.useFakeTimers();
  const words = /The part of the server that makes PDFs is not running/;
  expect(screen.queryByText(words)).toBeNull();
  server.now.stalled = false;
  see(false); // the timer that runs now is a real one
  see(true);
  await seconds(0);
  server.now.stalled = true;
  await seconds(2);
  expect(screen.queryByText(words)).toBeNull();
  await seconds(2);
  expect(screen.getByText(words)).toBeTruthy();
  expect(document.querySelector(".command")?.textContent).toBe("docker compose up -d");
  server.now.stalled = false;
  await seconds(2);
  expect(screen.queryByText(words)).toBeNull();
});

test("the list says what it holds, who made it, and what to look over", async () => {
  serve({
    who: contributor,
    pdfs: [
      pdf(3, { by: "Test Contributor", pieces: [{ id: 11, title: "A rented hall" }], pages: 1 }),
      pdf(2, { notices: ["check_pages"], may_delete: false }),
    ],
  });
  await open();
  const [mine, other] = await region("Your PDFs").findAllByRole("listitem");
  if (mine === undefined || other === undefined) throw new Error("two");
  expect(mine.textContent).toContain("A rented hall");
  expect(mine.textContent).toContain("1 page,");
  expect(mine.textContent).not.toContain("Test Contributor");
  expect(within(mine).getByRole("button", { name: /^Delete/ })).toBeTruthy();
  expect(other.textContent).toContain("The whole book");
  expect(other.textContent).toContain("Made by Test Admin");
  expect(other.textContent).toContain(
    "Look over the page numbers in the contents before you rely on them.",
  );
  expect(within(other).queryByRole("button", { name: /^Delete/ })).toBeNull();
});

test("Delete asks first, and one that is gone already is no problem", async () => {
  const server = serve({
    pdfs: [pdf(2), pdf(1)],
    routes: { "DELETE /exports/2": null, "DELETE /exports/1": { error: "not_found", status: 404 } },
  });
  await open();
  const list = region("Your PDFs");
  const [first] = await list.findAllByRole("button", { name: /^Delete/ });
  if (first === undefined) throw new Error("no button");
  fireEvent.click(first);
  fireEvent.click(button("Keep it"));
  expect(server.count("DELETE /exports/2")).toBe(0);
  fireEvent.click(first);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await waitFor(() => {
    expect(list.getAllByRole("listitem")).toHaveLength(1);
  });
  expect(server.names["DELETE /exports/2"]).toBe("a");
  expect(document.activeElement?.textContent).toBe("Your PDFs");
  fireEvent.click(list.getByRole("button", { name: /^Delete/ }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  expect(await screen.findByText(/There are none yet/)).toBeTruthy();
});

test("a session that has ended leads to the sign-in", async () => {
  serve({ routes: { "GET /exports": { error: "not_signed_in", status: 401 } } });
  history.replaceState(null, "", "/export");
  render(<App origin={site.public_origin} site={site} />);
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
});

test("someone else who has signed in gets their own page, and nothing is made", async () => {
  const server = serve({});
  await open();
  await screen.findByText(/There are none yet/);
  server.session.is = "c";
  server.routes["GET /me"] = contributor;
  fireEvent.click(button("Make PDF"));
  expect(await screen.findByText("Test Contributor")).toBeTruthy();
  expect(server.now.exports).toEqual([]);
});

// --- the look

const look = (name: RegExp) => screen.getByRole<HTMLInputElement>("radio", { name });

test("nothing is saved before Save, and then the look is there", async () => {
  const server = serve({
    routes: {
      "PUT /exports/layout": (body) => {
        server.routes["GET /exports/layout"] = { ...layout, ...(body as object) };
        return { ...layout, ...(body as object) };
      },
    },
  });
  await open("/export/layout", "The look of your book");
  fireEvent.change(await screen.findByLabelText("Subtitle"), {
    target: { value: "  A history\t of it " },
  });
  fireEvent.click(look(/^Old style/));
  fireEvent.click(look(/^5.5 × 8.5 inches/));
  expect(server.count("PUT /exports/layout")).toBe(0);
  fireEvent.click(button("Save"));
  await screen.findByRole("heading", { level: 1, name: "Export" });
  expect(server.bodies["PUT /exports/layout"]).toEqual({
    ...{ look: "old_style", page_size: "5.5x8.5", title: "A Hall of Our Own" },
    ...{ subtitle: "A history of it", author: "" },
  });
  expect(server.names["PUT /exports/layout"]).toBe("a");
  expect(await screen.findByText("Old style")).toBeTruthy();
  expect(screen.getByText(/The look is saved/)).toBeTruthy();
});

test("a title that is too long is said at its field", async () => {
  const server = serve({});
  await open("/export/layout", "The look of your book");
  const field = await screen.findByLabelText("Title");
  fireEvent.change(field, { target: { value: "a".repeat(301) } });
  fireEvent.click(button("Save"));
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(field);
  expect(server.count("PUT /exports/layout")).toBe(0);
});

test("each look has two pages, of the page size that is chosen", async () => {
  serve({});
  await open("/export/layout", "The look of your book");
  const first = await screen.findByAltText("The first page in Old style");
  const at = (image: HTMLElement) => new URL((image as HTMLImageElement).src);
  expect(at(first).pathname).toBe("/api/exports/pages/old_style/6x9/1");
  expect(screen.getAllByRole("img")).toHaveLength(6);
  fireEvent.click(look(/^7 × 10 inches/));
  expect(at(screen.getByAltText("The first page in Old style")).pathname).toBe(
    "/api/exports/pages/old_style/7x10/1",
  );
  expect(screen.getByText(/pages of your own book/)).toBeTruthy();
});

test("a book without enough words says that the pages are not its own", async () => {
  serve({ routes: { "GET /outline": emptyOutline } });
  await open("/export/layout", "The look of your book");
  expect(await screen.findByText(/made-up story/)).toBeTruthy();
});

test("a page that cannot be shown says why, and can be tried again", async () => {
  const server = serve({});
  server.routes["GET /exports/pages/open/6x9/2"] = { error: "not_found", status: 404 };
  server.routes["GET /exports/pages/modern/6x9/1"] = { error: "busy", status: 503 };
  await open("/export/layout", "The look of your book");
  fireEvent.error(await screen.findByAltText("The second page in Plain and open"));
  expect(await screen.findByText("There is no second page")).toBeTruthy();
  fireEvent.error(screen.getByAltText("The first page in Clean and modern"));
  expect(await screen.findByText(/The server is busy/)).toBeTruthy();
  expect(screen.queryByAltText("The first page in Clean and modern")).toBeNull();
  fireEvent.click(button(/^Try again/));
  expect(screen.getByAltText("The first page in Clean and modern")).toBeTruthy();
});

test("leaving with something that is not saved asks", async () => {
  serve({});
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  const leaves = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return !event.defaultPrevented;
  };
  expect(leaves()).toBe(true);
  fireEvent.change(screen.getByLabelText("Author"), { target: { value: "Test Author" } });
  expect(leaves()).toBe(false);
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(screen.getByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();
  fireEvent.click(button("Stay here"));
  expect(screen.getByLabelText<HTMLInputElement>("Author").value).toBe("Test Author");
  fireEvent.click(button("Sign out"));
  fireEvent.click(button("Stay here"));
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(button("Leave without saving"));
  expect(await screen.findByRole("heading", { level: 1, name: "Viewing" })).toBeTruthy();
});

test("with nothing changed it asks nothing", async () => {
  serve({});
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Viewing" })).toBeTruthy();
});
