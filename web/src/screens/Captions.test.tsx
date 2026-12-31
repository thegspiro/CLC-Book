import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { photoDrafts } from "../photos/drafts";
import { photo, photosModel, said } from "../photos/sample";
import type { Photo } from "../photos/types";
import { hill, subjectsModel, thomas, zoe } from "../subjects/sample";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };

beforeEach(photoDrafts.forgetHere);

const five: Photo[] = [
  photo(9, { caption: [said("The first meeting")], people: [thomas.id, zoe.id] }),
  photo(8),
  photo(7),
  photo(6, { caption: [said("It has one")] }),
  photo(5),
];

async function open(path = "/photos/captions", start = five) {
  history.replaceState(null, "", path);
  const model = photosModel(start);
  const server = fakeServer({ "GET /me": me, ...subjectsModel().routes, ...model.routes });
  const view = render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...model, server, view };
}
const field = () => screen.getByRole("textbox", { name: "Caption" });
const editor = () => (field() as HTMLElement & { editor: Editor }).editor;
const type = (words: string) => {
  act(() => {
    editor().view.dispatch(editor().state.tr.insertText(words));
  });
};
const enter = () => {
  fireEvent.keyDown(field(), { key: "Enter", keyCode: 13 });
  fireEvent.keyUp(document.body, { key: "Enter", keyCode: 13 }); // the field may be gone by now
};
/** That this one is shown, and can be written about. */
const at = async (id: number) => {
  await waitFor(() => {
    const shown = document.querySelector(".captions-photo img");
    expect(shown?.getAttribute("src")).toBe(`/api/photos/${id}/file/large?file=a1a1a1a1a1a1`);
    expect(document.querySelector(".captions-go")).toBeTruthy();
  });
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const address = () => new URLSearchParams(location.search).get("photo");

test("each caption is saved with Enter, and the next photo is there with the field ready", async () => {
  const { find, server } = await open();
  await at(8);
  expect(document.activeElement).toBe(field());
  expect(screen.getAllByText("3 left").length).toBeGreaterThan(0);
  type("The tent in the rain ");
  expect(button("Save and next")).toBeTruthy();
  enter();
  await at(7);
  expect(find(8).caption).toEqual([said("The tent in the rain")]);
  expect(screen.getAllByText("2 left").length).toBeGreaterThan(0);
  expect(document.activeElement).toBe(field());
  expect(field().textContent).toBe("");
  // The one after that is read ahead.
  await waitFor(() => {
    expect(server.calls).toContain("GET /photos/5");
  });
  type("Second");
  fireEvent.click(button("Save and next"));
  await at(5);
  expect(find(7).caption).toEqual([said("Second")]);
  type("Third");
  enter();
  await screen.findByRole("heading", { name: "Every photo has its caption" });
});

test("one is skipped with nothing sent, and the end offers those that were left", async () => {
  const { server } = await open();
  await at(8);
  fireEvent.click(button("Skip this one"));
  await at(7);
  enter();
  await at(5);
  enter();
  await screen.findByRole("heading", { name: "You are at the end" });
  expect(server.calls.filter((call) => call.startsWith("PUT"))).toEqual([]);
  expect(screen.getByText("3 photos still have no caption.")).toBeTruthy();
  fireEvent.click(button("Go through them"));
  await at(8);
});

test("a held Enter goes on by one photo only", async () => {
  await open();
  await at(8);
  fireEvent.keyDown(field(), { key: "Enter", keyCode: 13 });
  await at(7);
  for (let n = 0; n < 3; n += 1)
    fireEvent.keyDown(field(), { key: "Enter", keyCode: 13, repeat: true });
  await act(() => Promise.resolve());
  expect(address()).toBe("7");
});

test("the way back shows what was written, and saves first what was typed here", async () => {
  const { find } = await open();
  await at(8);
  type("One");
  enter();
  await at(7);
  type("Two");
  fireEvent.click(button("Previous"));
  await at(8);
  expect(find(7).caption).toEqual([said("Two")]);
  expect(field().textContent).toBe("One");
  expect(button("Next")).toBeTruthy();
  enter();
  await at(5); // over the one that has its caption by now
});

test("the people of the photo before are added with one press", async () => {
  const { find } = await open();
  await at(8);
  const before = () => within(screen.getByRole("group", { name: "As in the photo before" }));
  expect(
    before()
      .getAllByRole("button")
      .map((one) => one.textContent),
  ).toEqual(["Both", "+Add Thomas Avery", "+Add Zoë Šimek"]);
  const press = fireEvent.mouseDown(before().getByRole("button", { name: "Add Zoë Šimek" }));
  expect(press).toBe(false); // the cursor stays where it is
  fireEvent.click(before().getByRole("button", { name: "Add Zoë Šimek" }), { detail: 1 });
  expect(button("Take out Zoë Šimek")).toBeTruthy();
  enter();
  await at(7);
  expect(find(8).people).toEqual([zoe.id]);
  // Those of this last one now.
  expect(before().getAllByRole("button")).toHaveLength(1);
});

test("it goes on where the person was, also in another visit", async () => {
  const { view } = await open();
  await at(8);
  enter();
  await at(7);
  view.unmount();
  await open();
  await at(7);
});

test("what was typed and not saved is there again, here and on the list of what is not saved", async () => {
  const { view } = await open();
  await at(8);
  type("Half a cap");
  view.unmount();
  const second = await open("/photos");
  expect(await screen.findByRole("link", { name: "Half a cap" })).toBeTruthy();
  second.view.unmount();
  await open();
  await at(8);
  await waitFor(() => {
    expect(field().textContent).toBe("Half a cap");
  });
});

test("one that cannot be saved is said to be so, and the way leads back to it", async () => {
  const { server, find } = await open();
  await at(8);
  const put = server.routes["PUT /photos/8"];
  server.routes["PUT /photos/8"] = { error: "bad_photo", status: 422 };
  type("Kept");
  enter();
  await at(7);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("1 caption is not saved");
  type("The next one");
  enter();
  await at(5);
  await waitFor(() => {
    expect(find(7).caption).toEqual([said("The next one")]);
  });
  fireEvent.click(button("Go to it"));
  await at(8);
  await waitFor(() => {
    expect(field().textContent).toBe("Kept");
  });
  expect(screen.queryByRole("alert")).toBeNull();
  // Only looked at, it is still said.
  server.routes["PUT /photos/8"] = put as object;
  enter();
  await at(5);
  await waitFor(() => {
    expect(find(8).caption).toEqual([said("Kept")]);
  });
  expect(photoDrafts.draftsOf("a")).toEqual([]);
});

test("the end is honest about what is not saved, and it is tried again from there", async () => {
  const { server, find } = await open("/photos/captions", [photo(9)]);
  await at(9);
  const put = server.routes["PUT /photos/9"];
  server.routes["PUT /photos/9"] = { error: "bad_photo", status: 422 };
  type("Last");
  enter();
  await screen.findByText("1 caption is not saved");
  await screen.findByRole("heading", { name: "You are at the end" });
  server.routes["PUT /photos/9"] = put as object;
  fireEvent.click(button("Try again"));
  await screen.findByRole("heading", { name: "Every photo has its caption" });
  await waitFor(() => {
    expect(find(9).caption).toEqual([said("Last")]);
  });
});

test("when the session ends the captions wait, and are saved after signing in", async () => {
  const { server, find } = await open();
  await at(8);
  const put = server.routes["PUT /photos/8"];
  server.routes["PUT /photos/8"] = { error: "not_signed_in", status: 401 };
  type("Waits");
  enter();
  await screen.findByRole("dialog", undefined, { timeout: 3000 });
  expect(photoDrafts.draftsOf("a")).toHaveLength(1);
  server.routes["PUT /photos/8"] = put as object;
  fireEvent(window, new Event("focus")); // signed in in another window
  await waitFor(() => {
    expect(find(8).caption).toEqual([said("Waits")]);
  });
});

test("when somebody else wrote about it meanwhile, that is chosen first", async () => {
  const { save, find } = await open();
  await at(8);
  type("Mine");
  save(8, { credit: "Theirs" });
  enter();
  await at(7);
  await screen.findByText("1 caption is not saved");
  fireEvent.click(button("Go to it"));
  await at(8);
  await waitFor(() => {
    expect(field().textContent).toBe("Mine");
  });
  enter();
  let dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/Theirs/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Take the other" }));
  expect(field().textContent).toBe("");
  // It can come back, as on the page of the photo.
  fireEvent.click(button("Bring mine back"));
  expect(field().textContent).toBe("Mine");
  enter();
  dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep mine" }));
  await waitFor(() => {
    expect(find(8).caption).toEqual([said("Mine")]);
  });
});

test("one that was removed is only passed over, and keeps what was typed", async () => {
  const { put } = await open();
  await at(8);
  type("Typed");
  put(8, { removed: true });
  enter();
  await screen.findByText("1 caption is not saved");
  fireEvent.click(button("Go to it"));
  await at(8);
  expect(await screen.findByRole("button", { name: "Next" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save and next" })).toBeNull();
  fireEvent.click(button("Next"));
  await at(7);
  expect(photoDrafts.draftsOf("a")).toHaveLength(1);
});

test("with words it goes only through the photos that have them", async () => {
  await open("/photos/captions?words=hall", [
    photo(9),
    photo(8, { place_id: hill.id }),
    photo(7, { file_name: "hall 7.jpg" }),
  ]);
  await at(8);
  expect(screen.getAllByText(/^2 left/).length).toBeGreaterThan(0);
  enter();
  await at(7);
  expect(new URLSearchParams(location.search).get("words")).toBe("hall");
});

test("bold and italic are saved, and there is no tag for a caption", async () => {
  const { find } = await open();
  await at(8);
  expect(screen.queryByRole("button", { name: "Tag" })).toBeNull();
  type("In the ");
  fireEvent.click(button("Italic"));
  type("Lantern");
  enter();
  await at(7);
  expect(find(8).caption).toEqual([said("In the "), said("Lantern", "italic")]);
});
