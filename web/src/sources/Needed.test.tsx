import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { fakeServer, me } from "../testing";
import { sample } from "../writing/sample";
import { bookNotes, some, sourcesModel } from "./sample";
import type { Source } from "./types";

const site = { public_origin: "https://book.example.org" };

async function open(more: Record<string, object> = {}, who: object = me, start: Source[] = some) {
  history.replaceState(null, "", "/sources");
  const server = fakeServer({
    ...{ "GET /me": who, "GET /outline": sample(), ...sourcesModel(start).routes },
    ...{ "GET /notes": bookNotes, ...more },
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { name: "Sources" });
  return server;
}
const claims = () => screen.queryByRole("region", { name: "Claims that need a source" });
const links = () => within(claims() as HTMLElement).getAllByRole("link");
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

test.each(["admin", "contributor"])(
  "a claim has its words, its note, and its chapter, and leads there, for a %s",
  async (role) => {
    await open({}, { ...me, role });
    expect(links().map((one) => [one.textContent, one.getAttribute("href")])).toEqual([
      [
        "Nobody expected it to last the winter.Ask Ruth1. A rented hall, Finding a home",
        "/write/11#winter000000",
      ],
      // Not what is set aside, as that is not in the book.
      ["A line with no words1. A rented hall", "/write/11#blank0000000"],
    ]);
    expect(claims()?.textContent).toContain("2 claims");
  },
);

test("a reviewer is told nothing of claims, and nothing is asked for", async () => {
  const server = await open({}, { ...me, role: "reviewer" });
  await settle();
  expect(claims()).toBeNull();
  expect(server.count("GET /notes")).toBe(0);
  expect(server.count("GET /outline")).toBe(0);
});

test("with no such claim there is nothing about them", async () => {
  await open({ "GET /notes": { pieces: [] } });
  expect(claims()).toBeNull();
});

test("claims are there before the first source is", async () => {
  await open({}, me, []);
  expect(links()).toHaveLength(2);
});

test("of many the first are shown, and all when asked", async () => {
  const [hall] = bookNotes.pieces;
  const needed = Array.from({ length: 9 }, (_, at) => ({
    ...{ id: `many0000000${at}`, note: "", excerpt: `Claim ${at}.`, heading_id: null },
  }));
  await open({ "GET /notes": { pieces: [{ ...hall, needed }] } });
  expect(links()).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Show all 9" }));
  expect(links()).toHaveLength(9);
  // The button is gone, and the focus goes on in the list.
  expect(document.activeElement).toBe(links()[5]);
});

test("the list is read again when the page is shown again", async () => {
  const server = await open();
  const [hall] = bookNotes.pieces;
  server.routes["GET /notes"] = { pieces: [{ ...hall, needed: hall?.needed.slice(1) }] };
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() => {
    expect(links()).toHaveLength(1);
  });
  expect(server.count("GET /outline")).toBe(2);
});

test("a chapter that the outline does not know yet is still told of", async () => {
  await open({ "GET /outline": { error: "unavailable", status: 503 } });
  expect(links()[0]?.textContent).toContain("A chapter");
});

test("if they cannot be read it says so, with the sources there, and tries again", async () => {
  const server = await open({ "GET /notes": { error: "unavailable", status: 503 } });
  expect(claims()?.textContent).toContain("could not be read");
  expect(screen.getByRole("table", { name: "Sources" })).toBeTruthy();
  server.routes["GET /notes"] = bookNotes;
  fireEvent.click(within(claims() as HTMLElement).getByRole("button", { name: "Try again" }));
  await waitFor(() => {
    expect(links()).toHaveLength(2);
  });
});
