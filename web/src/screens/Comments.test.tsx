import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { comment, HOME } from "../comments/sample";
import { shared } from "../sharing/sample";
import { fakeServer, me } from "../testing";
import { sample } from "../writing/sample";

const site = { public_origin: "https://book.example.org" };
const LIST = "GET /sharing/comments";

type Routes = Parameters<typeof fakeServer>[0];
function open(path: string, routes: Routes = {}, who: object = me) {
  history.replaceState(null, "", path);
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": sample(),
    "GET /sources": [],
    "GET /subjects": [],
    "GET /sharing": { parts: [], passwords: [] },
    [LIST]: { comments: [] },
    ...routes,
  });
  render(<App origin={site.public_origin} site={site} />);
  return server;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const card = (name: string) => screen.findByRole("article", { name });
const inCard = async (name: string) => within(await card(name));
const names = () =>
  screen.queryAllByRole("article").map((one) => within(one).getByRole("heading").textContent);
const refused = (error: string, status = 409) => ({ error, status });
const dealt = { dealt_with_at: "2026-12-29T12:00:00Z" };

const some = [
  comment(1, { name: "Ann Lee", is_whole: true, words: "", before: "", after: "", place: null }),
  comment(2, { name: "Ben Ode" }),
  comment(3, { name: "Cara Fox", ...dealt }),
  comment(4, { name: "Dan Roe", part: HOME, is_gone: true, place: null }),
  comment(5, { name: "Eve Kay", part: null, part_title: "The old barn", place: null }),
];

// --- the list

test("only an admin has the page", async () => {
  const server = open("/sharing/comments", {}, { ...me, role: "contributor" });
  await screen.findByRole("heading", { name: "There is no page here" });
  expect(server.count(LIST)).toBe(0);
});

test("those that wait come first by part, and the others are folded away", async () => {
  open("/sharing/comments", { [LIST]: { comments: some } });
  await card("Ann Lee");
  expect(names()).toEqual(["Ann Lee", "Ben Ode", "Dan Roe", "Eve Kay"]);
  const groups = screen.getAllByRole("heading", { level: 2 }).map((one) => one.textContent);
  expect(groups).toEqual(["A rented hall", "Finding a home", "No longer shared"]);
  expect((await inCard("Ann Lee")).getByText("About the whole part")).toBeTruthy();
  const about = (await inCard("Ben Ode")).getByText("folding chairs");
  expect(about.parentElement?.textContent).toBe(
    "eleven people carried folding chairs into a hall.",
  );
  expect((await inCard("Dan Roe")).getByText(/no longer in the published text/)).toBeTruthy();
  expect((await inCard("Eve Kay")).getByText("In “The old barn”")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: /^Open the text ?of Finding a home$/ }).getAttribute("href"),
  ).toBe("/write/11#findingahome");
  fireEvent.click(button("1 comment dealt with"));
  expect(names()).toContain("Cara Fox");
});

test("only those on one part", async () => {
  open("/sharing/comments?part=2", { [LIST]: { comments: some } });
  await card("Dan Roe");
  expect(names()).toEqual(["Dan Roe"]);
  expect(screen.getByText("Here are only those on “Finding a home”.")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "All comments" }));
  await card("Ann Lee");
  expect(document.activeElement?.tagName).toBe("H1");
});

test("a comment is only text", async () => {
  const said = "<b>One</b>\n<img src=x onerror=alert(1)>";
  open("/sharing/comments", { [LIST]: { comments: [comment(1, { name: "<i>Ann</i>", said })] } });
  const own = await card("<i>Ann</i>");
  expect(own.querySelector(".comment-said")?.textContent).toBe(said);
  expect(own.querySelector("b, i, img")).toBeNull();
});

test("it is asked for again when the window is shown, and stays if that fails", async () => {
  const server = open("/sharing/comments", { [LIST]: { comments: some.slice(0, 1) } });
  await card("Ann Lee");
  server.routes[LIST] = { comments: some.slice(0, 2) };
  fireEvent(document, new Event("visibilitychange"));
  await card("Ben Ode");
  server.routes[LIST] = refused("server_error", 500);
  fireEvent(document, new Event("visibilitychange"));
  await screen.findByText(/This list may be out of date/);
  expect(names()).toEqual(["Ann Lee", "Ben Ode"]);
});

test("without any, and when they cannot be read", async () => {
  const server = open("/sharing/comments", { [LIST]: refused("server_error", 500) });
  await screen.findByText(/^The comments could not be looked up/);
  server.routes[LIST] = { comments: [] };
  fireEvent.click(button("Try again"));
  await screen.findByText(/^There are no comments yet/);
});

// --- what is done with one

test("dealt with, and the focus goes to the next one", async () => {
  const [, second] = some;
  const server = open("/sharing/comments", {
    [LIST]: { comments: some },
    "POST /sharing/comments/2/dealt-with": { ...second, ...dealt },
  });
  const done = (await inCard("Ben Ode")).getByRole("button", { name: /^Dealt with/ });
  done.focus();
  fireEvent.click(done);
  await waitFor(() => {
    expect(names()).not.toContain("Ben Ode");
  });
  expect(server.bodies["POST /sharing/comments/2/dealt-with"]).toEqual({ dealt_with: true });
  expect(server.names["POST /sharing/comments/2/dealt-with"]).toBe("a");
  expect(document.activeElement?.textContent).toBe("Dan Roe");
  fireEvent.click(button("2 comments dealt with"));
  server.routes["POST /sharing/comments/2/dealt-with"] = second ?? null;
  fireEvent.click((await inCard("Ben Ode")).getByRole("button", { name: /^Not dealt with/ }));
  await screen.findByRole("button", { name: "1 comment dealt with" });
  expect(server.bodies["POST /sharing/comments/2/dealt-with"]).toEqual({ dealt_with: false });
});

test("before a comment is deleted the card asks", async () => {
  const server = open("/sharing/comments", {
    [LIST]: { comments: some.slice(0, 1) },
    "DELETE /sharing/comments/1": refused("server_error", 500),
  });
  const own = await inCard("Ann Lee");
  fireEvent.click(own.getByRole("button", { name: /^Delete/ }));
  expect(document.activeElement).toBe(own.getByRole("button", { name: "Keep it" }));
  fireEvent.click(own.getByRole("button", { name: "Keep it" }));
  expect(document.activeElement).toBe(own.getByRole("button", { name: /^Delete/ }));
  expect(server.count("DELETE /sharing/comments/1")).toBe(0);

  fireEvent.click(own.getByRole("button", { name: /^Delete/ }));
  fireEvent.click(own.getByRole("button", { name: "Delete" }));
  await own.findByText(/^The comment was not deleted/);
  // By now somebody else has.
  server.routes["DELETE /sharing/comments/1"] = refused("not_found", 404);
  own.getByRole("button", { name: "Delete" }).focus();
  fireEvent.click(own.getByRole("button", { name: "Delete" }));
  await screen.findByText(/^There are no comments yet/);
  expect(document.activeElement?.tagName).toBe("H1");
});

const REPLY = "POST /sharing/comments/1/replies";
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your reply" });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const keyOf = (body: unknown) => (body as { key: string }).key;

test("a reply that was not sent stays, and is sent again as the same one", async () => {
  const [first] = some;
  const server = open("/sharing/comments", {
    [LIST]: { comments: some.slice(0, 1) },
    [REPLY]: refused("unavailable", 503),
  });
  const own = await inCard("Ann Lee");
  fireEvent.click(own.getByRole("button", { name: /^Reply/ }));
  expect(document.activeElement).toBe(field());
  fireEvent.click(button("Send"));
  expect(own.getByText("Type your reply first.")).toBeTruthy();
  expect(server.count(REPLY)).toBe(0);

  type("Yes.\nEleven. ");
  fireEvent.click(button("Send"));
  await own.findByText(/^No answer came/);
  expect(field().value).toBe("Yes.\nEleven. ");
  const { key, said } = server.bodies[REPLY] as { key: string; said: string };
  expect(said).toBe("Yes.\nEleven.");
  expect(key).toMatch(/^[0-9a-f-]{36}$/);

  const replies = [{ id: 9, said, written_at: "2026-12-30T12:00:00Z" }];
  server.routes[REPLY] = { ...first, replies };
  fireEvent.click(button("Send"));
  await own.findByText("You replied, December 30, 2026");
  expect(keyOf(server.bodies[REPLY])).toBe(key);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(document.activeElement).toBe(own.getByRole("button", { name: /^Reply/ }));
  expect(own.getByText("Your reply was sent.")).toBeTruthy();

  server.routes["DELETE /sharing/comments/1/replies/9"] = first ?? null;
  fireEvent.click(own.getByRole("button", { name: /^Delete reply/ }));
  fireEvent.click(own.getByRole("button", { name: "Delete" }));
  await waitFor(() => {
    expect(own.queryByText(/^You replied/)).toBeNull();
  });
});

test("other words are another reply, once the first may have arrived", async () => {
  const server = open("/sharing/comments", {
    [LIST]: { comments: some.slice(0, 1) },
    [REPLY]: refused("unavailable", 503),
  });
  fireEvent.click((await inCard("Ann Lee")).getByRole("button", { name: /^Reply/ }));
  type("Yes.");
  fireEvent.click(button("Send"));
  await screen.findByText(/^No answer came/);
  const key = keyOf(server.bodies[REPLY]);
  type("Yes, eleven.");
  expect(screen.queryByText(/^No answer came/)).toBeNull();
  fireEvent.click(button("Send"));
  await screen.findByText(/^No answer came/);
  expect(keyOf(server.bodies[REPLY])).not.toBe(key);
});

test("a second press sends nothing, and what is typed meanwhile stays", async () => {
  const [first] = some;
  let answer: (one: object) => void = () => undefined;
  const server = open("/sharing/comments", {
    [LIST]: { comments: some.slice(0, 1) },
    [REPLY]: () => new Promise((resolve) => (answer = resolve)),
  });
  fireEvent.click((await inCard("Ann Lee")).getByRole("button", { name: /^Reply/ }));
  type("Yes.");
  fireEvent.click(button("Send"));
  fireEvent.click(button("Send"));
  type("Yes. And one more thing");
  await waitFor(() => {
    expect(server.count(REPLY)).toBe(1);
  });
  act(() => {
    answer({ ...first, replies: [{ id: 9, said: "Yes.", written_at: "2026-12-30T12:00:00Z" }] });
  });
  await screen.findByText(/^You replied/);
  expect(field().value).toBe("Yes. And one more thing");
});

test("a reply that was begun is there again after the page was closed", async () => {
  const routes = { [LIST]: { comments: some.slice(0, 1) } };
  open("/sharing/comments", routes);
  fireEvent.click((await inCard("Ann Lee")).getByRole("button", { name: /^Reply/ }));
  type("Not yet");
  fireEvent.click(button("Not now"));
  expect(screen.queryByRole("textbox")).toBeNull();
  document.body.innerHTML = "";
  open("/sharing/comments", routes);
  fireEvent.click(
    (await inCard("Ann Lee")).getByRole("button", { name: /^Go on with your reply/ }),
  );
  expect(field().value).toBe("Not yet");
});

test("a list that was asked for before a change does not undo it", async () => {
  const [, second] = some;
  const done = { ...second, ...dealt };
  let answer: (one: object) => void = () => undefined;
  const server = open("/sharing/comments", {
    [LIST]: { comments: some },
    "POST /sharing/comments/2/dealt-with": done,
  });
  await card("Ben Ode");
  server.routes[LIST] = () => new Promise((resolve) => (answer = resolve));
  fireEvent(document, new Event("visibilitychange"));
  fireEvent.click((await inCard("Ben Ode")).getByRole("button", { name: /^Dealt with/ }));
  await screen.findByRole("button", { name: "2 comments dealt with" });
  server.routes[LIST] = { comments: some.map((one) => (one.id === 2 ? done : one)) };
  act(() => {
    answer({ comments: some });
  });
  await waitFor(() => {
    expect(server.count(LIST)).toBe(3);
  });
  await screen.findByRole("button", { name: "2 comments dealt with" });
});

// --- the way there

test("Sharing says how many wait, in all and for each part", async () => {
  open("/sharing", {
    "GET /sharing": {
      parts: [shared(1, 11, { audience: "guests", open_comments: 2 }), shared(2, 13)],
      passwords: [],
    },
    [LIST]: { comments: some },
  });
  const all = await screen.findByRole("link", { name: "4 comments wait for you" });
  expect(all.getAttribute("href")).toBe("/sharing/comments");
  const own = screen.getByRole("link", { name: /^2 comments ?on 1. A rented hall$/ });
  expect(own.getAttribute("href")).toBe("/sharing/comments?part=1");
  expect(screen.getAllByRole("link", { name: /comment/ })).toHaveLength(2);
});

test("Sharing says nothing of comments where there are none", async () => {
  const server = open("/sharing", { "GET /sharing": { parts: [shared(1, 11)], passwords: [] } });
  await screen.findByText(/^Published/);
  await waitFor(() => {
    expect(server.count(LIST)).toBe(1);
  });
  expect(screen.queryByText(/comment/)).toBeNull();
});

test("the way to those that are dealt with stays", async () => {
  open("/sharing", { [LIST]: { comments: [comment(3, dealt)] } });
  await screen.findByRole("link", { name: "Comments that are dealt with" });
});
