import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import {
  hill,
  lantern,
  some,
  subject,
  subjectsModel,
  thomas,
  tommy,
  zoe,
} from "../subjects/sample";
import type { Subject } from "../subjects/types";
import { fakeServer, me } from "../testing";
import { photo, photosModel, said } from "./sample";
import type { Fill, Photo } from "./types";

const site = { public_origin: "https://book.example.org" };
const library: Photo[] = [
  photo(9, { caption: [said("Two brothers")], people: [tommy.id] }),
  photo(8, { place_id: hill.id }),
  photo(7, { people: [zoe.id, thomas.id] }),
  photo(6, { people: [thomas.id], removed: true }),
  photo(5, { place_id: zoe.id }),
  photo(4),
];

async function open(of: Subject, start = library, subjects = some, who: object = me) {
  history.replaceState(null, "", `/people/${of.id}`);
  const model = photosModel(start);
  const server = fakeServer({ "GET /me": who, ...subjectsModel(subjects).routes, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 2, name: "Photos" });
  await waitFor(() => {
    expect(screen.queryByText("Looking for photos")).toBeNull();
  });
  return { ...model, server };
}
const part = () => within(screen.getByRole("region", { name: "Photos" }));
const shown = () =>
  part()
    .queryAllByRole("link")
    .map((one) => one.getAttribute("href"));
const dialog = () => within(screen.getByRole("dialog"));

test("the photos of a person are there, with those of whoever was merged into them", async () => {
  await open(thomas);
  // One that was removed is not among them.
  expect(shown()).toEqual(["/photos/9", "/photos/7"]);
  expect(part().getByText("2 photos")).toBeTruthy();
});

test("those of a place were taken there, and a thing can have some too", async () => {
  await open(hill);
  expect(shown()).toEqual(["/photos/8"]);
  expect(part().getByRole("button", { name: "Add photos of this place" })).toBeTruthy();
});

test("without any it says so, and one that was removed gets none", async () => {
  await open(lantern);
  expect(part().getByText("There is no photo of it yet.")).toBeTruthy();
  expect(part().getByRole("button", { name: "Add photos of this publication" })).toBeTruthy();
});

test("one that was removed shows its photos, and gets no more", async () => {
  const cy = subject("Poe, Cy", { removed: true });
  await open(cy, [photo(3, { people: [cy.id] })], [...some, cy]);
  expect(shown()).toEqual(["/photos/3"]);
  expect(part().queryByRole("button")).toBeNull();
});

test("many are not all shown at once", async () => {
  await open(
    thomas,
    Array.from({ length: 30 }, (_, n) => photo(30 - n, { people: [thomas.id] })),
  );
  expect(shown()).toHaveLength(12);
  fireEvent.click(part().getByRole("button", { name: "Show all 30" }));
  expect(shown()).toHaveLength(30);
  expect(document.activeElement?.getAttribute("href")).toBe("/photos/18");
});

test("several of the library are chosen, and one Undo takes them off again", async () => {
  const { server, find } = await open(thomas);
  fireEvent.click(part().getByRole("button", { name: "Add photos of this person" }));
  // Those that show them already are not offered.
  const offered = () => dialog().getAllByRole("checkbox");
  expect(offered().map((one) => one.dataset.photo)).toEqual(["8", "5", "4"]);
  fireEvent.click(dialog().getByRole("button", { name: "Add" }));
  expect(dialog().getByRole("alert").textContent).toBe("Choose one or more photos first.");
  fireEvent.click(offered()[1] as HTMLElement);
  fireEvent.click(offered()[2] as HTMLElement);
  fireEvent.click(dialog().getByRole("button", { name: "Add 2 photos" }));
  await part().findByText("2 photos were added.");
  expect(screen.queryByRole("dialog")).toBeNull();
  const { key, set, add_people } = server.bodies["POST /photos/change"] as Fill;
  expect(key).toMatch(/^[a-z0-9]{12}$/); // so that it is not made twice
  expect([set, add_people]).toEqual([{}, [thomas.id]]);
  expect(shown()).toEqual(["/photos/9", "/photos/7", "/photos/5", "/photos/4"]);
  fireEvent.click(part().getByRole("button", { name: "Undo" }));
  await part().findByText("They are as they were before.");
  expect(find(4).people).toEqual([]);
  expect(shown()).toEqual(["/photos/9", "/photos/7"]);
});

test("for a place it says which photos have another one", async () => {
  const { server } = await open(hill);
  fireEvent.click(part().getByRole("button", { name: "Add photos of this place" }));
  fireEvent.click(dialog().getByRole("checkbox", { name: /scan 4/ }));
  expect(dialog().queryByText(/another place/)).toBeNull();
  fireEvent.click(dialog().getByRole("checkbox", { name: /scan 5/ }));
  expect(
    dialog().getByText("1 of them has another place already. It will be replaced."),
  ).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Add 2 photos" }));
  await part().findByText("2 photos were added.");
  expect((server.bodies["POST /photos/change"] as Fill).set).toEqual({ place_id: hill.id });
});

test("if someone changed one meanwhile nothing is done, and pressing again does it", async () => {
  const { save, find } = await open(thomas);
  fireEvent.click(part().getByRole("button", { name: "Add photos of this person" }));
  fireEvent.click(dialog().getByRole("checkbox", { name: /scan 4/ }));
  save(4, { note: "Meanwhile" });
  fireEvent.click(dialog().getByRole("button", { name: "Add 1 photo" }));
  await dialog().findByText(/changed in another place meanwhile/);
  expect(find(4).people).toEqual([]);
  fireEvent.click(dialog().getByRole("button", { name: "Add 1 photo" }));
  await part().findByText("1 photo was added.");
  expect(find(4)).toMatchObject({ note: "Meanwhile", people: [thomas.id] });
});
