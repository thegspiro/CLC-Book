import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { fakeServer, me } from "../testing";
import { sample } from "../writing/sample";
import { bookNotes, cafe, gone, news, some, sourcesModel } from "./sample";

const site = { public_origin: "https://book.example.org" };

async function open(at: number, more: Record<string, object> = {}, who: object = me) {
  history.replaceState(null, "", `/sources/${at}`);
  const model = sourcesModel(some);
  const server = fakeServer({
    ...{ "GET /me": who, "GET /outline": sample(), ...model.routes },
    ...{ "GET /notes": bookNotes, ...more },
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { name: "How it is printed" });
  return { server, isRemoved: () => model.now.sources.find(({ id }) => id === at)?.removed };
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const cited = () => screen.queryByRole("region", { name: "Cited in" });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test.each(["admin", "contributor"])(
  "a source says in which chapters it is cited, and how often, for a %s",
  async (role) => {
    await open(cafe.id, {}, { ...me, role });
    await screen.findByText("3 footnotes");
    const links = within(cited() as HTMLElement).getAllByRole("link");
    expect(links.map((one) => [one.textContent, one.getAttribute("href")])).toEqual([
      ["1. A rented hall", "/write/11"],
      ["Finding a home", "/write/11#findingahome"],
      ["The piano tuner’s story", "/write/40"],
    ]);
    expect(cited()?.textContent).toContain("Finding a home2 footnotes");
    expect(cited()?.textContent).toContain("set aside");
  },
);

test("a source that nothing cites says so", async () => {
  await open(news.id);
  expect(await screen.findByText("No footnote cites it yet.")).toBeTruthy();
});

test("a reviewer sees nothing of it, and nothing is asked for", async () => {
  const { server } = await open(cafe.id, {}, { ...me, role: "reviewer" });
  await settle();
  expect(cited()).toBeNull();
  expect(server.count("GET /notes")).toBe(0);
  expect(server.count("GET /outline")).toBe(0);
});

test("a removed source still says where it is cited", async () => {
  await open(gone.id);
  expect(await screen.findByText("No footnote cites it.")).toBeTruthy();
});

test("Remove first says where it is cited, and leaves it if that is not wanted", async () => {
  const { server, isRemoved } = await open(cafe.id);
  click("Remove");
  const dialog = await screen.findByRole("dialog", { name: "Remove this source?" });
  const places = within(dialog).getAllByRole("listitem");
  expect(places.map((one) => one.textContent)).toEqual([
    "1. A rented hall, 3 footnotes",
    "The piano tuner’s story, set aside, 1 footnote",
  ]);
  expect(document.activeElement?.textContent).toBe("Keep it");
  click("Keep it");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(server.count(`POST /sources/${cafe.id}/remove`)).toBe(0);
  click("Remove");
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove" }),
  );
  await screen.findByRole("heading", { name: "Sources" });
  expect(isRemoved()).toBe(true);
});

test("Remove looks at what is cited now, not when the page was opened", async () => {
  const { server } = await open(news.id);
  await screen.findByText("No footnote cites it yet.");
  server.routes["GET /notes"] = {
    pieces: [
      {
        ...{ id: 12, revision: 2, needed: [] },
        cited: [{ source_id: news.id, count: 1, heading_id: null }],
      },
    ],
  };
  click("Remove");
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("listitem").textContent).toBe("2. Breaking ground, 1 footnote");
});

test("where that cannot be read, nothing is removed, and it says so", async () => {
  const { server, isRemoved } = await open(cafe.id);
  await screen.findByText("3 footnotes");
  server.routes["GET /notes"] = { error: "unavailable", status: 503 };
  click("Remove");
  await waitFor(() => {
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
  expect(isRemoved()).toBe(false);
});
