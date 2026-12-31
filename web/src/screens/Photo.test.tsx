import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { photoDrafts } from "../photos/drafts";
import { emptyForm } from "../photos/form";
import { photo, photosModel, said, some } from "../photos/sample";
import type { Photo } from "../photos/types";
import { hill, subjectsModel, thomas, zoe } from "../subjects/sample";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };

beforeEach(photoDrafts.forgetHere);

async function open(id: number | string, start: Photo[] = some, who: object = me) {
  history.replaceState(null, "", `/photos/${id}`);
  const model = photosModel(start);
  const server = fakeServer({ "GET /me": who, ...subjectsModel().routes, ...model.routes });
  const view = render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...model, server, view };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const caption = async () => {
  const field: HTMLElement = await screen.findByRole("textbox", { name: "Caption" });
  return field as HTMLElement & { editor: Editor };
};
const isSaved = () => screen.findByText("All changes saved");
const write = (name: string, words: string) => {
  fireEvent.change(screen.getByLabelText(name), { target: { value: words } });
};

test("a photo is shown large, with all that is written about it", async () => {
  await open(15);
  expect((await caption()).textContent).toBe("The choir in front of the old hall");
  const picture = screen.getByRole("img", { name: "The choir in front of the old hall" });
  expect(picture.getAttribute("src")).toBe("/api/photos/15/file/large?file=a1a1a1a1a1a1");
  expect(button("Take out Thomas Avery")).toBeTruthy();
  expect(button("Take out Hill Street Hall")).toBeTruthy();
  expect(screen.getByLabelText("Date")).toHaveProperty("value", "June 1951");
  expect(screen.getByLabelText("Credit")).toHaveProperty("value", "Émile Example");
  expect(screen.getByText("1,200 by 800 pixels")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Download the original" }).getAttribute("href")).toBe(
    "/api/photos/15/file/original?file=a1a1a1a1a1a1",
  );
  const place = await within(screen.getByRole("region", { name: "In the book" })).findByRole(
    "link",
  );
  expect(place.getAttribute("href")).toBe("/write/3#a1b2c3d4e5f6");
});

test("what is changed is saved, with all the rest as it was", async () => {
  const { find } = await open(15);
  const field = await caption();
  act(() => {
    const { view, state } = field.editor;
    view.dispatch(state.tr.insertText(" in spring", state.doc.content.size - 1));
  });
  fireEvent.click(button("Take out Zoë Šimek"));
  write("Permission", "Asked in 2020");
  fireEvent.click(button("Save"));
  await isSaved();
  expect(find(15)).toMatchObject({
    revision: 4,
    caption: [said("The choir in front of "), said("the old hall in spring", "italic")],
    people: [thomas.id],
    place_id: hill.id,
    taken: { "date-parts": [[1951, 6]] },
    permission: "Asked in 2020",
  });
});

test("a person is found or made, and a place chosen", async () => {
  const { find } = await open(17);
  await caption();
  fireEvent.click(button("Add a person"));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "simek" } });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(button("Take out Zoë Šimek")).toBeTruthy();
  fireEvent.click(button("Add another"));
  // Only people can be in a photo, and only a place can be where it was taken.
  expect(screen.queryByRole("option", { name: /Hill Street/ })).toBeNull();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Ann Example" } });
  fireEvent.click(button("New person"));
  expect(screen.getByLabelText("Name")).toHaveProperty("value", "Example, Ann");
  fireEvent.click(button("Save and add"));
  await screen.findByRole("button", { name: "Take out Ann Example" });
  fireEvent.click(button("Choose a place"));
  fireEvent.click(screen.getByRole("option", { name: /Hill Street/ }));
  fireEvent.click(button("Save"));
  await isSaved();
  expect(find(17).people).toHaveLength(2);
  expect(find(17).people[0]).toBe(zoe.id);
  expect(find(17).place_id).toBe(hill.id);
});

test("two people on the same photo: neither is lost before one has chosen", async () => {
  const { save, find } = await open(17);
  await caption();
  write("Credit", "Mine");
  save(17, { caption: [said("Theirs")], people: [thomas.id] });
  fireEvent.click(button("Save"));
  const dialog = await screen.findByRole("dialog", {
    name: "This photo was changed in another place",
  });
  expect(within(dialog).getByText("People in this photo")).toBeTruthy();
  expect(dialog.textContent).toContain("Thomas Avery");
  fireEvent.click(within(dialog).getByRole("button", { name: "Take the other" }));
  await waitFor(async () => {
    expect((await caption()).textContent).toBe("Theirs");
  });
  fireEvent.click(button("Bring mine back"));
  expect(screen.getByLabelText("Credit")).toHaveProperty("value", "Mine");
  expect(find(17).credit).toBe("");
});

test("an earlier version is put back", async () => {
  const { save, find } = await open(15);
  save(15, { credit: "Wrong" });
  document.dispatchEvent(new Event("visibilitychange"));
  await caption();
  write("Credit", "Also wrong");
  fireEvent.click(button("Save"));
  await screen.findByRole("dialog");
  fireEvent.click(button("Keep mine"));
  await isSaved();
  fireEvent.click(button("Earlier versions"));
  const all = await screen.findAllByRole("button", { name: /^Put back the one/ });
  fireEvent.click(all.at(-1) as Element);
  await waitFor(() => {
    expect(find(15).credit).toBe("Émile Example");
  });
});

test("one that is removed is said to be so, and comes back from its page or the wall", async () => {
  const { find } = await open(12);
  await caption();
  fireEvent.click(button("Remove"));
  await screen.findByText("The photo was removed.");
  expect(find(12).removed).toBe(true);
  fireEvent.click(button("Undo"));
  await waitFor(() => {
    expect(document.activeElement?.id).toBe("photo-12");
  });
  expect(find(12).removed).toBe(false);
});

test("an old address leads to a removed photo, which can be put back", async () => {
  await open(11);
  expect(await screen.findByText(/This photo was removed/)).toBeTruthy();
  expect(screen.getByRole("img", { name: "Taken out" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Caption" })).toBeNull();
  fireEvent.click(button("Put back"));
  expect((await caption()).textContent).toBe("Taken out");
});

test("what was typed for one that somebody removed meanwhile is not lost", async () => {
  const { put } = await open(17);
  await caption();
  write("Credit", "Typed for long");
  put(17, { removed: true });
  fireEvent.click(button("Save"));
  expect((await screen.findByRole("alert")).textContent).toContain("Put the photo back first");
  expect(screen.getByLabelText("Credit")).toHaveProperty("value", "Typed for long");
  fireEvent.click(button("Put back"));
  await waitFor(() => {
    expect(screen.queryByText(/no longer among the others/)).toBeNull();
  });
  fireEvent.click(button("Save"));
  await isSaved();
});

test("one that cannot be shown says why, and can still be described", async () => {
  await open(13);
  expect(await screen.findByText(/because its file is damaged/)).toBeTruthy();
  expect(await caption()).toBeTruthy();
});

test("there is no page for a photo that never was, but what was typed for it can be read", async () => {
  const { view } = await open(4, [photo(9)]);
  expect(await screen.findByRole("heading", { name: "There is no page here" })).toBeTruthy();
  view.unmount();
  photoDrafts.keepDraft("a", {
    ...{ key: "k", photo: 4, revision: 1, at: 1 },
    form: { ...emptyForm(), caption: [said("All that is left")] },
  });
  await open(4, [photo(9)]);
  expect(await screen.findByText("All that is left")).toBeTruthy();
});

test("the ways lead to the photos beside it, without those that were removed", async () => {
  await open(12);
  await caption();
  const ways = within(screen.getByRole("navigation", { name: "Photos beside it" }));
  expect(ways.queryByRole("link", { name: "Next" })).toBeNull();
  fireEvent.click(ways.getByRole("link", { name: "Previous" }));
  expect(await screen.findByRole("heading", { name: "scan 13.jpg" })).toBeTruthy();
});

test("what its file says of itself is shown once it was read", async () => {
  const { save, put } = await open(16);
  await caption();
  save(16, { credit: "From the file" });
  put(16, { state: "ready", width: 10, height: 10 });
  await waitFor(
    () => {
      expect(screen.getByLabelText("Credit")).toHaveProperty("value", "From the file");
    },
    { timeout: 6_000 },
  );
}, 10_000);

test("before signing out it asks about what is typed for a photo", async () => {
  await open(17);
  await caption();
  write("Credit", "Not saved");
  fireEvent.click(button("Sign out"));
  expect(screen.getByRole("dialog").textContent).toContain("What you typed about a photo");
});

test("one that the machine could not do is tried again when that is pressed", async () => {
  const large = photo(5, {
    state: "faulty",
    problem: "photo_too_large",
    width: null,
    height: null,
  });
  const { find } = await open(5, [large]);
  await caption();
  expect(screen.getByText(/Its original is kept/)).toBeTruthy();
  fireEvent.click(button("Try again"));
  await waitFor(() => {
    expect(screen.queryByText(/Its original is kept/)).toBeNull();
  });
  expect(find(5).state).toBe("waits");
});

test("one whose file cannot be read just now says that it is tried again by itself", async () => {
  await open(5, [photo(5, { state: "waits", problem: "photo_unreadable" })]);
  await caption();
  expect(screen.getByText(/It is tried again by itself/)).toBeTruthy();
  expect(button("Try again")).toBeTruthy();
});

test("one for whose copies there is no room says what to do", async () => {
  await open(5, [photo(5, { state: "waits", problem: "no_room" })]);
  await caption();
  expect(screen.getByText(/Make room there.*goes on by itself/)).toBeTruthy();
  expect(screen.getByText(/Not ready yet: there is no room/)).toBeTruthy();
});

test("for a damaged one it is of no use to try again", async () => {
  await open(13);
  await caption();
  expect(screen.getByText(/its file is damaged/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("the way from photo to photo does not read the whole list again", async () => {
  const { server } = await open(17);
  await caption();
  fireEvent.click(screen.getByRole("link", { name: "Next" }));
  await screen.findByRole("heading", { name: "scan 16.jpg" });
  await caption();
  expect(server.calls.filter((call) => call === "GET /photos")).toHaveLength(1);
});
