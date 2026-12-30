import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { sourcesModel } from "../sources/sample";
import { fakeServer, me } from "../testing";
import { outline, piece, section } from "../writing/sample";
import { forgetHere } from "./drafts";
import { gone, some, subjectsModel, thomas, tommy, zoe } from "./sample";
import type { TaggedPiece } from "./types";

const site = { public_origin: "https://book.example.org" };
beforeEach(forgetHere);

const early = section("Early Years");
const tag = (id: string, subject_id: number, excerpt: string, more = {}) => ({
  ...{ id, subject_id, excerpt, sub: "", listed: true, section_id: null, note_id: null },
  ...more,
});

async function open(at: number, pieces: TaggedPiece[]) {
  history.replaceState(null, "", `/people/${at}`);
  const server = fakeServer({
    ...{ "GET /me": me, ...sourcesModel().routes, ...subjectsModel(some).routes },
    "GET /outline": outline({
      body: [
        piece(3, "The Mill", [early], { kind: "chapter", number: 1 }),
        piece(4, "The Flood", [], { kind: "chapter", number: 2 }),
      ],
      aside: [piece(5, "Left Out")],
    }),
    "GET /tags": { pieces },
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return server;
}
const region = () => screen.findByRole("region", { name: /^Where the book names/ });

test("every place is there by chapter with its words, and leads into the text", async () => {
  await open(thomas.id, [
    {
      piece_id: 3,
      tags: [
        tag("one", thomas.id, "Thomas Avery", { section_id: early.id }),
        tag("two", zoe.id, "Zoë"),
        tag("three", tommy.id, "Tommy", { listed: false, note_id: "note" }),
      ],
    },
    { piece_id: 4, tags: [tag("four", zoe.id, "Zoë")] },
    { piece_id: 5, tags: [tag("five", thomas.id, "Tom")] },
  ]);
  const box = within(await region());
  expect(await box.findByText("3 places in 2 texts. 1 of them is a passing mention.")).toBeTruthy();
  const links = box.getAllByRole("link");
  expect(links.map((one) => [one.textContent, one.getAttribute("href")])).toEqual([
    ["1. The Mill", "/write/3"],
    ["Thomas Avery", "/write/3#one"],
    ["Tommy", "/write/3#three"],
    ["Left Out", "/write/5"],
    ["Tom", "/write/5#five"],
    ["Find mentions", `/people/mentions?of=${thomas.id}`],
  ]);
  const said = box.getAllByRole("listitem").map((line) => line.textContent);
  expect(said[1]).toBe("Thomas Averyin “Early Years”");
  expect(said[2]).toBe("Tommyin a footnote, passing mention");
  expect(said[3]).toMatch(/^Left Outset aside/);
});

test("many places in a chapter are shown when they are asked for", async () => {
  const tags = Array.from({ length: 13 }, (_, at) => tag(`tag${at}`, gone.id, `Cy ${at}`));
  await open(gone.id, [{ piece_id: 3, tags }]); // also of one who was removed
  const box = within(await region());
  const more = await box.findByRole("button", { name: "Show all 13" });
  expect(box.getAllByRole("link")).toHaveLength(1 + 10);
  fireEvent.click(more);
  expect(box.getAllByRole("link")).toHaveLength(1 + 13);
  expect(document.activeElement?.textContent).toBe("Cy 10");
});

test("the way to those that are not tagged yet is there too, and only there", async () => {
  await open(thomas.id, []);
  const link = within(await region()).getByRole("link", { name: "Find mentions" });
  expect(link.getAttribute("href")).toBe(`/people/mentions?of=${thomas.id}`);
  expect(screen.getAllByRole("link", { name: "Find mentions" })).toEqual([link]);
});

test("one that no text names says so", async () => {
  await open(thomas.id, []);
  expect(await within(await region()).findByText("No place is tagged with them yet.")).toBeTruthy();
});

test("places that cannot be read are asked for again, also when someone is back at the page", async () => {
  const server = await open(thomas.id, []);
  await within(await region()).findByText("No place is tagged with them yet.");
  server.routes["GET /tags"] = { status: 500, error: "server_error" };
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const box = within(await region());
  expect(await box.findByText(/^This may be out of date/)).toBeTruthy();
  server.routes["GET /tags"] = { pieces: [{ piece_id: 4, tags: [tag("x", thomas.id, "Tom")] }] };
  fireEvent.click(box.getByRole("button", { name: "Try again" }));
  expect(await box.findByRole("link", { name: "Tom" })).toBeTruthy();
  expect(box.queryByText(/^This may be out of date/)).toBeNull();
});
