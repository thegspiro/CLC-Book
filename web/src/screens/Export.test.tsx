import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { forgetLooks } from "../exports/lookDrafts";
import type { BookLayout, Check, Pdf } from "../exports/types";
import { forgetChoices, groupsOf } from "../exports/WhatToInclude";
import { emptyOutline, fakeServer, me } from "../testing";
import { piece, sample } from "../writing/sample";
import { typedAhead } from "../writing/typedAhead";
import { unsaved, unsavedOf } from "../writing/unsaved";

const site = { public_origin: "https://book.example.org" };

const layout: BookLayout = {
  ...{ look: "open", page_size: "6x9", title: "A Hall of Our Own", subtitle: "", author: "" },
  names_note: "Some names in this book have been changed.",
  ...{ looks: ["open", "old_style", "modern"], page_sizes: ["6x9", "5.5x8.5", "7x10"] },
};
const pdf = (id: number, more: Partial<Pdf> = {}): Pdf => ({
  ...{ id, layout: "draft", state: "done", error: null, created_at: "2026-12-29T10:00:00Z" },
  ...{ by: "Test Admin", title: "", pieces: null, only: null, pages: 212, bytes: 1_200_000 },
  ...{ names: null, notices: [], may_delete: true },
  ...more,
});
const place = (piece_id: number | null, excerpt = "", heading_id: string | null = null) => ({
  ...{ piece_id, heading_id, source_id: null, subject_id: null, excerpt, title: "A rented hall" },
});
const contributor = { ...me, user_key: "c", display_name: "Test Contributor", role: "contributor" };

/** As with words of a chapter in a browser that lets a page keep nothing. */
const words = vi.hoisted(() => ({ areAtRisk: false }));
vi.mock("../writing/useDesks", async (original) => {
  const real = await original<typeof import("../writing/useDesks")>();
  const useDesks = () => {
    const desks = real.useDesks();
    return { ...desks, isAtRisk: () => words.areAtRisk || desks.isAtRisk() };
  };
  return { ...real, useDesks };
});

afterEach(() => {
  words.areAtRisk = false;
  vi.useRealTimers();
  unsaved.clear();
  forgetChoices();
  forgetLooks();
});

function serve(given: {
  who?: object;
  pdfs?: Pdf[];
  checks?: Check[];
  hasIndex?: boolean;
  hasPhotos?: boolean;
  published?: number;
  routes?: Parameters<typeof fakeServer>[0];
}) {
  const now = { exports: given.pdfs ?? [], stalled: false };
  const server = fakeServer({
    "GET /me": given.who ?? me,
    "GET /outline": sample(),
    "GET /exports": () => ({ ...now }),
    "GET /exports/layout": layout,
    "GET /exports/everything": { bytes: 60_000, photos: 0, photo_bytes: 0, room: 9e9 },
    "POST /exports/checks": {
      ...{
        checks: given.checks ?? [],
        has_index: given.hasIndex ?? false,
        has_photos: given.hasPhotos ?? false,
      },
      published: given.published ?? 0,
    },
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

test("the way to the Word file that comes in is there for whoever may bring it in", async () => {
  serve({});
  await open();
  const name = { name: "Bring in a Word file" };
  expect(screen.getByRole("link", name).getAttribute("href")).toBe("/import");
  cleanup();
  serve({ who: contributor });
  await open();
  expect(screen.queryByRole("link", name)).toBeNull();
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

test("a source that was removed or is missing leads to the chapter of its footnote", async () => {
  serve({
    checks: [
      {
        code: "source_removed",
        count: 2,
        places: [
          { ...place(11, "Rented Rooms", "findingahome"), source_id: 7 },
          { ...place(12, "Rented Rooms"), source_id: 7 },
        ],
      },
      {
        code: "source_missing",
        count: 1,
        places: [{ ...place(11, "a piano", "findingahome"), source_id: 99 }],
      },
    ],
  });
  await open();
  const checks = region("Before you print");
  const link = await checks.findByRole("link", { name: /^Review ?1 place cites/ });
  expect(link.getAttribute("href")).toBe("/write/11#findingahome");
  fireEvent.click(checks.getByRole("button", { name: /^Review ?2 places cite/ }));
  const first = checks.getByRole("link", { name: /Finding a home/ });
  expect(first.getAttribute("href")).toBe("/write/11#findingahome");
  expect(first.textContent).toContain("Rented Rooms");
});

test("a missing character in a source that no footnote cites leads to that source", async () => {
  const rooms = { ...place(null, "漢"), source_id: 7, title: "Rented Rooms" };
  serve({
    who: contributor,
    checks: [
      { code: "missing_characters", count: 2, places: [rooms, place(null, "字")] },
      { code: "something_new", count: 1, places: [rooms] },
    ],
  });
  await open();
  const checks = region("Before you print");
  const only = await checks.findByRole("link", { name: /^Review ?1 place to look at/ });
  expect(only.getAttribute("href")).toBe("/sources/7");
  fireEvent.click(checks.getByRole("button", { name: /^Review ?2 characters/ }));
  const link = checks.getByRole("link", { name: /^Rented Rooms/ });
  expect(link.getAttribute("href")).toBe("/sources/7");
  // The other one is about the title page, which only an admin changes.
  expect(checks.getByText("The title page").closest("a")).toBeNull();
});

test("the bibliography alone has checks of its own, and stays chosen", async () => {
  const server = serve({
    routes: {
      "POST /exports/checks": (body) => ({
        checks: [
          "only" in (body as object)
            ? {
                code: "missing_characters",
                count: 1,
                places: [{ ...place(null, "漢"), source_id: 7 }],
              }
            : { code: "no_title", count: 1, places: [] },
        ],
      }),
    },
  });
  await open();
  const checks = region("Before you print");
  await checks.findByRole("link", { name: /^Review ?The book has no title/ });
  const group = within(screen.getByRole("group", { name: "What to include" }));
  expect(group.getAllByRole("radio").map((one) => one.parentElement?.textContent)).toEqual([
    ...["The whole book", "Only some chapters", "Only the bibliography"],
  ]);
  const radio = () =>
    screen.getByRole<HTMLInputElement>("radio", { name: "Only the bibliography" });
  fireEvent.click(radio());
  const link = await checks.findByRole("link", { name: /^Review ?1 character/ });
  expect(link.getAttribute("href")).toBe("/sources/7");
  expect(server.bodies["POST /exports/checks"]).toEqual({ piece_ids: null, only: "bibliography" });
  expect(screen.queryByRole("group", { name: "Which ones" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(await screen.findByRole("link", { name: "Export" }));
  await screen.findByRole("heading", { level: 1, name: "Export" });
  expect(radio().checked).toBe(true);
});

const choicesOf = (name: string) =>
  within(screen.getByRole("group", { name }))
    .getAllByRole("radio")
    .map((one) => one.parentElement?.textContent);
const radio = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name });

test("the index is offered when there is one, for a PDF only", async () => {
  const server = serve({
    hasIndex: true,
    routes: { "POST /exports": () => pdf(9, { state: "waiting", only: "index", pages: null }) },
  });
  await open();
  await screen.findByRole("radio", { name: "Only the index" });
  expect(choicesOf("What to include")).toEqual([
    ...["The whole book", "Only some chapters", "Only the bibliography", "Only the index"],
  ]);
  const about = () =>
    document.getElementById(radio("Word file").getAttribute("aria-describedby") ?? "")?.textContent;
  expect(about()).toContain("those of a PDF. Word makes the index when you open");
  fireEvent.click(radio("Only the bibliography"));
  expect(about()).not.toContain("index");
  fireEvent.click(radio("The whole book"));
  fireEvent.click(radio("Word file"));
  expect(screen.queryByRole("radio", { name: "Only the index" })).toBeNull();
  fireEvent.click(radio("Editing draft (PDF)"));
  fireEvent.click(radio("Only the index"));
  expect(choicesOf("What to make")).toEqual(["Editing draft (PDF)", "Reading copy (PDF)"]);
  await waitFor(() => {
    expect(server.bodies["POST /exports/checks"]).toEqual({ piece_ids: null, only: "index" });
  });
  fireEvent.click(button("Make PDF"));
  expect(await region("Your files").findByText("The index")).toBeTruthy();
  expect(server.bodies["POST /exports"]).toEqual({
    ...{ layout: "draft", piece_ids: null, only: "index" },
  });
});

test("a reading copy can have a photo list, once a photo is in the book", async () => {
  const server = serve({
    hasPhotos: true,
    routes: {
      "POST /exports": () => pdf(9, { ...{ layout: "reading", state: "waiting" }, pages: null }),
    },
  });
  await open();
  await screen.findByRole("radio", { name: "Only the photo list" });
  const list = () =>
    screen.queryByRole<HTMLInputElement>("checkbox", { name: "With a photo list" });
  expect(list()?.checked).toBe(false);
  fireEvent.click(radio("Reading copy (PDF)"));
  fireEvent.click(list() as HTMLElement);
  fireEvent.click(button("Make PDF"));
  expect(await region("Your files").findByText(/^Reading copy \(PDF\), /)).toBeTruthy();
  expect(server.bodies["POST /exports"]).toEqual({
    ...{ layout: "reading", piece_ids: null, photo_list: true },
  });
  // It is one, or some chapters have none, or the bibliography in Word has no pages of the book.
  for (const name of ["Only the photo list", "Only some chapters"]) {
    fireEvent.click(radio(name));
    expect(list()).toBeNull();
  }
  fireEvent.click(radio("The whole book"));
  fireEvent.click(radio("Word file"));
  fireEvent.click(radio("Only the bibliography"));
  expect(list()).toBeNull();
});

test("a Word file has the photos, and a list of them that Word makes", async () => {
  const server = serve({ hasPhotos: true });
  await open();
  const word = screen.getByRole("radio", { name: "Word file" });
  fireEvent.click(word);
  const about = () => document.getElementById(word.getAttribute("aria-describedby") ?? "");
  expect(about()?.textContent).toContain("with its photos");
  expect(about()?.textContent).not.toContain("when you open the file");
  const list = await screen.findByRole("checkbox", { name: "With a photo list" });
  fireEvent.click(list);
  expect(about()?.textContent).toContain("Word makes the photo list when you open the file");
  expect(screen.getByText(/A photo without a caption is not in it/)).toBeTruthy();
  // By itself it would have no pages.
  expect(screen.queryByRole("radio", { name: "Only the photo list" })).toBeNull();
  fireEvent.click(button("Make Word file"));
  await waitFor(() => {
    expect(server.bodies["POST /exports"]).toEqual({
      ...{ layout: "word", piece_ids: null, photo_list: true },
    });
  });
});

test("a photo without a caption leads to that photo, or to the text that has its own", async () => {
  serve({
    checks: [
      {
        code: "photo_no_caption",
        count: 2,
        places: [{ ...place(11, "", "findingahome"), photo_id: 5 }, place(11, "", "findingahome")],
      },
    ],
  });
  await open();
  const checks = region("Before you print");
  fireEvent.click(await checks.findByRole("button", { name: /^Review ?2 photos have no caption/ }));
  const links = checks.getAllByRole("link", { name: /Finding a home/ });
  expect(links.map((one) => one.getAttribute("href"))).toEqual([
    ...["/photos/5", "/write/11#findingahome"],
  ]);
});

test("once someone has a published name, a file has those unless the real ones are chosen", async () => {
  const server = serve({
    published: 1,
    routes: { "POST /exports": () => pdf(9, { state: "waiting", names: "real", pages: null }) },
  });
  await open();
  await screen.findByRole("group", { name: "Names in this file" });
  expect(choicesOf("Names in this file")).toEqual(["Published names", "Real names"]);
  expect(radio("Published names").checked).toBe(true);
  expect(server.bodies["POST /exports/checks"]).toEqual({ piece_ids: null });
  fireEvent.click(radio("Real names"));
  await waitFor(() => {
    expect(server.bodies["POST /exports/checks"]).toEqual({ piece_ids: null, names: "real" });
  });
  fireEvent.click(button("Make PDF"));
  expect(
    await region("Your files").findByText(/^Editing draft \(PDF\) with real names, /),
  ).toBeTruthy();
  expect(server.bodies["POST /exports"]).toEqual({
    ...{ layout: "draft", piece_ids: null, names: "real" },
  });
});

test("without a published name there is nothing to choose", async () => {
  const server = serve({ pdfs: [pdf(1)] });
  await open();
  await region("Before you print").findByText("Nothing needs another look");
  expect(screen.queryByRole("group", { name: "Names in this file" })).toBeNull();
  expect(region("Your files").getByText(/^Editing draft \(PDF\), /)).toBeTruthy();
  fireEvent.click(button("Make PDF"));
  await waitFor(() => {
    expect(server.bodies["POST /exports"]).toEqual({ layout: "draft", piece_ids: null });
  });
});

test("a real name that is left leads to where it can be settled", async () => {
  const about = { subject_id: 5, title: "Avery, Thomas" };
  const at = { ...place(11, "Then Tom left", "findingahome"), subject_id: 5 };
  serve({
    published: 1,
    checks: [
      { code: "name_untagged", count: 2, places: [at, { ...at, piece_id: 12 }] },
      { code: "name_out_of_reach", count: 1, places: [at] },
      { code: "stand_in_missing", count: 1, places: [at] },
      { code: "source_names_person", count: 1, places: [{ ...place(null), source_id: 7 }] },
      { code: "relative_unchanged", count: 1, places: [{ ...place(null), ...about }] },
    ],
  });
  await open();
  const checks = region("Before you print");
  const to = (name: RegExp) => checks.getByRole("link", { name }).getAttribute("href");
  fireEvent.click(await checks.findByRole("button", { name: /^Review ?2 real names have no tag/ }));
  expect(to(/Finding a home/)).toBe("/people/mentions?of=5");
  expect(to(/^Review ?1 real name is where/)).toBe("/write/11#findingahome");
  expect(to(/^Review ?1 place has another name/)).toBe("/people/5");
  expect(to(/^Review ?1 source names/)).toBe("/sources/7");
  expect(to(/^Review ?1 relative/)).toBe("/people/5");
});

test("a book with nothing tagged offers no index, and says why if it went meanwhile", async () => {
  const server = serve({
    hasIndex: true,
    routes: { "POST /exports": { error: "no_index", status: 409 } },
  });
  await open();
  fireEvent.click(await screen.findByRole("radio", { name: "Only the index" }));
  server.routes["POST /exports/checks"] = {
    checks: [],
    has_index: false,
    has_photos: false,
    published: 0,
  };
  fireEvent.click(button("Make PDF"));
  expect((await screen.findByRole("alert")).textContent).toContain("There is no index yet.");
  expect(radio("Only the index").checked).toBe(true);
  fireEvent.click(radio("The whole book"));
  await waitFor(() => {
    expect(screen.queryByRole("radio", { name: "Only the index" })).toBeNull();
  });
  expect(
    document.getElementById(radio("Word file").getAttribute("aria-describedby") ?? "")?.textContent,
  ).not.toContain("index");
});

test("what the index leaves out leads to its places, for a Word file too", async () => {
  const removed = { ...place(11, "Avery, Thomas", "findingahome"), subject_id: 5 };
  const named = { ...place(null, "漢"), subject_id: 6, title: "Lunde, 漢" };
  serve({
    checks: [
      { code: "subject_removed", count: 1, places: [removed] },
      { code: "missing_characters", count: 1, places: [named] },
    ],
  });
  await open();
  const checks = region("Before you print");
  const review = await checks.findByRole("link", { name: /^Review ?1 tag is for/ });
  expect(review.getAttribute("href")).toBe("/write/11#findingahome");
  const character = checks.getByRole("link", { name: /^Review ?1 character/ });
  expect(character.getAttribute("href")).toBe("/people/6");
  fireEvent.click(radio("Word file"));
  expect(checks.queryByRole("link", { name: /^Review ?1 character/ })).toBeNull();
  expect(checks.getByRole("link", { name: /^Review ?1 tag is for/ })).toBeTruthy();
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
  const list = region("Your files");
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

test("the bibliography alone is made, and is called that in the list", async () => {
  const server = serve({
    routes: {
      "POST /exports": () => pdf(9, { state: "waiting", only: "bibliography", pages: null }),
    },
  });
  await open();
  await screen.findByText(/There are none yet/);
  fireEvent.click(screen.getByRole("radio", { name: "Only the bibliography" }));
  fireEvent.click(button("Make PDF"));
  const list = region("Your files");
  expect(await list.findByText("The bibliography")).toBeTruthy();
  expect(list.queryByText("The whole book")).toBeNull();
  expect(server.bodies["POST /exports"]).toEqual({
    ...{ layout: "draft", piece_ids: null, only: "bibliography" },
  });
});

test("a Word file is asked for, and called that everywhere", async () => {
  const word = { layout: "word", pages: null } as const;
  const server = serve({
    routes: { "POST /exports": () => pdf(9, { ...word, state: "waiting", bytes: null }) },
  });
  await open();
  await screen.findByText(/There are none yet/);
  const choice = screen.getByRole("radio", { name: "Word file" });
  expect(screen.getByRole("radio", { name: "Editing draft (PDF)" })).toHaveProperty(
    ...["checked", true],
  );
  const about = document.getElementById(choice.getAttribute("aria-describedby") ?? "");
  expect(about?.textContent).toMatch(/^A copy .* page numbers can differ/);
  fireEvent.click(choice);
  expect(screen.queryByRole("button", { name: "Make PDF" })).toBeNull();
  vi.useFakeTimers();
  fireEvent.click(button("Make Word file"));
  await seconds(0);
  expect(server.bodies["POST /exports"]).toEqual({ layout: "word", piece_ids: null });
  expect(screen.getByText(/Your Word file is being made/)).toBeTruthy();
  server.now.exports = [pdf(9, word), pdf(1)];
  await seconds(2);
  expect(screen.getByText(/Your Word file is ready/)).toBeTruthy();
  const [made, before] = region("Your files").getAllByRole("listitem");
  if (made === undefined || before === undefined) throw new Error("two");
  expect(made.textContent).toContain("Word file, December 29, 2026");
  expect(made.textContent).not.toContain("page");
  expect(made.textContent).toContain("1.2 MB");
  expect(before.textContent).toContain("Editing draft (PDF), December 29, 2026");
  fireEvent.click(within(made).getByRole("button", { name: /^Delete ?The whole book, Word file/ }));
  expect(screen.getByRole("dialog", { name: "Delete this Word file?" }).textContent).toContain(
    "you can make another Word file at any time",
  );
});

test("the kind of file stays chosen, and goes with what to include", async () => {
  const server = serve({});
  await open();
  fireEvent.click(screen.getByRole("radio", { name: "Word file" }));
  fireEvent.click(screen.getByRole("radio", { name: "Only the bibliography" }));
  cleanup();
  await open();
  expect(screen.getByRole("radio", { name: "Word file" })).toHaveProperty("checked", true);
  fireEvent.click(button("Make Word file"));
  await waitFor(() => {
    expect(server.bodies["POST /exports"]).toEqual({
      ...{ layout: "word", piece_ids: null, only: "bibliography" },
    });
  });
});

test("Word finds a font for every character, so none is said to be missing", async () => {
  serve({ checks: [{ code: "missing_characters", count: 1, places: [place(11, "漢")] }] });
  await open();
  const checks = region("Before you print");
  expect(await checks.findByRole("link", { name: /this look does not have/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Word file" }));
  expect(checks.queryByRole("link")).toBeNull();
  expect(checks.getByText("Nothing needs another look")).toBeTruthy();
});

test("a book without a bibliography says what would be in it", async () => {
  serve({ routes: { "POST /exports": { error: "no_bibliography", status: 409 } } });
  await open();
  fireEvent.click(screen.getByRole("radio", { name: "Only the bibliography" }));
  fireEvent.click(button("Make PDF"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "There is no bibliography yet. It lists the sources that footnotes cite, and those marked to be listed always.",
  );
  fireEvent.click(screen.getByRole("radio", { name: "The whole book" }));
  expect(screen.queryByText(/There is no bibliography yet/)).toBeNull();
});

// --- everything in one file

const all = { layout: "everything", pages: null } as const;
const makeAll = "Make one file of everything";

test("only an admin can make one file of everything", async () => {
  serve({});
  await open();
  const part = region("Download everything");
  const about = part.getByText(/every Word file that was brought in, with its pictures/);
  expect(about.textContent).toContain("those set aside, if there are any");
  expect(part.getByText(/^It is no backup/).textContent).toContain(
    "your notes in the outline, the status of each piece, marks, comments, tags, earlier versions, the trash, and people, places, sources, and photos that were removed are not in it",
  );
  expect(part.getByText(/very large, so it is best downloaded on a computer/)).toBeTruthy();
  expect(part.getByRole("button", { name: makeAll })).toBeTruthy();
  // It is not one of the choices.
  expect(screen.queryByRole("radio", { name: /everything/i })).toBeNull();
  cleanup();
  serve({ who: contributor });
  await open();
  await screen.findByText(/There are none yet/);
  expect(screen.queryByRole("region", { name: "Download everything" })).toBeNull();
  expect(screen.queryByRole("button", { name: makeAll })).toBeNull();
});

const GB = 1_000_000_000;
const sized = (more: object) => ({
  ...{ bytes: 14.4 * GB, photos: 2000, photo_bytes: 14.2 * GB, room: 100 * GB },
  ...more,
});
const withoutPhotos = () =>
  region("Download everything").queryByRole<HTMLInputElement>("checkbox", {
    name: "Without the photos",
  });

test("how large everything will be is said, and it can be made without the photos", async () => {
  const server = serve({ routes: { "GET /exports/everything": sized({}) } });
  await open();
  const part = region("Download everything");
  const size = await part.findByText(/^It will have about 14.4 GB/);
  expect(size.textContent).toContain("14.2 GB of that are the originals of 2,000 photos");
  expect(part.queryByRole("alert")).toBeNull();
  fireEvent.click(withoutPhotos() as HTMLElement);
  expect(part.getByText("It will have about 200 MB.")).toBeTruthy();
  expect(
    part.getByText(
      /Photos\.csv, and the photos of the text in the Word file, are in it all the same/,
    ),
  ).toBeTruthy();
  fireEvent.click(button(makeAll));
  await waitFor(() => {
    expect(server.bodies["POST /exports"]).toEqual({
      ...{ layout: "everything", piece_ids: null, without_photos: true },
    });
  });
});

test("that the drive has no room for everything is said before it is begun", async () => {
  serve({ routes: { "GET /exports/everything": sized({ room: 5 * GB }) } });
  await open();
  const part = region("Download everything");
  const words = "The server’s drive has room for about 5 GB, so it cannot be made now.";
  expect(await part.findByText(new RegExp(words))).toBeTruthy();
  fireEvent.click(withoutPhotos() as HTMLElement);
  expect(part.queryByText(new RegExp(words))).toBeNull();
});

test("without photos, or if its size is not known, everything has no such choice", async () => {
  const none = sized({ bytes: 3_000_000, photos: 0, photo_bytes: 0 });
  serve({ routes: { "GET /exports/everything": none } });
  await open();
  await region("Download everything").findByText("It will have about 3 MB.");
  expect(withoutPhotos()).toBeNull();
  cleanup();
  serve({ routes: { "GET /exports/everything": { error: "server_error", status: 500 } } });
  await open();
  expect(region("Download everything").queryByText(/It will have/)).toBeNull();
  expect(button(makeAll)).toBeTruthy();
});

test("everything is made whatever is chosen above, and is called that in the list", async () => {
  const server = serve({
    pdfs: [pdf(1)],
    routes: { "POST /exports": () => pdf(9, { ...all, state: "waiting", bytes: null }) },
  });
  await open();
  await region("Your files").findByText("The whole book");
  fireEvent.click(screen.getByRole("radio", { name: "Only some chapters" }));
  vi.useFakeTimers();
  fireEvent.click(button(makeAll));
  await seconds(0);
  expect(server.bodies["POST /exports"]).toEqual({ layout: "everything", piece_ids: null });
  expect(server.names["POST /exports"]).toBe("a");
  // Beside the button that was pressed, as the other one is far away.
  const part = region("Download everything");
  expect(part.getByRole("status").textContent).toBe(
    "Your file of everything is being made. It comes under Your files, above.",
  );
  server.now.exports = [pdf(9, { ...all, bytes: 4_560_000_000 }), pdf(1)];
  await seconds(2);
  expect(part.getByRole("status").textContent).toBe(
    "Your file of everything is ready. It is under Your files, above.",
  );
  expect(region("What to include").getByRole("status").textContent).toBe("");
  const [made] = region("Your files").getAllByRole("listitem");
  if (made === undefined) throw new Error("none");
  const row = within(made);
  expect(row.getByText("Everything")).toBeTruthy();
  expect(row.getByText(/^Zip file, December 29, 2026/)).toBeTruthy();
  expect(row.getByText("4.6 GB")).toBeTruthy();
  expect(made.textContent).not.toMatch(/page|whole book/);
  const link = row.getByRole("link", { name: /^Download ?Everything, Zip file/ });
  expect(link.getAttribute("href")).toBe("/api/exports/9/file");
  fireEvent.click(row.getByRole("button", { name: /^Delete ?Everything/ }));
  const dialog = screen.getByRole("dialog", { name: "Delete this file of everything?" });
  expect(dialog.textContent).toContain("you can make another file of everything at any time");
});

test("words that are not saved are named before everything is made, also loose ones", async () => {
  const server = serve({});
  unsavedOf("a").titles.set("30", "Missions abroad");
  await open();
  await screen.findByText("Nothing needs another look");
  fireEvent.click(button(makeAll));
  const dialog = within(screen.getByRole("dialog"));
  expect(
    dialog.getByText(/the title of “Missions” is not saved yet, .* the file of everything/),
  ).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Not yet" }));
  expect(server.count("POST /exports")).toBe(0);
  fireEvent.click(button(makeAll));
  fireEvent.click(button("Make it without them"));
  await waitFor(() => {
    expect(server.bodies["POST /exports"]).toHaveProperty("layout", "everything");
  });
});

test("everything that was not begun says so beside its own button", async () => {
  serve({ routes: { "POST /exports": { error: "too_many_exports", status: 409 } } });
  await open();
  await screen.findByText(/There are none yet/);
  fireEvent.click(button(makeAll));
  const alert = await region("Download everything").findByRole("alert");
  expect(alert.textContent).toMatch(/^The file of everything was not begun\. Ten files/);
  expect(region("What to include").queryByRole("alert")).toBeNull();
});

test("two files that end in one answer are told beside the button pressed last", async () => {
  const [file, both] = [pdf(8, { state: "waiting" }), pdf(9, { ...all, state: "waiting" })];
  const server = serve({ routes: { "POST /exports": () => file } });
  await open();
  await screen.findByText(/There are none yet/);
  vi.useFakeTimers();
  fireEvent.click(button("Make PDF"));
  await seconds(0);
  server.routes["POST /exports"] = both;
  fireEvent.click(button(makeAll));
  await seconds(0);
  server.now.exports = [pdf(9, all), pdf(8)];
  await seconds(2);
  expect(region("Download everything").getByRole("status").textContent).toBe(
    "Your files are ready. They are under Your files, above.",
  );
  expect(region("What to include").getByRole("status").textContent).toBe("");
});

test.each([
  ["Make PDF", "What to include", "PDF", null],
  [makeAll, "Download everything", "file of everything", null],
  [makeAll, "Download everything", "file of everything", 503],
])(
  "without an answer it is not known whether it was begun: %s, %s, %s, %s",
  async (press, part, name, status) => {
    const server = serve({
      routes: {
        "POST /exports": () =>
          status === null
            ? Promise.reject(new TypeError("no connection"))
            : Promise.resolve(new Response('{"error":"unavailable"}', { status })),
      },
    });
    await open();
    await screen.findByText(/There are none yet/);
    server.now.exports = [pdf(9, { state: "waiting", pages: null, bytes: null })];
    fireEvent.click(button(press));
    const alert = await region(part).findByRole("alert");
    expect(alert.textContent).toBe(
      `No answer came, so it is not known whether the ${name} was begun. Look under Your files first. If it is not there, make it again.`,
    );
    // The list is asked for anew, as it would not show it otherwise.
    expect(await region("Your files").findByText("Being made")).toBeTruthy();
  },
);

test("one without the photos says so in the list", async () => {
  serve({ pdfs: [pdf(9, { ...all, without_photos: true })] });
  await open();
  await region("Your files").findByText("Everything, without the photos");
});

test("what is missing in the file of everything is said in its row", async () => {
  serve({ pdfs: [pdf(1, { ...all, notices: ["file_missing:2"] })] });
  await open();
  expect(await region("Your files").findByText(/^2 files are missing from it/)).toBeTruthy();
});

test.each([
  ["gave_up", /Make a Word file with only some chapters or loose pieces/],
  ["took_too_long", /Make it again when the server has less to do/],
  ["typesetting_failed", /Make a Word file of one chapter or loose piece at a time/],
  ["no_room", /not enough room .* Delete files/],
  ["server_error", /Make it again/],
])("everything that failed is not to be made in parts: %s", async (error, words) => {
  serve({ pdfs: [pdf(1, { ...all, state: "failed", error, bytes: null })] });
  await open();
  const said = await region("Your files").findByText(words);
  expect(said.textContent).not.toMatch(/two or more parts|PDF|laid out/);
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

test("words that are not saved count for the bibliography too, as they may cite", async () => {
  const server = serve({});
  unsavedOf("a").titles.set("11", "A borrowed hall");
  await open();
  await screen.findByText("Nothing needs another look");
  fireEvent.click(screen.getByRole("radio", { name: "Only the bibliography" }));
  fireEvent.click(button("Make PDF"));
  expect(within(screen.getByRole("dialog")).getByText(/“A rented hall”/)).toBeTruthy();
  expect(server.count("POST /exports")).toBe(0);
  fireEvent.click(button("Make it without them"));
  await waitFor(() => {
    expect(server.bodies["POST /exports"]).toHaveProperty("only", "bibliography");
  });
});

test("a bibliography that took too long is not to be made in parts", async () => {
  const failed = { state: "failed", error: "took_too_long", pages: null, bytes: null } as const;
  serve({ pdfs: [pdf(1, { ...failed, only: "bibliography" })] });
  await open();
  const list = region("Your files");
  expect(await list.findByText(/The whole book is laid out first/)).toBeTruthy();
  expect(list.queryByText(/two or more parts/)).toBeNull();
  cleanup();
  serve({ pdfs: [pdf(1, { ...failed, only: "bibliography", layout: "word" })] });
  await open();
  const words = await region("Your files").findByText(/^It took too long/);
  expect(words.textContent).not.toMatch(/laid out|parts/);
});

test.each([
  ["gave_up", /only some chapters/],
  ["took_too_long", /two or more parts/],
  ["typesetting_failed", /one chapter at a time/],
  ["server_error", /Make it again/],
  ["no_room", /Delete files you no longer need from this list/],
  ["no_bibliography", /those marked to be listed always/],
  ["citations_failed", /look for a source with something unusual/],
  ["pieces_gone", /make it again/],
  ["something_new", /Make it again/],
])("a failure says what to do next: %s", async (error, words) => {
  serve({ pdfs: [pdf(1, { state: "failed", error, pages: null, bytes: null })] });
  await open();
  const list = region("Your files");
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
  const words = /The part of the server that makes your files is not running/;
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
  await seconds(15);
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
  const [mine, other] = await region("Your files").findAllByRole("listitem");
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
  const list = region("Your files");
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
  expect(document.activeElement?.textContent).toBe("Your files");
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

test("two are deleted at once, each with its own button waiting", async () => {
  const answers: (() => void)[] = [];
  const slow = () =>
    new Promise<null>((resolve) => {
      answers.push(() => {
        resolve(null);
      });
    });
  const server = serve({
    pdfs: [pdf(2), pdf(1)],
    routes: { "DELETE /exports/2": slow, "DELETE /exports/1": slow },
  });
  await open();
  const list = region("Your files");
  const buttons = await list.findAllByRole("button", { name: /^Delete/ });
  for (const one of buttons) {
    fireEvent.click(one);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(one.getAttribute("aria-disabled")).toBe("true");
  }
  await waitFor(() => {
    expect(server.count("DELETE /exports/1")).toBe(1);
  });
  answers[1]?.();
  await waitFor(() => {
    expect(list.getAllByRole("listitem")).toHaveLength(1);
  });
  expect(buttons[0]?.getAttribute("aria-disabled")).toBe("true");
  answers[0]?.();
  expect(await screen.findByText(/There are none yet/)).toBeTruthy();
});

test("nothing is said of the PDFs of others", async () => {
  const theirs = { by: "Test Contributor" };
  const server = serve({
    pdfs: [pdf(2, { ...theirs, state: "running" }), pdf(1, { state: "running" })],
  });
  await open();
  await screen.findAllByText("Being made");
  vi.useFakeTimers();
  server.now.exports = [pdf(2, theirs), pdf(1, { state: "running" })];
  see(false);
  see(true);
  await seconds(0);
  expect(screen.getAllByText("Being made")).toHaveLength(1);
  expect(screen.queryByText(/is ready/)).toBeNull();
  server.now.exports = [pdf(2, theirs), pdf(1)];
  await seconds(2);
  expect(screen.getByText(/Your PDF is ready/)).toBeTruthy();
});

test("while nothing makes PDFs it is asked less often", async () => {
  const server = serve({ pdfs: [pdf(1, { state: "waiting" })] });
  server.now.stalled = true;
  await open();
  await screen.findByText("Being made");
  vi.useFakeTimers();
  see(false);
  see(true);
  await seconds(0);
  const asked = server.count("GET /exports");
  await seconds(14);
  expect(server.count("GET /exports")).toBe(asked);
  await seconds(1);
  expect(server.count("GET /exports")).toBe(asked + 1);
});

test("a file that is gone is said in its row", async () => {
  const server = serve({
    pdfs: [pdf(1)],
    routes: { "GET /exports/1/file": { error: "file_gone", status: 404 } },
  });
  await open();
  const link = await region("Your files").findByRole("link", { name: /^Download/ });
  fireEvent.click(link);
  expect(
    await region("Your files").findByText(/no longer on the server. Make it again/),
  ).toBeTruthy();
  server.routes["GET /exports/1/file"] = {};
  fireEvent.click(link);
  await waitFor(() => {
    expect(region("Your files").queryByText(/no longer on the server/)).toBeNull();
  });
});

test("a download while someone else is signed in leads to their page", async () => {
  const server = serve({
    pdfs: [pdf(1)],
    routes: { "GET /exports/1/file": { error: "other_person", status: 401 } },
  });
  await open();
  const link = await region("Your files").findByRole("link", { name: /^Download/ });
  server.routes["GET /me"] = contributor;
  fireEvent.click(link);
  expect(await screen.findByText("Test Contributor")).toBeTruthy();
});

test("the app on an iPhone hands a file to the system, and says in its row why it cannot", async () => {
  const share = vi.fn(() => Promise.resolve());
  Object.assign(navigator, { standalone: true, share });
  Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
  try {
    const server = serve({
      pdfs: [pdf(1)],
      routes: { "GET /exports/1/file": { error: "file_gone", status: 404 } },
    });
    await open();
    const press = await region("Your files").findByRole("button", { name: /^Download/ });
    expect(region("Your files").queryByRole("link", { name: /^Download/ })).toBeNull();
    fireEvent.click(press);
    await region("Your files").findByText(/no longer on the server. Make it again/);
    expect(share).not.toHaveBeenCalled();
    server.routes["GET /exports/1/file"] = {};
    fireEvent.click(press);
    await waitFor(() => {
      expect(share).toHaveBeenCalledOnce();
    });
    expect(region("Your files").queryByText(/no longer on the server/)).toBeNull();
  } finally {
    for (const name of ["standalone", "share", "maxTouchPoints"])
      Reflect.deleteProperty(navigator, name);
  }
});

test("a part called Chapters is a part like any other", () => {
  const book = sample();
  const [one] = book.body;
  if (one?.kind !== "part") throw new Error("no part");
  one.title = "Chapters";
  book.body = [one, piece(50, "By itself", [], { kind: "chapter", number: 3 })];
  const before = structuredClone(book);
  const groups = groupsOf(book);
  expect(book).toEqual(before);
  expect(groups.map(({ name, pieces }) => [name, pieces.map(({ id }) => id)])).toEqual([
    ["Before the chapters", [1]],
    ["Chapters", [11, 12]],
    ["Chapters", [50]],
    ["Loose pieces", [30]],
  ]);
  expect(groupsOf(book)).toEqual(groups);
});

test("without the outline nobody is told to choose from it", async () => {
  let answer: (value: object) => void = () => undefined;
  const server = serve({
    routes: { "GET /outline": () => new Promise<object>((resolve) => (answer = resolve)) },
  });
  await open();
  // Or it would be answered before it is asked for, and then never. All later tests of this file
  // that sign out would wait for it too, as signing out does for whatever is on its way.
  await waitFor(() => {
    expect(server.count("GET /outline")).toBe(1);
  });
  fireEvent.click(screen.getByRole("radio", { name: "Only some chapters" }));
  fireEvent.click(button("Make PDF"));
  expect(screen.getByRole("alert").textContent).toContain("still being opened");
  expect(screen.queryByText(/Choose at least one/)).toBeNull();
  await act(async () => {
    answer({ error: "unavailable", status: 503 });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.getByText(/could not be opened, so there is nothing to choose/)).toBeTruthy();
  expect(screen.queryByText(/Choose at least one/)).toBeNull();
});

test("the checks are read again when a change of the outline is saved", async () => {
  let answer: (value: object) => void = () => undefined;
  const server = serve({
    routes: {
      "PATCH /outline/items": () => new Promise<object>((resolve) => (answer = resolve)),
    },
  });
  await open("/outline", "Outline");
  fireEvent.change(await screen.findByLabelText("Status of Breaking ground"), {
    target: { value: "done" },
  });
  fireEvent.click(screen.getByRole("link", { name: "Export" }));
  await screen.findByText("Nothing needs another look");
  const asked = server.count("POST /exports/checks");
  answer(sample());
  await waitFor(() => {
    expect(server.count("POST /exports/checks")).toBe(asked + 1);
  });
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
    ...{ subtitle: "A history of it", author: "", names_note: layout.names_note },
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

/** The pages come one after another. */
const page = (which: string) => screen.findByAltText(`The ${which}`);
const srcOf = (image: HTMLElement) => new URL((image as HTMLImageElement).src).pathname;

test("each look has two pages, one asked for after another, of the size that is chosen", async () => {
  serve({});
  await open("/export/layout", "The look of your book");
  expect(srcOf(await page("first page in Plain and open"))).toBe("/api/exports/pages/open/6x9/1");
  expect(screen.getAllByRole("img")).toHaveLength(1);
  for (const which of [
    ...[
      "first page in Plain and open",
      "first page in Old style",
      "first page in Clean and modern",
    ],
    ...["second page in Plain and open", "second page in Old style"],
  ])
    fireEvent.load(await page(which));
  expect(screen.getAllByRole("img")).toHaveLength(6);
  expect(await screen.findByText(/pages of your own book/)).toBeTruthy();
});

test("sizes that are passed over quickly are not asked for", async () => {
  serve({});
  await open("/export/layout", "The look of your book");
  await page("first page in Plain and open");
  vi.useFakeTimers();
  fireEvent.click(look(/^7 × 10 inches/));
  await seconds(0.1);
  expect(screen.queryAllByRole("img")).toEqual([]);
  fireEvent.click(look(/^5.5 × 8.5 inches/));
  await seconds(1);
  const [image, ...more] = screen.getAllByRole("img");
  expect(more).toEqual([]);
  expect(image && srcOf(image)).toBe("/api/exports/pages/open/5.5x8.5/1");
});

test("whose pages they are is only said once it is known", async () => {
  let answer: (value: object) => void = () => undefined;
  serve({
    routes: { "GET /outline": () => new Promise<object>((resolve) => (answer = resolve)) },
  });
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  expect(screen.queryByText(/pages of your own book|made-up story/)).toBeNull();
  await act(async () => {
    answer(sample());
    await Promise.resolve();
  });
  expect(await screen.findByText(/pages of your own book/)).toBeTruthy();
});

test("a book without enough words says that the pages are not its own", async () => {
  serve({ routes: { "GET /outline": emptyOutline } });
  await open("/export/layout", "The look of your book");
  expect(await screen.findByText(/made-up story/)).toBeTruthy();
});

test("a page that cannot be shown says why, and can be tried again", async () => {
  const server = serve({});
  server.routes["GET /exports/pages/open/6x9/1"] = { error: "typesetting_failed", status: 500 };
  await open("/export/layout", "The look of your book");
  fireEvent.error(await page("first page in Plain and open"));
  expect(await screen.findByText(/There may be something unusual/)).toBeTruthy();
  expect(screen.queryByAltText("The first page in Plain and open")).toBeNull();
  // The next ones do not wait for it.
  fireEvent.load(await page("first page in Old style"));
  fireEvent.load(await page("first page in Clean and modern"));
  server.routes["GET /exports/pages/open/6x9/2"] = { error: "not_found", status: 404 };
  fireEvent.error(await page("second page in Plain and open"));
  expect(await screen.findByText("There is no second page")).toBeTruthy();
  fireEvent.click(button(/^Try again/));
  expect(await page("first page in Plain and open")).toBeTruthy();
});

test("a page whose footnotes failed says where to look", async () => {
  const server = serve({});
  server.routes["GET /exports/pages/open/6x9/1"] = { error: "citations_failed", status: 500 };
  await open("/export/layout", "The look of your book");
  fireEvent.error(await page("first page in Plain and open"));
  expect(await screen.findByText(/The footnotes could not be put into words/)).toBeTruthy();
});

test("while the server is busy a page is asked for again by itself, a few times", async () => {
  const server = serve({});
  const route = "GET /exports/pages/open/6x9/1";
  server.routes[route] = { error: "busy", status: 503 };
  await open("/export/layout", "The look of your book");
  const first = "The first page in Plain and open";
  await screen.findByAltText(first);
  vi.useFakeTimers();
  for (let n = 1; n <= 4; n++) {
    fireEvent.error(screen.getByAltText(first));
    await seconds(0);
    expect(server.count(route)).toBe(n);
    expect(screen.queryByText(/The server is busy/)).toBeNull();
    await seconds(5);
  }
  fireEvent.error(screen.getByAltText(first));
  await seconds(0);
  expect(screen.getByText(/The server is busy/)).toBeTruthy();
  await seconds(60);
  expect(server.count(route)).toBe(5);
});

test("a late answer from an earlier visit does not hold up the pages of this one", async () => {
  const server = serve({});
  await open("/export/layout", "The look of your book");
  const firsts = ["Plain and open", "Old style", "Clean and modern"].map(
    (name) => `first page in ${name}`,
  );
  for (const which of firsts) fireEvent.load(await page(which));
  const route = "GET /exports/pages/open/6x9/2";
  let answer: (value: object) => void = () => undefined;
  server.routes[route] = () => new Promise<object>((resolve) => (answer = resolve));
  const second = await page("second page in Plain and open");
  const before = second.getAttribute("src");
  fireEvent.error(second);
  await waitFor(() => {
    expect(server.count(route)).toBe(1);
  });
  see(false);
  see(true);
  const [one = "", two = "", three = ""] = firsts;
  fireEvent.load(await page(one));
  await act(async () => {
    answer({ error: "typesetting_failed", status: 500 });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.load(await page(two));
  fireEvent.load(await page(three));
  const again = await page("second page in Plain and open");
  expect(again.getAttribute("src")).not.toBe(before);
  fireEvent.load(again);
  fireEvent.load(await page("second page in Old style"));
  expect(await page("second page in Clean and modern")).toBeTruthy();
});

/** The form, with a save whose answer waits. */
async function saving() {
  let answer: (value: object) => void = () => undefined;
  const server = serve({
    routes: { "PUT /exports/layout": () => new Promise<object>((resolve) => (answer = resolve)) },
  });
  await open("/export/layout", "The look of your book");
  fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "One" } });
  fireEvent.click(button("Save"));
  await waitFor(() => {
    expect(server.count("PUT /exports/layout")).toBe(1);
  });
  const settle = (value: object = layout) =>
    act(async () => {
      answer(value);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { server, settle };
}
const title = () => screen.getByRole("heading", { level: 1 }).textContent;

test("what is typed after Save stays, and is not saved yet", async () => {
  const { server, settle } = await saving();
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "One and two" } });
  await settle();
  expect(title()).toBe("The look of your book");
  expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe("One and two");
  expect(screen.getByText(/What you changed after that is not saved yet/)).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(screen.getByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();
  fireEvent.click(button("Stay here"));
  // What was sent is the saved one now.
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "One" } });
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Viewing" })).toBeTruthy();
  expect(server.count("PUT /exports/layout")).toBe(1);
});

test("what is changed back after Save is not saved yet either", async () => {
  const { settle } = await saving();
  const field = () => screen.getByLabelText<HTMLInputElement>("Title");
  const asks = () => {
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    const dialog = within(screen.getByRole("dialog", { name: "Leave without saving?" }));
    const words = dialog.getByText(/is lost when you leave/).textContent;
    fireEvent.click(dialog.getByRole("button", { name: "Stay here" }));
    return words;
  };
  fireEvent.change(field(), { target: { value: layout.title } });
  expect(asks()).toContain("since you pressed Save");
  await settle();
  expect(title()).toBe("The look of your book");
  expect(field().value).toBe(layout.title);
  expect(screen.getByText(/What you changed after that is not saved yet/)).toBeTruthy();
  expect(asks()).toContain("on this page");
});

test("whoever has gone on while it is saved is not taken back", async () => {
  const { settle } = await saving();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  const dialog = within(screen.getByRole("dialog", { name: "It is still being saved" }));
  expect(dialog.queryByText(/lost/)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Leave now" }));
  await screen.findByRole("heading", { level: 1, name: "Viewing" });
  await settle();
  expect(title()).toBe("Viewing");
});

test("whoever waits for it goes on where they wanted to", async () => {
  const { settle } = await saving();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  await settle();
  expect(await screen.findByRole("heading", { level: 1, name: "Viewing" })).toBeTruthy();
});

test("if it then fails, the question is the usual one", async () => {
  const { settle } = await saving();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  await settle({ error: "unavailable", status: 503 });
  expect(screen.getByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();
});

test("whoever stays while it is saved stays", async () => {
  const { settle } = await saving();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(button("Stay here"));
  await settle();
  expect(title()).toBe("The look of your book");
  expect(screen.getByText("The look is saved.")).toBeTruthy();
});

test("Stay here calls off the letters typed on the way to a chapter", async () => {
  const cancel = vi.spyOn(typedAhead, "cancel");
  serve({});
  await open("/export/layout", "The look of your book");
  fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "One" } });
  fireEvent.click(screen.getByRole("link", { name: "Write" }));
  cancel.mockClear();
  fireEvent.click(button("Stay here"));
  expect(cancel).toHaveBeenCalledOnce();
});

test("signed out with a look that is not saved: it says that Save is needed", async () => {
  const server = serve({});
  await open("/export/layout", "The look of your book");
  fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "One" } });
  server.routes["PUT /exports/layout"] = { error: "not_signed_in", status: 401 };
  fireEvent.click(button("Save"));
  const dialog = await screen.findByRole("dialog", { name: "Sign in to go on" }, { timeout: 4000 });
  expect(dialog.textContent).toContain("press Save when you are back");
  expect(dialog.textContent).not.toContain("saved as soon as");
  // Put off, and Save asks for it again.
  fireEvent.click(button("Not now"));
  fireEvent.click(button("Save"));
  expect(
    await screen.findByRole("dialog", { name: "Sign in to go on" }, { timeout: 4000 }),
  ).toBeTruthy();
});

/** Whether the window closes without a question. */
const leaves = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return !event.defaultPrevented;
};

test("leaving with something that is not saved asks", async () => {
  serve({});
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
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

// --- when someone else signs in over it

const second = { ...me, user_key: "b", display_name: "Second Admin" };
const stillHere = /What you changed before is still here, but it is not saved/;
type Server = ReturnType<typeof serve>;

/** The session of this browser is theirs from now on, as after signing in in another tab. */
const signsIn = (server: Server, who: typeof me) => {
  server.session.is = who.user_key;
  server.routes["GET /me"] = who;
};
/** The page of the one before is left for the outline. */
const arrives = async (name: string) => {
  await screen.findByText(name);
  await screen.findByRole("heading", { level: 1, name: "Outline" });
};
const toLook = async () => {
  fireEvent.click(await screen.findByRole("link", { name: "Export" }));
  fireEvent.click(await screen.findByRole("link", { name: "Change the look" }));
  return screen.findByLabelText<HTMLInputElement>("Title");
};
const type = (name: string, value: string) => {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
};
/** The first admin has changed something, and the second one is there instead. */
async function handedOver() {
  const server = serve({});
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  type("Title", "Mine alone");
  type("Author", "Test Author");
  fireEvent.click(look(/^Old style/));
  fireEvent.click(look(/^7 × 10 inches/));
  signsIn(server, second);
  fireEvent.click(button("Save"));
  await arrives("Second Admin");
  return server;
}
/** Notices it by whatever is asked for next. */
async function firstIsBack(server: Server) {
  signsIn(server, me);
  type("Title", "Of the second");
  fireEvent.click(button("Save"));
  await arrives("Test Admin");
}

test("a look that is not saved waits for its own person when someone else signs in", async () => {
  const server = await handedOver();
  expect(document.body.textContent).not.toContain("Mine alone");
  expect((await toLook()).value).toBe(layout.title);
  expect(screen.getByLabelText<HTMLInputElement>("Author").value).toBe("");
  expect(look(/^Plain and open/).checked).toBe(true);
  expect(screen.queryByText(stillHere)).toBeNull();
  // What is saved meanwhile does not take its place.
  server.routes["GET /exports/layout"] = { ...layout, title: "Saved by the second" };
  await firstIsBack(server);
  expect((await toLook()).value).toBe("Mine alone");
  expect(screen.getByLabelText<HTMLInputElement>("Author").value).toBe("Test Author");
  expect(look(/^Old style/).checked).toBe(true);
  expect(look(/^7 × 10 inches/).checked).toBe(true);
  expect(screen.getByText(stillHere)).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(screen.getByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();
  fireEvent.click(button("Stay here"));
  // Saved, it is only what is there.
  server.routes["PUT /exports/layout"] = (body) =>
    (server.routes["GET /exports/layout"] = { ...layout, ...(body as object) });
  fireEvent.click(button("Save"));
  await screen.findByRole("heading", { level: 1, name: "Export" });
  expect((await toLook()).value).toBe("Mine alone");
  expect(screen.queryByText(stillHere)).toBeNull();
});

test("a look that came back leaves what someone else has saved meanwhile", async () => {
  const server = serve({});
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  type("Title", "Mine alone");
  signsIn(server, second);
  fireEvent.click(button("Save"));
  await arrives("Second Admin");
  await toLook();
  server.routes["GET /exports/layout"] = { ...layout, page_size: "7x10", author: "Of the second" };
  await firstIsBack(server);
  expect((await toLook()).value).toBe("Mine alone");
  expect(look(/^7 × 10 inches/).checked).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>("Author").value).toBe("Of the second");
  let body: unknown;
  server.routes["PUT /exports/layout"] = (given) => {
    body = given;
    return layout;
  };
  fireEvent.click(button("Save"));
  await screen.findByRole("heading", { level: 1, name: "Export" });
  expect(body).toMatchObject({ title: "Mine alone", page_size: "7x10", author: "Of the second" });
});

test("a look that came back is forgotten when it is left, or changed back", async () => {
  const server = await handedOver();
  await toLook();
  await firstIsBack(server);
  await toLook();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(button("Leave without saving"));
  await screen.findByRole("heading", { level: 1, name: "Viewing" });
  expect((await toLook()).value).toBe(layout.title);
  expect(screen.queryByText(stillHere)).toBeNull();
  // The second one has something of their own, which is as it was saved in the end.
  signsIn(server, second);
  type("Title", "Once more");
  fireEvent.click(button("Save"));
  await arrives("Second Admin");
  expect((await toLook()).value).toBe("Of the second");
  expect(screen.getByText(stillHere)).toBeTruthy();
  type("Title", layout.title);
  expect(screen.queryByText(stillHere)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  await screen.findByRole("heading", { level: 1, name: "Viewing" });
  expect((await toLook()).value).toBe(layout.title);
});

test("a session that ends, and someone else who then signs in, take nothing away", async () => {
  const server = serve({
    routes: { "PUT /exports/layout": { error: "not_signed_in", status: 401 } },
  });
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  type("Title", "Mine alone");
  fireEvent.click(button("Save"));
  await screen.findByRole("dialog", { name: "Sign in to go on" }, { timeout: 4000 });
  signsIn(server, second);
  fireEvent.focus(window);
  await arrives("Second Admin");
  expect(document.body.textContent).not.toContain("Mine alone");
  expect((await toLook()).value).toBe(layout.title);
  await firstIsBack(server);
  expect((await toLook()).value).toBe("Mine alone");
  expect(screen.getByText(stillHere)).toBeTruthy();
});

test("the window asks before it closes over what someone else has not saved", async () => {
  const server = await handedOver();
  expect(leaves()).toBe(false);
  await toLook();
  expect(leaves()).toBe(false);
  await firstIsBack(server);
  await toLook();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  fireEvent.click(button("Leave without saving"));
  await screen.findByRole("heading", { level: 1, name: "Viewing" });
  expect(leaves()).toBe(false); // the second one has something there too
  act(forgetLooks);
  expect(leaves()).toBe(true);
});

test("what is saved after someone else is there does not come back with the rest", async () => {
  let answer = () => {};
  const server = serve({
    routes: {
      "PUT /exports/layout": () =>
        new Promise((done) => {
          answer = () => {
            done(null);
          };
        }),
      "GET /exports/pages/open/6x9/1": { error: "not_signed_in", status: 401 },
    },
  });
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  type("Title", "Saved by the first");
  fireEvent.click(button("Save"));
  type("Subtitle", "Written after that");
  fireEvent.error(screen.getByRole("img", { name: /^The first page in Plain and open/ }));
  await screen.findByRole("dialog", { name: "Sign in to go on" }, { timeout: 4000 });
  signsIn(server, second);
  fireEvent.focus(window);
  await arrives("Second Admin");
  await act(async () => {
    answer();
    await Promise.resolve();
  });
  server.routes["GET /exports/layout"] = { ...layout, title: "Saved by the second" };
  await toLook();
  await firstIsBack(server);
  expect((await toLook()).value).toBe("Saved by the second");
  expect(screen.getByLabelText<HTMLInputElement>("Subtitle").value).toBe("Written after that");
});

test("a look that is saved by now is not said to be unsaved", async () => {
  const server = await handedOver();
  await toLook();
  server.routes["GET /exports/layout"] = {
    ...{ ...layout, look: "old_style", page_size: "7x10", title: "Mine alone" },
    author: "Test Author",
  };
  await firstIsBack(server);
  expect((await toLook()).value).toBe("Mine alone");
  expect(screen.queryByText(stillHere)).toBeNull();
});

test.each([false, true])("signing out without saving forgets it (%s)", async (areAtRisk) => {
  const server = serve({ routes: { "POST /auth/sign-out": null } });
  await open("/export/layout", "The look of your book");
  await screen.findByLabelText("Title");
  type("Title", "Mine alone");
  fireEvent.click(button("Sign out"));
  words.areAtRisk = areAtRisk; // which asks once more
  fireEvent.click(button("Leave without saving"));
  if (areAtRisk) {
    const asks = within(screen.getByRole("dialog", { name: "Your last words are not saved" }));
    fireEvent.click(asks.getByRole("button", { name: "Sign out" }));
  }
  await screen.findByRole("button", { name: "Sign in" });
  cleanup();
  signsIn(server, me);
  await open("/export/layout", "The look of your book");
  expect((await screen.findByLabelText<HTMLInputElement>("Title")).value).toBe(layout.title);
});
