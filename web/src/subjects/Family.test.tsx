import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { sourcesModel } from "../sources/sample";
import { fakeServer, me } from "../testing";
import { forgetHere } from "./drafts";
import { gone, hill, link, some, subject, subjectsModel, thomas, tommy, zoe } from "./sample";
import type { FamilyLink } from "./types";

const site = { public_origin: "https://book.example.org" };
const ruth = subject("Avery, Ruth");
const all = [...some, ruth];

beforeEach(forgetHere);

async function open(at: number, links: FamilyLink[] = []) {
  history.replaceState(null, "", `/people/${at}`);
  const model = subjectsModel(all, links);
  const server = fakeServer({ "GET /me": me, ...sourcesModel().routes, ...model.routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return { ...model, server };
}

const family = () => screen.findByRole("region", { name: "Family" });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
/** Each line, without its button. */
const lines = async () =>
  within(await family())
    .queryAllByRole("listitem")
    .map((line) => line.textContent.replace(/Take off.*/, ""));
const isSaid = (...said: string[]) =>
  waitFor(async () => {
    expect(await lines()).toEqual(said);
  });
const pick = async (name: RegExp) => {
  fireEvent.click(await screen.findByRole("option", { name }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
};

const links = [
  link(ruth, thomas, "parent"),
  link(thomas, zoe, "other", "godfather of"),
  link(gone, thomas, "spouse"),
];

test("a link is read from both sides, and one who was removed is shown as removed", async () => {
  await open(thomas.id, links);
  const his = ["Child of Avery, Ruth", "Married to Poe, Cy removed", "Godfather of Šimek, Zoë"];
  await isSaid(...his);
  fireEvent.click(within(await family()).getByRole("link", { name: "Šimek, Zoë" }));
  await isSaid("Avery, Thomas is godfather of this person");
  fireEvent.click(within(await family()).getByRole("link", { name: "Avery, Thomas" }));
  await isSaid(...his);
  fireEvent.click(within(await family()).getByRole("link", { name: "Avery, Ruth" }));
  await isSaid("Parent of Avery, Thomas");
});

test("a place has no family, and one without any has only the ways to add it", async () => {
  await open(hill.id);
  await screen.findByRole("heading", { name: "Where the book names it" });
  expect(screen.queryByRole("region", { name: "Family" })).toBeNull();
});

test("a parent is found and linked, and only people are offered", async () => {
  const { server } = await open(thomas.id);
  expect(within(await family()).queryByRole("list")).toBeNull();
  click("Parent");
  const dialog = await screen.findByRole("dialog", { name: "Add a parent of Thomas Avery" });
  const found = within(dialog);
  expect(document.activeElement).toBe(found.getByLabelText("Find a person"));
  const names = () =>
    found.getAllByRole("option").map((one) => one.querySelector("b")?.textContent);
  // Neither this one, nor one who was removed or merged.
  expect(names()).toEqual(["Avery, Ruth", "Šimek, Zoë"]);
  expect(found.queryByRole("button", { name: "New place" })).toBeNull();
  await pick(/Avery, Ruth/);
  expect(server.bodies["POST /subjects/links"]).toEqual({
    ...{ from_id: ruth.id, to_id: thomas.id, kind: "parent", words: "" },
  });
  await isSaid("Child of Avery, Ruth");
  click("Child");
  await pick(/Šimek/);
  expect(server.bodies["POST /subjects/links"]).toMatchObject({
    ...{ from_id: thomas.id, to_id: zoe.id },
  });
});

test("another link has its own words", async () => {
  const { server } = await open(thomas.id);
  await family();
  click("Someone else");
  const words = await screen.findByLabelText("What Thomas Avery is to them");
  expect(document.activeElement).toBe(words);
  fireEvent.click(screen.getByRole("option", { name: /Avery, Ruth/ }));
  expect(screen.getByText("Write first what they are to each other.")).toBeTruthy();
  expect(document.activeElement).toBe(words);
  expect(server.count("POST /subjects/links")).toBe(0);
  fireEvent.change(words, { target: { value: " teacher  of " } });
  await pick(/Avery, Ruth/);
  await isSaid("Teacher of Avery, Ruth");
});

test("a relative is made on the spot", async () => {
  const { server, now } = await open(thomas.id);
  await family();
  click("Brother or sister");
  fireEvent.change(await screen.findByLabelText("Find a person"), {
    target: { value: "Joan Avery" },
  });
  click("New person");
  expect(screen.getByLabelText<HTMLInputElement>("Name", { selector: "dialog input" }).value).toBe(
    "Avery, Joan",
  );
  click("Save and add");
  await isSaid("Brother or sister of Avery, Joan");
  expect(server.bodies["POST /subjects"]).toMatchObject({ kind: "person", name: "Avery, Joan" });
  expect(now.links).toHaveLength(1);
});

test("why it was refused is said in the dialog, which stays", async () => {
  const { server } = await open(thomas.id);
  await family();
  server.routes["POST /subjects/links"] = { status: 409, error: "parent_circle" };
  click("Child");
  fireEvent.click(await screen.findByRole("option", { name: /Avery, Ruth/ }));
  expect(await screen.findByText(/a parent of their own parent/)).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("the focus is on Undo from the moment that it is there", async () => {
  await open(thomas.id, links);
  const takeOff = await screen.findByRole("button", { name: "Take off Child of Avery, Ruth" });
  takeOff.focus();
  const had: (string | null | undefined)[] = [];
  // Told as soon as the page has changed, before anything that React does later.
  const watcher = new MutationObserver(() => {
    if (screen.queryByRole("button", { name: "Undo" }) !== null)
      had.push(document.activeElement?.textContent);
  });
  watcher.observe(document.body, { childList: true, subtree: true });
  fireEvent.click(takeOff);
  await screen.findByRole("button", { name: "Undo" });
  watcher.disconnect();
  expect(had[0]).toBe("Undo");
});

test("a link that is taken off can be brought back", async () => {
  const { server } = await open(thomas.id, links);
  await family();
  fireEvent.click(await screen.findByRole("button", { name: "Take off Child of Avery, Ruth" }));
  const undo = await screen.findByRole("button", { name: "Undo" });
  expect(document.activeElement).toBe(undo);
  expect(await lines()).toHaveLength(2);
  fireEvent.click(undo);
  await waitFor(async () => {
    expect(await lines()).toHaveLength(3);
  });
  // As it was stored, which may name one who was merged since.
  expect(server.bodies["POST /subjects/links/put-back"]).toEqual({
    links: [{ from_id: ruth.id, to_id: thomas.id, kind: "parent", words: "" }],
    newest: links[2]?.id,
  });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("the family is read again when a change was refused", async () => {
  const { server, now } = await open(thomas.id, links);
  await screen.findByRole("button", { name: "Take off Child of Avery, Ruth" });
  const refused = { status: 409, error: "parent_circle" };
  click("Take off Child of Avery, Ruth");
  await screen.findByRole("button", { name: "Undo" });
  server.routes["POST /subjects/links/put-back"] = refused;
  now.links = links.slice(2); // someone else took another one off
  click("Undo");
  expect(
    await screen.findByText(/^Someone would then be .*Take off the parent or child/),
  ).toBeTruthy();
  await isSaid("Married to Poe, Cy removed");
  server.routes[`DELETE /subjects/links/${links[2]?.id}`] = { status: 500, error: "server_error" };
  now.links = links.slice(1);
  click(/^Take off Married/);
  await isSaid("Married to Poe, Cy removed", "Godfather of Šimek, Zoë");
  server.routes["POST /subjects/links"] = refused;
  now.links = links;
  click("Child");
  fireEvent.click(await screen.findByRole("option", { name: /Avery, Ruth/ }));
  await waitFor(async () => {
    expect(await lines()).toHaveLength(3);
  });
});

test("while the family is read the page says so", async () => {
  history.replaceState(null, "", `/people/${thomas.id}`);
  let answer: (links: object) => void = () => undefined;
  fakeServer({
    ...{ "GET /me": me, ...sourcesModel().routes, ...subjectsModel(all).routes },
    "GET /subjects/links": () => new Promise<object>((resolve) => (answer = resolve)),
  });
  render(<App origin={site.public_origin} site={site} />);
  const box = within(await family());
  expect(box.getByText("Looking for the family")).toBeTruthy();
  await waitFor(() => {
    answer({ links });
    expect(box.queryByText("Looking for the family")).toBeNull();
  });
  expect(await lines()).toHaveLength(3);
});

test("a family that cannot be read says so, and is asked for again", async () => {
  history.replaceState(null, "", `/people/${thomas.id}`);
  const model = subjectsModel(all, links);
  const server = fakeServer({
    ...{ "GET /me": me, ...sourcesModel().routes, ...model.routes },
    "GET /subjects/links": { status: 500, error: "server_error" },
  });
  render(<App origin={site.public_origin} site={site} />);
  const box = within(await family());
  expect(await box.findByText("The family could not be read.")).toBeTruthy();
  server.routes["GET /subjects/links"] = { links };
  fireEvent.click(box.getByRole("button", { name: "Try again" }));
  await waitFor(async () => {
    expect(await lines()).toHaveLength(3);
  });
});

test("one who was removed shows the family, and one who was merged leaves it to the other", async () => {
  await open(gone.id, links);
  await isSaid("Married to Avery, Thomas");
  expect(screen.queryByRole("button", { name: /^Take off|^Parent/ })).toBeNull();
});

test("one who was merged shows neither the family nor the places", async () => {
  await open(tommy.id, links);
  await screen.findByText(/^This was merged into/);
  expect(screen.queryByRole("region", { name: "Family" })).toBeNull();
  expect(screen.queryByRole("region", { name: /^Where the book/ })).toBeNull();
});
