import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { photosModel } from "../photos/sample";
import { cafe, rivers, sourcesModel } from "../sources/sample";
import { titleOf } from "../sources/words";
import { draftsOf, forgetHere } from "../subjects/drafts";
import {
  gone,
  hill,
  known,
  link,
  some,
  subject,
  subjectsModel,
  thomas,
  tommy,
  zoe,
} from "../subjects/sample";
import type { FamilyLink, Subject } from "../subjects/types";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };
const contributor = { ...me, role: "contributor" };

beforeEach(forgetHere);

/** The form comes a moment after its page, once it has a key of its own. */
const isOpen = async () => {
  await screen.findByRole("heading", { level: 1 });
  await waitFor(() => {
    expect(screen.queryByText("Opening it")).toBeNull();
  });
};

async function open(
  at: number | "new",
  start: Subject[] = some,
  who: object = me,
  links: FamilyLink[] = [],
) {
  history.replaceState(null, "", `/people/${at}`);
  const model = subjectsModel(start, links);
  const server = fakeServer({
    "GET /me": who,
    "POST /auth/sign-out": null,
    ...sourcesModel().routes,
    ...photosModel([]).routes,
    ...model.routes,
  });
  const show = () => render(<App origin={site.public_origin} site={site} />);
  const view = show();
  await isOpen();
  return {
    ...{ ...model, server },
    reload: async () => {
      view.unmount();
      show();
      await isOpen();
    },
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const type = (label: string | RegExp, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
/** Without findByText(), which prints the whole page each time that it does not find it yet. */
const isSaved = () =>
  waitFor(() => {
    expect(screen.queryByText("All changes saved") !== null).toBe(true);
  });
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const other = (at: number, of: number) =>
  within(screen.getByRole("group", { name: `Other name ${at} of ${of}` }));

test("a new one is made with its kind, name, other names, and notes, and is then on its page", async () => {
  const { server, now } = await open("new", []);
  expect(heading()).toBe("Add a person, place, or thing");
  type("Name", " Avery,  Thomas ");
  type("Other name", "Tom");
  click("Add another name");
  expect(other(2, 2).getByLabelText("Other name")).toBe(document.activeElement);
  fireEvent.change(other(2, 2).getByLabelText("Other name"), { target: { value: "Brother A." } });
  fireEvent.click(other(2, 2).getByLabelText("Print a pointer to it in the index"));
  type("Private notes", "Ask Ruth.");
  click("Save");
  await isSaved();
  expect(server.bodies["POST /subjects"]).toEqual({
    key: expect.stringMatching(/^[a-z0-9]{12}$/) as string,
    ...{ kind: "person", thing: null, name: "Avery, Thomas", note: "Ask Ruth.", facts: {} },
    published: "",
    others: [
      { name: "Tom", points: false },
      { name: "Brother A.", points: true },
    ],
  });
  expect(location.pathname).toBe(`/people/${now.subjects.at(-1)?.id}`);
  expect(heading()).toBe("Avery, Thomas");
  expect(draftsOf("a")).toEqual([]);
});

test("a thing says at once what kind of thing it is", async () => {
  const { find } = await open(hill.id);
  type("Kind", "publication");
  click("Save");
  await isSaved();
  expect(find(hill.id)).toMatchObject({ kind: "thing", thing: "publication" });
  type("Kind", "person");
  click("Save");
  await waitFor(() => {
    expect(find(hill.id)).toMatchObject({ kind: "person", thing: null });
  });
});

test("the name of a person is turned around if that is wanted, and only that of a person", async () => {
  await open("new");
  type("Name", "Thomas van Avery");
  click("Write it as “van Avery, Thomas”");
  expect(value("Name")).toBe("van Avery, Thomas");
  expect(document.activeElement).toBe(screen.getByLabelText("Name"));
  expect(screen.queryByRole("button", { name: /^Write it as/ })).toBeNull();
  type("Name", "Mill Lane");
  expect(button("Write it as “Lane, Mill”")).toBeTruthy();
  type("Kind", "place");
  expect(screen.queryByRole("button", { name: /^Write it as/ })).toBeNull();
});

test("a person gets a published name, and then a stand-in for each other name", async () => {
  const { find } = await open(thomas.id);
  expect(screen.queryByLabelText("Stand-in")).toBeNull();
  type("Published name", "Bertram Hale");
  click("Write it as “Hale, Bertram”");
  expect(value("Published name")).toBe("Hale, Bertram");
  expect(document.activeElement).toBe(screen.getByLabelText("Published name"));
  fireEvent.change(other(1, 2).getByLabelText("Stand-in"), { target: { value: " Bert " } });
  click("Save");
  await isSaved();
  expect(find(thomas.id)).toMatchObject({
    name: "Avery, Thomas",
    published: "Hale, Bertram",
    others: [
      { name: "Tom", published: "Bert" },
      { name: "Brother Avery", points: true },
    ],
  });
  // A place has none, but what was typed is still there if that was a slip.
  type("Kind", "place");
  expect(screen.queryByLabelText("Published name")).toBeNull();
  expect(screen.queryByLabelText("Stand-in")).toBeNull();
  type("Kind", "person");
  expect(value("Published name")).toBe("Hale, Bertram");
});

test("the published name of one that was removed can still be read", async () => {
  const removed = subject("Poe, Ann", {
    ...{ removed: true, published: "Roe, Jane" },
    others: [{ name: "Annie", points: false, published: "Janie" }],
  });
  await open(removed.id, [removed]);
  expect(screen.getByText("Roe, Jane").previousSibling?.textContent).toBe("Published name");
  expect(screen.getByText("Annie").parentElement?.textContent).toBe("Annie (published as Janie)");
});

test("an other name is taken out, and the focus stays among them", async () => {
  await open(thomas.id);
  click("Remove Tom");
  expect(value("Other name")).toBe("Brother Avery");
  expect(document.activeElement).toBe(screen.getByLabelText("Other name"));
  expect(screen.getByLabelText<HTMLInputElement>(/^Print a pointer/).checked).toBe(true);
  click("Remove Brother Avery");
  expect(value("Other name")).toBe("");
  expect(screen.queryByRole("button", { name: /^Remove ./ })).toBeNull();
});

test("without a name, or with one twice, nothing is sent, and it goes to what is wrong", async () => {
  const { server } = await open("new");
  click("Save");
  await settle();
  expect(document.activeElement).toBe(screen.getByLabelText("Name"));
  expect(screen.getByRole("alert").textContent).toBe("Fill in the name first.");
  type("Name", "Avery, Thomas");
  type("Other name", "Tom");
  click("Add another name");
  fireEvent.change(other(2, 2).getByLabelText("Other name"), { target: { value: "tom" } });
  click("Save");
  await settle();
  expect(document.activeElement).toBe(other(2, 2).getByLabelText("Other name"));
  expect(screen.getByRole("alert").textContent).toBe("This name is here twice.");
  expect(server.calls).not.toContain("POST /subjects");
});

test("what is not saved is there after a reload, and can be thrown away and brought back", async () => {
  const { reload } = await open(thomas.id);
  type("Name", "Avery, T.");
  expect(location.search).toMatch(/^\?draft=/);
  await reload();
  await screen.findByText("Not saved yet");
  expect(value("Name")).toBe("Avery, T.");
  click("Discard changes");
  expect(value("Name")).toBe("Avery, Thomas");
  click("Bring mine back");
  expect(value("Name")).toBe("Avery, T.");
});

test("signing out asks first", async () => {
  await open(thomas.id);
  type("Name", "Avery, T.");
  click("Sign out");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/What you typed under People and places is not saved/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Sign out" }));
  await screen.findByRole("heading", { name: "Sign in" });
});

test("changed in two places: nothing is overwritten before someone has chosen", async () => {
  const { save, find } = await open(thomas.id);
  type("Name", "Mine");
  save(thomas.id, { name: "Theirs" });
  click("Save");
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("heading").textContent).toBe("This was changed in another place");
  expect(dialog.getByText("Yours:").parentElement?.textContent).toBe("Yours: Mine");
  expect(find(thomas.id).name).toBe("Theirs");
  fireEvent.click(dialog.getByRole("button", { name: "Keep mine" }));
  await isSaved();
  expect(find(thomas.id).name).toBe("Mine");
});

test("an answer that is lost makes one record, with what is typed at the second save", async () => {
  const { server, now, routes } = await open("new", []);
  const make = routes["POST /subjects"] as (body: unknown) => object;
  server.routes["POST /subjects"] = (body) => {
    make(body);
    return { status: 503, error: "unavailable" };
  };
  type("Name", "Mud");
  click("Save");
  await screen.findByRole("alert");
  server.routes["POST /subjects"] = make;
  type("Name", "Mudd");
  click("Save");
  await isSaved();
  expect(now.subjects.map(({ name }) => name)).toEqual(["Mudd"]);
});

test("an earlier version is put back by saving it", async () => {
  const { find } = await open(thomas.id);
  expect(screen.queryByRole("button", { name: "Earlier versions" })).toBeNull();
  type("Name", "Avery, T.");
  click("Save");
  await isSaved();
  click("Earlier versions");
  fireEvent.click(await screen.findByRole("button", { name: /^Put back/ }));
  await screen.findByText(/^It is as it was on/);
  expect(find(thomas.id)).toMatchObject({ name: "Avery, Thomas", revision: 3 });
});

test("removing asks nothing, and is undone from the list", async () => {
  const { find } = await open(hill.id);
  click("Remove");
  await screen.findByText("“Hill Street Hall” was removed.");
  expect(find(hill.id).removed).toBe(true);
  click("Undo");
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe("Hill Street Hall");
  });
  expect(find(hill.id).removed).toBe(false);
});

test("one that was removed is only shown, and can be put back", async () => {
  await open(gone.id);
  expect(screen.queryByLabelText("Name")).toBeNull();
  expect(screen.getByText(/This was removed/)).toBeTruthy();
  click("Put back");
  await screen.findByLabelText("Name");
});

test("a contributor may change it, but not remove or merge it", async () => {
  await open(thomas.id, some, contributor);
  expect(screen.getByLabelText("Name")).toBeTruthy();
  for (const name of [/^Remove$/, /^Merge/, /^Take apart/])
    expect(screen.queryByRole("button", { name })).toBeNull();
});

test("a contributor whose record was merged meanwhile is told whom to ask, and keeps the words", async () => {
  const { put, reload } = await open(zoe.id, some, contributor);
  type("Name", "Šimek, Z.");
  put(zoe.id, { merged_into: thomas.id });
  click("Save");
  expect((await screen.findByRole("alert")).textContent).toContain("Ask the person who runs");
  expect(value("Name")).toBe("Šimek, Z.");
  await reload();
  expect(await screen.findByLabelText("Name")).toHaveProperty("value", "Šimek, Z.");
});

test("an address of nothing says that nothing is there", async () => {
  await open(9999);
  expect(heading()).toBe("There is no page here");
});

test("one that is gone when it is saved is offered as a new one, with all that was typed", async () => {
  const { server, now } = await open(hill.id);
  type("Name", "Hill Hall");
  server.routes[`PUT /subjects/${hill.id}`] = { status: 404, error: "not_found" };
  now.subjects = now.subjects.filter(({ id }) => id !== hill.id);
  click("Save");
  await screen.findByRole("heading", { name: "This one is no longer there" });
  expect(await screen.findByLabelText("Name")).toHaveProperty("value", "Hill Hall");
  click("Save");
  await isSaved();
  expect(now.subjects.at(-1)).toMatchObject({ name: "Hill Hall", kind: "place" });
});

// --- what is known of it

const group = (name: string | RegExp) => within(screen.getByRole("group", { name }));
const put = (name: string, label: string, value: string) => {
  fireEvent.change(group(name).getByLabelText(label), { target: { value } });
};
const factKinds = () =>
  group("Add a fact:")
    .getAllByRole("button")
    .map((one) => one.textContent);

test("facts and a long text are saved with the rest, and nothing asks for them", async () => {
  const { find, reload } = await open(thomas.id);
  expect(factKinds()).toEqual(["Born", "Died", "Role", "Something else"]);
  click("Role");
  expect(group("Role").getByLabelText("What the role was")).toBe(document.activeElement);
  put("Role", "What the role was", "Miller");
  put("Role", "From", "about 1950");
  put("Role", "To", "1960");
  click("Born");
  put("Born", "Date", "5/3/1901");
  expect(group("Born").getByText("Read as May 3, 1901")).toBeTruthy();
  expect(screen.queryByText("Read as 1960")).toBeNull(); // which it says already
  type("Biography", "Born near the river.\n\nHe wrote letters. ");
  await reload();
  await screen.findByText("Not saved yet");
  click("Save");
  await isSaved();
  expect(find(thomas.id).facts).toMatchObject({
    story: "Born near the river.\n\nHe wrote letters.",
    rows: [
      { kind: "born", from: { "date-parts": [[1901, 5, 3]] }, to: null },
      { kind: "role", words: "Miller", from: { circa: true }, to: { "date-parts": [[1960]] } },
    ],
  });
});

test("a place and a thing have facts of their own, and none is lost with the kind", async () => {
  const { find } = await open(known.id, [known]);
  type("Kind", "place");
  expect(factKinds()).toEqual(["Address", "In use", "Used for", "Something else"]);
  expect(screen.getByLabelText("History")).toHaveProperty("value", known.facts?.story);
  expect(group("Born").getByLabelText("Date")).toHaveProperty("value", "about May 1901");
  type("Kind", "publication");
  expect(factKinds()).toEqual(["Date", "Where it is now", "Something else"]);
  click("Save");
  await isSaved();
  expect(find(known.id)).toMatchObject({ kind: "thing", facts: known.facts });
});

test("a fact is taken out, and the focus stays among them", async () => {
  const { find } = await open(known.id, [known]);
  click("Remove Born");
  expect(group("Role").getByLabelText("What the role was")).toBe(document.activeElement);
  click("Remove Role");
  expect(document.activeElement?.textContent).toBe("Born");
  type("Biography", "");
  click("Save");
  await isSaved();
  expect(find(known.id).facts).toEqual({});
});

test("a fact names its source from the library, and leads there", async () => {
  const { find } = await open(known.id, [known]);
  click("Name its source for Born");
  const dialog = within(screen.getByRole("dialog", { name: "Which source says so?" }));
  fireEvent.click(await dialog.findByRole("option", { name: new RegExp(titleOf(rivers)) }));
  expect(screen.queryByRole("dialog")).toBeNull();
  const link = await group("Born").findByRole("link", { name: titleOf(rivers) });
  expect(link.getAttribute("href")).toBe(`/sources/${rivers.id}`);
  expect(group("Born").getByLabelText("Pages")).toBe(document.activeElement);
  put("Born", "Pages", "12–14");
  click("Save");
  await isSaved();
  expect(find(known.id).facts?.rows?.[0]).toMatchObject({ source_id: rivers.id, pages: "12–14" });
  click("Take it off as the source of Born");
  click("Save");
  await waitFor(() => {
    expect(find(known.id).facts?.rows?.[0]).toMatchObject({ source_id: null, pages: "" });
  });
  click("Earlier versions");
  expect(await screen.findByText(new RegExp(`Source: ${titleOf(rivers)}.*12–14`))).toBeTruthy();
});

test("the pages are those of the source, so they go when it is another one", async () => {
  await open(known.id, [known]);
  const choose = async (at: typeof rivers) => {
    click(/^(Name its source|Choose another source) for Born$/);
    const dialog = within(screen.getByRole("dialog", { name: "Which source says so?" }));
    fireEvent.click(await dialog.findByRole("option", { name: new RegExp(titleOf(at)) }));
  };
  const pages = () => group("Born").getByLabelText<HTMLInputElement>("Pages").value;
  await choose(rivers);
  put("Born", "Pages", "12–14");
  await choose(rivers);
  expect(pages()).toBe("12–14");
  await choose(cafe);
  expect(pages()).toBe("");
});

test("the list is read once for a page that is opened directly", async () => {
  const { server } = await open(thomas.id);
  await screen.findByText("No place is tagged with them yet.");
  await settle();
  expect(server.count("GET /subjects")).toBe(1);
});

test("the list is read again for the next person, who is reached by a link", async () => {
  const { server } = await open(thomas.id, some, me, [link(thomas, zoe, "spouse")]);
  fireEvent.click(await screen.findByRole("link", { name: "Šimek, Zoë" }));
  await waitFor(() => {
    expect(heading()).toBe("Šimek, Zoë");
  });
  await settle();
  expect(server.count("GET /subjects")).toBe(2);
});

const familyStays = /^Family links show on the one that stays\./;
const wouldHave = /would then have a family/;

test("before a merge it is said what becomes of family links, if there are any", async () => {
  const place = { ...hill, name: "Hill Street Hall" };
  await open(zoe.id, [thomas, zoe, place, gone], me, [link(gone, zoe, "parent")]);
  click("Merge with another");
  click(/^Avery, Thomas/);
  expect(await screen.findByText(familyStays)).toBeTruthy();
  expect(screen.queryByText(wouldHave)).toBeNull();
  click("Choose another");
  click(/^Hill Street Hall/);
  expect(screen.queryByText(wouldHave)).toBeNull();
  click("The other way around");
  expect(
    screen.getByText(/“Hill Street Hall” is a place, and would then have a family/),
  ).toBeTruthy();
});

test("a merge without family links says nothing of them", async () => {
  const { server } = await open(zoe.id);
  await waitFor(() => {
    expect(server.count("GET /subjects/links")).toBe(1);
  });
  click("Merge with another");
  click(/^Hill Street Hall/);
  await waitFor(() => {
    expect(server.count("GET /subjects/links")).toBe(2);
  });
  await settle();
  expect(screen.queryByText(familyStays)).toBeNull();
  expect(screen.queryByText(wouldHave)).toBeNull();
});

test("a source that is no longer there takes nothing of the fact with it", async () => {
  const rows = (known.facts?.rows ?? []).map((row) => ({ ...row, source_id: 9999, pages: "4" }));
  const { find } = await open(known.id, [{ ...known, facts: { rows } }]);
  expect(await screen.findAllByText("one that is no longer in your library")).toHaveLength(2);
  type("Private notes", "Look for it.");
  click("Save");
  await isSaved();
  expect(find(known.id).facts?.rows).toEqual(rows);
});

test("a fact that is too long is said and gone to", async () => {
  const { server } = await open(known.id, [known]);
  put("Role", "What the role was", "x".repeat(501));
  click("Save");
  await settle();
  expect(document.activeElement).toBe(group("Role").getByLabelText("What the role was"));
  expect(screen.getByText(/“Facts” needs a look/)).toBeTruthy();
  expect(server.calls).not.toContain(`PUT /subjects/${known.id}`);
});

test("facts changed in two places are shown side by side in words", async () => {
  const { save, find } = await open(known.id, [known]);
  put("Role", "What the role was", "Baker");
  save(known.id, { facts: {} });
  click("Save");
  const dialog = within(await screen.findByRole("dialog"));
  const said = dialog.getByText("Facts").parentElement?.textContent;
  expect(said).toContain("Yours: Born: about May 1901, Springfield");
  expect(said).toContain("Role: 1920 to 1931, Baker");
  expect(said).toContain("The other: nothing");
  fireEvent.click(dialog.getByRole("button", { name: "Keep mine" }));
  await isSaved();
  expect(find(known.id).facts?.rows).toHaveLength(2);
});

test("what is known of one that was removed can still be read", async () => {
  const [born] = known.facts?.rows ?? [];
  if (born === undefined) throw new Error("no fact");
  const rows = [{ ...born, source_id: rivers.id, pages: "12" }];
  await open(known.id, [{ ...known, removed: true, facts: { ...known.facts, rows } }]);
  expect(screen.getByText("about May 1901, Springfield")).toBeTruthy();
  expect(await screen.findByRole("link", { name: titleOf(rivers) })).toBeTruthy();
  expect(screen.getByText(known.facts?.story ?? "")).toBeTruthy();
});

// --- merging

const facts = (name: string) => screen.getByRole("region", { name }).textContent;

test("two are shown side by side before they are merged, and can be taken apart again", async () => {
  const { server, find } = await open(thomas.id);
  click("Merge with another");
  const find_ = "Find the other one";
  // It is not offered to itself, nor are those that are gone.
  type(find_, "avery");
  expect(screen.getByText("Nothing else in the list has these words.")).toBeTruthy();
  type(find_, "zoe simek");
  click(/^Šimek, Zoë/);
  expect(facts("This one stays")).toContain("Avery, Thomas");
  expect(facts("This one stays")).toContain("Brother Avery");
  expect(facts("This one goes into it")).toContain("Šimek, Zoë");
  click("The other way around");
  expect(facts("This one stays")).toContain("Šimek, Zoë");
  expect(facts("This one goes into it")).toContain("Ask the library for his letters.");
  expect(server.calls.filter((call) => call.endsWith("/merge"))).toEqual([]);
  click("Merge");
  await screen.findByText("“Avery, Thomas” is merged into this one now.");
  expect(location.pathname).toBe(`/people/${zoe.id}`);
  expect(heading()).toBe("Šimek, Zoë");
  expect(find(thomas.id).merged_into).toBe(zoe.id);
  expect((await screen.findAllByLabelText("Other name"))[0]).toHaveProperty(
    "value",
    "Avery, Thomas",
  );

  const merged = within(screen.getByRole("region", { name: "Merged into this one" }));
  expect(merged.getAllByRole("link").map((one) => one.textContent)).toEqual([
    ...["Avery, Thomas", "Avery, Tommy"], // the second went into the first before
  ]);
  click("Take apart again Avery, Thomas");
  await screen.findByText(/“Avery, Thomas” is in the list again, as it was before/);
  expect(find(thomas.id).merged_into).toBeNull();
  expect(screen.queryByRole("region", { name: "Merged into this one" })).toBeNull();
});

test("one that was merged says into which, over all of a chain, and can be taken apart", async () => {
  const chain = [{ ...thomas, merged_into: zoe.id }, zoe, tommy];
  const { find } = await open(tommy.id, chain);
  expect(screen.queryByLabelText("Name")).toBeNull();
  const into = screen.getByRole("link", { name: "Šimek, Zoë" });
  expect(into.getAttribute("href")).toBe(`/people/${zoe.id}`);
  click("Take apart again");
  await screen.findByLabelText("Name");
  expect(find(tommy.id).merged_into).toBeNull();
  expect(screen.getByText(/What “Šimek, Zoë” has from it is still there/)).toBeTruthy();
});

test("changes that are not saved come before merging", async () => {
  await open(thomas.id);
  type("Name", "Mine");
  expect(screen.queryByRole("button", { name: "Merge with another" })).toBeNull();
  expect(screen.getByText(/Save or discard your changes before you merge/)).toBeTruthy();
});

test("two with too many names together are not merged, and it says why", async () => {
  const named = (from: number, many: number) =>
    Array.from({ length: many }, (_, at) => ({ name: `Name ${from + at}`, points: false }));
  const one = subject("One", { others: named(0, 30) });
  const two = subject("Two", { others: named(29, 21) });
  await open(one.id, [one, two]);
  click("Merge with another");
  click(/^Two/);
  // 30 of one, 20 that are new, and the name itself.
  expect(screen.getByText(/they would have 51 other names/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Merge" })).toBeNull();
});

test("the focus is on what was done from the moment that it is said", async () => {
  await open(thomas.id);
  const apart = button("Take apart again Avery, Tommy");
  apart.focus();
  const had: boolean[] = [];
  // Told as soon as the page has changed, before anything that React does later.
  const watcher = new MutationObserver(() => {
    const said = screen.queryByText(/is in the list again, as it was before/);
    if (said !== null) had.push(document.activeElement?.className === "subject-done");
  });
  watcher.observe(document.body, { childList: true, subtree: true });
  fireEvent.click(apart);
  await screen.findByText(/is in the list again, as it was before/);
  watcher.disconnect();
  expect(had[0]).toBe(true);
});

test("a refused merge says why and changes nothing", async () => {
  const { server } = await open(thomas.id);
  server.routes[`POST /subjects/${zoe.id}/merge`] = { status: 409, error: "note_too_long" };
  click("Merge with another");
  click(/^Šimek, Zoë/);
  click("Merge");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Shorten the notes of one of them");
  server.routes[`POST /subjects/${zoe.id}/merge`] = { status: 409, error: "subject_removed" };
  click("Merge");
  await waitFor(() => {
    expect(screen.getByRole("alert").textContent).toContain("cannot be merged as they are now");
  });
  expect(location.pathname).toBe(`/people/${thomas.id}`);
});

/** To the two side by side, with this one to stay. */
const compare = () => {
  click("Merge with another");
  click(/^Šimek, Zoë/);
};

test("the two stay on the screen until they are merged and the list is read again", async () => {
  const { server, routes } = await open(thomas.id);
  compare();
  await settle();
  const read = routes["GET /subjects"] as () => object;
  let answer: () => void = () => undefined;
  const waits = new Promise<void>((resolve) => (answer = resolve));
  const before = server.count("GET /subjects");
  server.routes["GET /subjects"] = () => waits.then(read);
  click("Merge");
  await waitFor(() => {
    expect(server.count("GET /subjects")).toBe(before + 1);
  });
  await settle();
  expect(screen.getByRole("dialog", { name: "Merge these two?" })).toBeTruthy();
  expect(facts("This one goes into it")).toContain("Šimek, Zoë");
  answer();
  await screen.findByText("“Šimek, Zoë” is merged into this one now.");
  expect(screen.queryByRole("dialog")).toBeNull();
});

const hasFocus = (words: RegExp) =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toMatch(words);
  });

test("the focus goes to what is said after merging and taking apart, and only then", async () => {
  await open(thomas.id);
  compare();
  click("The other way around");
  click("Merge");
  await hasFocus(/^“Avery, Thomas” is merged into this one now/);
  expect(heading()).toBe("Šimek, Zoë");
  // It comes with the form, a moment after what is said.
  fireEvent.click(await screen.findByRole("button", { name: "Take apart again Avery, Thomas" }));
  await hasFocus(/^“Avery, Thomas” is in the list again/);
  // It was about that visit.
  fireEvent.click(screen.getByRole("link", { name: "All people and places" }));
  fireEvent.click(await screen.findByRole("link", { name: "Šimek, Zoë" }));
  await hasFocus(/^Šimek, Zoë$/);
  expect(screen.queryByText(/is in the list again/)).toBeNull();
});

test("the focus goes to what is said on the page of one that was taken apart", async () => {
  await open(tommy.id);
  click("Take apart again");
  await hasFocus(/^This is in the list again/);
});

test("a merge refused for names that this page does not know of names the limit, and reads again", async () => {
  const { server, save } = await open(thomas.id);
  compare();
  await settle();
  const others = Array.from({ length: 50 }, (_, at) => ({ name: `Name ${at}`, points: false }));
  save(zoe.id, { others });
  server.routes[`POST /subjects/${zoe.id}/merge`] = { status: 409, error: "cannot_merge" };
  click("Merge");
  expect((await screen.findByRole("alert")).textContent).toContain("more than 50 other names");
  expect(await screen.findByText(/they would have 53 other names/)).toBeTruthy();
});

test("why a merge was refused is still said when the other one is gone from the list", async () => {
  const { server, put } = await open(thomas.id);
  compare();
  await settle();
  put(zoe.id, { removed: true });
  server.routes[`POST /subjects/${zoe.id}/merge`] = { status: 409, error: "subject_removed" };
  click("Merge");
  await screen.findByLabelText("Find the other one");
  expect(screen.getByRole("alert").textContent).toContain("cannot be merged as they are now");
  expect(screen.queryByRole("button", { name: /^Šimek, Zoë/ })).toBeNull();
});

test("one that was merged meanwhile is not removed, and the page says so", async () => {
  const { server, put } = await open(zoe.id);
  put(zoe.id, { merged_into: thomas.id });
  server.routes[`POST /subjects/${zoe.id}/remove`] = { status: 409, error: "subject_removed" };
  click("Remove");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("so it was not removed");
  expect(alert.textContent).not.toContain("saved");
  expect(await screen.findByText(/so it is no longer in the list by itself/)).toBeTruthy();
});

test("if the list cannot be read after a merge, the page says that it may be out of date", async () => {
  const { server } = await open(thomas.id);
  compare();
  await settle();
  server.routes["GET /subjects"] = { status: 503, error: "busy" };
  click("Merge");
  await screen.findByText("“Šimek, Zoë” is merged into this one now.");
  expect(screen.getByText(/^This page may be out of date\. The server is busy/)).toBeTruthy();
});
