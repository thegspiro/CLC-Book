import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { hill, subjectsModel, thomas, zoe } from "../subjects/sample";
import { fakeServer, me } from "../testing";
import { photoDrafts } from "./drafts";
import { photo, photosModel, said } from "./sample";
import type { Fill, Photo } from "./types";

const site = { public_origin: "https://book.example.org" };
beforeEach(photoDrafts.forgetHere);

const five: Photo[] = [
  photo(5, { credit: "An archive", people: [thomas.id] }),
  photo(4, { taken: { "date-parts": [[1951]] }, people: [thomas.id, zoe.id] }),
  photo(3),
  photo(2, { caption: [said("At the fair")] }),
  photo(1, { removed: true }),
];

async function open(start = five) {
  history.replaceState(null, "", "/photos");
  const model = photosModel(start);
  const server = fakeServer({ "GET /me": me, ...subjectsModel().routes, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  return { ...model, server };
}
const box = (name: RegExp) => screen.getByRole("checkbox", { name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const chosen = () =>
  screen.getAllByRole("checkbox", { checked: true }).map((one) => Number(one.dataset.photo));
const dialog = () => within(screen.getByRole("dialog"));

test("photos are chosen one by one, a range with Shift, and all that are shown", async () => {
  await open();
  expect(screen.getByText("None chosen")).toBeTruthy();
  fireEvent.click(box(/scan 5/));
  expect(chosen()).toEqual([5]);
  expect(screen.getByText("1 photo chosen")).toBeTruthy();
  fireEvent.click(box(/scan 3/), { shiftKey: true });
  expect(chosen()).toEqual([5, 4, 3]);
  fireEvent.click(box(/scan 4/));
  expect(chosen()).toEqual([5, 3]);
  // Those that are no longer shown stay chosen, and that is said.
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "fair" } });
  await screen.findByText("2 photos chosen, 2 of them not shown now");
  fireEvent.click(button("Select all 1"));
  expect(chosen()).toEqual([2]);
  expect(screen.getByText("3 photos chosen, 2 of them not shown now")).toBeTruthy();
  fireEvent.click(button("Select none"));
  expect(screen.getByText("None chosen")).toBeTruthy();
  fireEvent.click(button("Done"));
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(document.activeElement).toBe(button("Select"));
});

test("the keys move over them, and Escape ends it", async () => {
  await open();
  box(/scan 5/).focus();
  fireEvent.keyDown(box(/scan 5/), { key: "ArrowRight" });
  expect(document.activeElement).toBe(box(/scan 4/));
  fireEvent.keyDown(box(/scan 4/), { key: "Escape" });
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("nothing can be filled in before a photo is chosen, or a field has something in it", async () => {
  const { server } = await open();
  fireEvent.click(button("Fill in"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Choose one or more photos first.")).toBeTruthy();
  fireEvent.click(box(/scan 5/));
  fireEvent.click(button("Fill in"));
  fireEvent.click(dialog().getByRole("button", { name: "Save for 1 photo" }));
  expect(dialog().getByRole("alert").textContent).toContain("Fill in at least one");
  expect(server.calls.some((call) => call.startsWith("POST"))).toBe(false);
});

test("only what is filled in is changed, and it says how many have something there", async () => {
  const { find, server } = await open();
  fireEvent.click(button("Select all 4"));
  fireEvent.click(button("Fill in"));
  expect(dialog().getByRole("heading", { name: "Fill in 4 photos" })).toBeTruthy();
  const credit = dialog().getByLabelText("Credit");
  expect(credit.getAttribute("value")).toBe("");
  expect(dialog().getByText("1 of them has a credit already.")).toBeTruthy();
  expect(dialog().getByText("1 of them has a date already.")).toBeTruthy();
  fireEvent.change(credit, { target: { value: "Zoë Šimek" } });
  expect(dialog().getByText("1 of them has a credit already. It will be replaced.")).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Choose a place" }));
  fireEvent.click(screen.getByRole("option", { name: /Hill Street/ }));
  fireEvent.click(dialog().getByRole("button", { name: "Add a person" }));
  fireEvent.click(screen.getByRole("option", { name: /Šimek/ }));
  fireEvent.click(dialog().getByRole("checkbox", { name: "Thomas Avery, in 2 of them" }));
  fireEvent.click(dialog().getByRole("button", { name: "Save for 4 photos" }));
  await screen.findByText("4 photos were filled in.");
  const sent = server.bodies["POST /photos/change"] as Fill;
  expect(sent.set).toEqual({ credit: "Zoë Šimek", place_id: hill.id });
  expect(find(4).taken).toEqual({ "date-parts": [[1951]] });
  for (const id of [5, 4, 3, 2])
    expect(find(id)).toMatchObject({ credit: "Zoë Šimek", people: [zoe.id], place_id: hill.id });
  expect(find(2).caption).toEqual([said("At the fair")]);
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("it is undone, but not where somebody has written since", async () => {
  const { find, save } = await open();
  fireEvent.click(button("Select all 4"));
  fireEvent.click(button("Fill in"));
  fireEvent.change(dialog().getByLabelText("Permission"), { target: { value: "Asked" } });
  fireEvent.click(dialog().getByRole("button", { name: "Save for 4 photos" }));
  await screen.findByText("4 photos were filled in.");
  save(3, { note: "Since" });
  fireEvent.click(button("Undo"));
  await screen.findByText(
    "3 photos are as they were before. 1 was changed again since, and stays as it is.",
  );
  expect([5, 4, 3, 2].map((id) => find(id).permission)).toEqual(["", "", "Asked", ""]);
});

test("when one was changed meanwhile nothing is saved, and the form stays to try again", async () => {
  const { find, save } = await open();
  fireEvent.click(button("Select all 4"));
  fireEvent.click(button("Fill in"));
  fireEvent.change(dialog().getByLabelText("Credit"), { target: { value: "Mine" } });
  save(3, { credit: "Theirs" });
  fireEvent.click(dialog().getByRole("button", { name: "Save for 4 photos" }));
  const alert = await dialog().findByRole("alert");
  expect(alert.textContent).toContain("so nothing was saved");
  expect(find(5).credit).toBe("An archive");
  // What the other wrote counts now.
  await dialog().findByText("2 of them have a credit already. They will be replaced.");
  fireEvent.click(dialog().getByRole("button", { name: "Save for 4 photos" }));
  await screen.findByText("4 photos were filled in.");
  expect(find(3).credit).toBe("Mine");
});

test("one that was removed meanwhile is left out the next time", async () => {
  const { find, put } = await open();
  fireEvent.click(button("Select all 4"));
  fireEvent.click(button("Fill in"));
  fireEvent.change(dialog().getByLabelText("Credit"), { target: { value: "Mine" } });
  put(3, { removed: true });
  fireEvent.click(dialog().getByRole("button", { name: "Save for 4 photos" }));
  await dialog().findByRole("alert");
  fireEvent.click(await dialog().findByRole("button", { name: "Save for 3 photos" }));
  await screen.findByText("3 photos were filled in.");
  expect(find(3).credit).toBe("");
});

test("at most five hundred are filled in at once", async () => {
  await open(Array.from({ length: 520 }, (_, n) => photo(520 - n)));
  fireEvent.click(button("Select the first 500"));
  await waitFor(() => {
    expect(screen.getByText("500 photos chosen")).toBeTruthy();
  });
  fireEvent.click(await screen.findByRole("checkbox", { name: /scan 1\.jpg/ }));
  expect(screen.getByText(/501 photos chosen/)).toBeTruthy();
  fireEvent.click(button("Fill in"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Up to 500 can be filled in at once.")).toBeTruthy();
});

test("after Select the focus is on the photos", async () => {
  await open();
  expect((document.activeElement as HTMLElement).dataset.photo).toBe("5");
});

test("a lost answer is asked for again with the same key, and can be undone", async () => {
  const { find, server } = await open();
  const answer = server.routes["POST /photos/change"] as (body: unknown) => object;
  const keys: string[] = [];
  server.routes["POST /photos/change"] = (body: unknown) => {
    keys.push((body as Fill).key);
    const done = answer(body);
    return keys.length === 1 ? { error: "unavailable", status: 503 } : done;
  };
  fireEvent.click(button("Select all 4"));
  fireEvent.click(button("Fill in"));
  fireEvent.change(dialog().getByLabelText("Credit"), { target: { value: "Mine" } });
  fireEvent.click(dialog().getByRole("button", { name: "Save for 4 photos" }));
  await dialog().findByRole("alert");
  fireEvent.click(dialog().getByRole("button", { name: "Save for 4 photos" }));
  await screen.findByText("4 photos were filled in.");
  expect(keys[0]).toMatch(/^[a-z0-9]{12}$/);
  expect(new Set(keys).size).toBe(1);
  fireEvent.click(button("Undo"));
  await screen.findByText("4 photos are as they were before.");
  expect(find(5).credit).toBe("An archive");
});

test("what was filled in is not thrown away without asking", async () => {
  await open();
  fireEvent.click(box(/scan 5/));
  fireEvent.click(button("Fill in"));
  fireEvent.change(dialog().getByLabelText("Credit"), { target: { value: "Mine" } });
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  fireEvent.click(await screen.findByRole("button", { name: "Stay here" }));
  expect(dialog().getByLabelText("Credit")).toHaveProperty("value", "Mine");
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  fireEvent.click(await screen.findByRole("button", { name: "Throw it away" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
