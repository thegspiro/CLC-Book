import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeServer } from "../../testing";
import type { Own, OwnComment } from "./comments";
import { readDraft } from "./drafts";

const GET = "GET /read/the-flood";
const GET_OWN = "GET /read/the-flood/comments";
const POST = "POST /read/the-flood/comments";
const refused = (error: string, status: number) => ({ error, status });

const release = (lines: string[], audience = "guests", published_at = "2026-03-01T09:00:00Z") => ({
  ...{ title: "The Flood", audience, published_at },
  blocks: lines.map((s) => ({ t: "p", runs: [{ t: "text", s }] })),
});
const LINES = ["The river rose. The river fell.", "The river froze."];
const TEXT = LINES.join("\n");
const comment = (more: Partial<OwnComment> = {}): OwnComment => ({
  ...{ id: "seven", place: 4, is_gone: false, words: "river", name: "Ann", said: "Which one?" },
  ...{ written_at: "2026-03-02T09:00:00Z", replies: [] },
  ...more,
});

interface Body {
  key: string;
  name: string;
  said: string;
  words: string;
  before: string;
  after: string;
  place: number | null;
}

/** A server that keeps each comment once, as the real one does. */
function guests(given: Partial<Own> = {}, { signedIn = false } = {}) {
  const own: Own = { name: "", comments: [], can_write: !signedIn, ...given };
  const keys = new Map<string, OwnComment>();
  const bodies: Body[] = [];
  const take = (body: unknown) => {
    const { key, name, said, words, place } = body as Body;
    if (signedIn) return refused("guests_only", 403);
    if (name === "") return refused("name_missing", 422);
    bodies.push(body as Body);
    const before = keys.get(key);
    if (before && (before.said !== said || before.name !== name || before.words !== words))
      return refused("key_used", 409);
    const made = before ?? comment({ id: key, name, said, words, place });
    if (!keys.has(key)) own.comments = [...own.comments, made];
    keys.set(key, made);
    own.name = name;
    return made;
  };
  const server = fakeServer({
    "GET /read": { title: "Town", author: "", parts: [], is_guest: true, asks: true },
    [GET]: release(LINES),
    [GET_OWN]: () => own,
    [POST]: take,
    "POST /read/enter": null,
  });
  return { ...server, own, bodies, take };
}

const open = async () => {
  history.replaceState(null, "", "/read/the-flood");
  const site = { public_origin: "https://book.example.org" };
  const page = render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1, name: "The Flood" });
  return page;
};
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => {
  fireEvent.click(await button(name));
};
const said = () => screen.findByLabelText<HTMLTextAreaElement>("Your comment");
const named = () => screen.findByLabelText<HTMLInputElement>("Your name");
const type = async (words: string, name?: string) => {
  fireEvent.change(await said(), { target: { value: words } });
  if (name !== undefined) fireEvent.change(await named(), { target: { value: name } });
};
/** Selects units of one paragraph. */
const select = (line: number, from: number, to: number) => {
  const paragraph = document.querySelectorAll(".reader-text > p")[line];
  if (paragraph === undefined) throw new Error("no such paragraph");
  const nodes = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  const node = nodes.nextNode();
  if (node === null) throw new Error("no words");
  document.getSelection()?.setBaseAndExtent(node, from, node, to);
  document.dispatchEvent(new Event("selectionchange"));
};
const kept = () => readDraft("the-flood");
const marks = () => [...document.querySelectorAll("mark")].map((one) => one.textContent);
const shownWords = async () =>
  (await said()).closest("form")?.querySelector("blockquote")?.textContent;

test("a guest comments on words, with the second of three that are alike", async () => {
  const { bodies } = guests();
  await open();
  await button("Comment on the whole page");
  select(0, 20, 25);
  await press("Comment on these words");
  expect(document.activeElement).toBe(await said());
  expect(await shownWords()).toBe("river");
  expect(screen.getByText("Only the author sees this.")).toBeTruthy();
  expect(marks()).toEqual(["river"]);
  await type("Which year?", "Ann");
  await press("Send");
  const own = await button(/^Your comment on “river”$/);
  expect(bodies).toHaveLength(1);
  const { key, ...sent } = bodies[0] as Body;
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent).toEqual({
    ...{ name: "Ann", said: "Which year?", words: "river", place: 20 },
    ...{ before: TEXT.slice(0, 20), after: TEXT.slice(25) },
  });
  expect(document.activeElement).toBe(own);
  expect(screen.getByRole("status").textContent).toBe("Your comment was sent.");
  expect(kept()).toBeNull();
  // The name is there the next time.
  await press("Comment on the whole page");
  expect((await named()).value).toBe("Ann");
  expect((await said()).value).toBe("");
});

test("the whole page needs no selection", async () => {
  const { bodies } = guests();
  await open();
  await press("Comment on the whole page");
  await type("  I liked it.\n\u0002Very much.\t ", "Ann\u0007");
  await press("Send");
  await screen.findByRole("heading", { name: "Your comments" });
  expect(bodies[0]).toMatchObject({
    ...{ name: "Ann", said: "I liked it.\nVery much.", place: null },
    ...{ words: "", before: "", after: "" },
  });
  expect(document.activeElement).toBe(await button("Comment on the whole page"));
});

test("only a selection of words in the text is offered a comment", async () => {
  guests();
  await open();
  await button("Comment on the whole page");
  select(0, 4, 9);
  await button("Comment on these words");
  expect(screen.getByRole("status").textContent).toContain("Words are selected.");
  expect(document.activeElement?.tagName).not.toBe("BUTTON");
  fireEvent.keyDown(document.body, { key: "Tab" });
  expect(document.activeElement).toBe(await button("Comment on these words"));
  select(0, 3, 4);
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Comment on these words" })).toBeNull();
  });
  expect(screen.getByRole("status").textContent).toBe("");
});

test("too many words are said to be too many", async () => {
  const server = guests();
  server.routes[GET] = release(["a".repeat(1200)]);
  await open();
  await button("Comment on the whole page");
  select(0, 0, 1100);
  await screen.findByText(/^That is too much for one comment/);
  expect(screen.queryByRole("button", { name: "Comment on these words" })).toBeNull();
});

test("the bar keeps its words while a finger is on it", async () => {
  guests();
  await open();
  await button("Comment on the whole page");
  select(0, 4, 9);
  const bar = await button("Comment on these words");
  fireEvent.pointerDown(bar, { pointerType: "touch" });
  document.getSelection()?.removeAllRanges();
  document.dispatchEvent(new Event("selectionchange"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  fireEvent.pointerUp(bar, { pointerType: "touch" });
  fireEvent.click(bar);
  expect(await shownWords()).toBe("river");
});

test("what is missing or too long is said, and nothing is sent", async () => {
  const { bodies } = guests();
  await open();
  await press("Comment on the whole page");
  await press("Send");
  expect(screen.getAllByRole("alert").map((one) => one.textContent)).toEqual([
    "Type your comment first.",
    "Type your name first.",
  ]);
  expect(document.activeElement).toBe(await said());
  await type("x".repeat(4001), "Ann");
  await press("Send");
  expect(screen.getByRole("alert").textContent).toContain("up to 4,000 characters");
  await type("🌧".repeat(4000), "n".repeat(81));
  await press("Send");
  expect(screen.getByRole("alert").textContent).toContain("up to 80 characters");
  expect(document.activeElement).toBe(await named());
  expect(bodies).toHaveLength(0);
});

test("a second press while it is sent does nothing", async () => {
  const server = guests();
  await open();
  await press("Comment on the whole page");
  await type("Once.", "Ann");
  let go: () => void = () => undefined;
  server.routes[POST] = (body) =>
    new Promise<object>((resolve) => {
      go = () => {
        resolve(server.take(body));
      };
    });
  const before = server.count(POST);
  const form = (await said()).closest("form");
  if (form === null) throw new Error("no form");
  fireEvent.submit(form);
  fireEvent.submit(form);
  await press("Send");
  expect((await said()).readOnly).toBe(true);
  expect(server.count(POST) - before).toBe(1);
  act(go);
  await screen.findByRole("heading", { name: "Your comments" });
  expect(server.count(POST) - before).toBe(1);
});

test("after a lost answer the same comment is sent, also after a reload", async () => {
  const server = guests();
  const { unmount } = await open();
  await press("Comment on the whole page");
  await type("Did it arrive?", "Ann");
  server.routes[POST] = (body) => {
    server.take(body);
    return refused("unavailable", 503);
  };
  await press("Send");
  expect((await screen.findByRole("alert")).textContent).toContain("does not arrive twice");
  unmount();
  server.own.comments = []; // its cookie was lost with the answer
  server.routes[POST] = server.take;
  await open();
  expect((await said()).value).toBe("Did it arrive?");
  expect((await named()).value).toBe("Ann");
  await press("Send");
  await screen.findByRole("heading", { name: "Your comments" });
  const keys = server.bodies.map(({ key }) => key);
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
});

test("words changed after a lost answer are another comment, so that they are not lost", async () => {
  const server = guests();
  await open();
  await press("Comment on the whole page");
  await type("First.", "Ann");
  server.routes[POST] = (body) => {
    server.take(body);
    return refused("unavailable", 503);
  };
  await press("Send");
  await screen.findByRole("alert");
  server.routes[POST] = server.take;
  await type("First, and more.");
  await press("Send");
  await waitFor(() => {
    expect(server.bodies).toHaveLength(2);
  });
  expect(new Set(server.bodies.map(({ key }) => key)).size).toBe(2);
});

const losesAnswer = (server: ReturnType<typeof guests>) => (body: unknown) => {
  server.take(body);
  return refused("unavailable", 503);
};
const arrived = (server: ReturnType<typeof guests>) => server.own.comments.map((one) => one.said);

test("words added after a lost answer and then a refusal are not lost", async () => {
  const server = guests();
  await open();
  await press("Comment on the whole page");
  await type("First.", "Ann");
  server.routes[POST] = losesAnswer(server);
  await press("Send");
  await screen.findByText(/^No answer came/);
  server.routes[POST] = refused("too_many_comments", 429);
  await press("Send");
  await screen.findByText(/Try again tomorrow/);
  server.routes[POST] = server.take;
  await type("First, and more.");
  await press("Send");
  await screen.findByText("Your comment was sent.");
  expect(arrived(server)).toEqual(["First.", "First, and more."]);
  expect(server.count(POST)).toBe(3); // with a key of its own at once
});

test("the same after a password was canceled in between", async () => {
  const server = guests();
  await open();
  await press("Comment on the whole page");
  await type("First.", "Ann");
  server.routes[POST] = losesAnswer(server);
  await press("Send");
  await screen.findByText(/^No answer came/);
  server.routes[POST] = refused("guest_password", 401);
  await press("Send");
  await screen.findByRole("heading", { level: 1, name: "This part is for guests" });
  server.routes[POST] = server.take;
  fireEvent.change(screen.getByLabelText("Guest password"), { target: { value: "maple" } });
  await press("Open");
  await type("First, and more.");
  await press("Send");
  await screen.findByText("Your comment was sent.");
  expect(arrived(server)).toEqual(["First.", "First, and more."]);
});

test("a key that another tab has used is changed, and the comment sent again", async () => {
  const server = guests();
  await open();
  await press("Comment on the whole page");
  await type("From here.", "Ann");
  const key = kept()?.key ?? "";
  server.take({ ...{ key, name: "Ann", said: "From there." }, words: "", place: null });
  await press("Send");
  await screen.findByText("Your comment was sent.");
  expect(arrived(server)).toEqual(["From there.", "From here."]);
  expect(kept()).toBeNull();
});

test("after a refusal the key stays the same", async () => {
  const server = guests();
  await open();
  await press("Comment on the whole page");
  await type("One.", "Ann");
  const key = kept()?.key;
  server.routes[POST] = refused("too_many_comments", 429);
  await press("Send");
  expect((await screen.findByRole("alert")).textContent).toContain("Try again tomorrow");
  server.routes[POST] = server.take;
  await type("One, and two.");
  await press("Send");
  await waitFor(() => {
    expect(server.bodies.map((one) => one.key)).toEqual([key]);
  });
});

test("published again while writing: words that moved are still sent", async () => {
  const server = guests();
  await open();
  await button("Comment on the whole page");
  select(1, 4, 9);
  await press("Comment on these words");
  await type("Cold!", "Ann");
  server.routes[GET] = release(["It was May.", ...LINES], "guests", "2026-04-01T09:00:00Z");
  const moved = "It was May.\n".length + TEXT.lastIndexOf("river");
  server.routes[POST] = (body) => {
    const made = server.take(body) as OwnComment;
    server.own.comments = [{ ...made, place: moved }];
    return { ...made, place: moved };
  };
  await press("Send");
  await screen.findByText("It was May.");
  await waitFor(() => {
    expect(document.querySelectorAll(".reader-text > p")[2]?.querySelector("mark")).toBeTruthy();
  });
  expect(marks()).toEqual(["river"]);
});

test("published again while writing: the words are gone, and what was typed is not", async () => {
  const server = guests();
  await open();
  await button("Comment on the whole page");
  select(1, 4, 15);
  await press("Comment on these words");
  await type("Cold!", "Ann");
  server.routes[POST] = refused("words_gone", 409);
  server.routes[GET] = release(["The river rose.", "It thawed."], "guests", "2026-04-01T09:00:00Z");
  await press("Send");
  await screen.findByText("It thawed.");
  expect((await screen.findByRole("alert")).textContent).toContain("no longer in the text");
  expect((await said()).value).toBe("Cold!");
  expect(await shownWords()).toBe("river froze");
  // Other words instead
  select(1, 0, 9);
  await press("Use these words");
  expect(await shownWords()).toBe("It thawed");
  expect((await said()).value).toBe("Cold!");
  expect(screen.queryByRole("alert")).toBeNull();
  server.routes[POST] = server.take;
  await press("Send");
  await button("Your comment on “It thawed”");
  expect(server.bodies.at(-1)).toMatchObject({ words: "It thawed", said: "Cold!", place: 16 });
});

test("a comment whose words are gone can be sent about the whole page", async () => {
  const server = guests();
  const { unmount } = await open();
  await button("Comment on the whole page");
  select(1, 4, 15);
  await press("Comment on these words");
  await type("Cold!", "Ann");
  unmount();
  server.routes[GET] = release(["It thawed."]);
  await open();
  expect((await screen.findByRole("alert")).textContent).toContain("no longer in the text");
  await press("Send about the whole page");
  await screen.findByRole("heading", { name: "Your comments" });
  expect(server.bodies[0]).toMatchObject({ words: "", place: null, said: "Cold!" });
});

test("a password canceled while writing: all is there after the next one", async () => {
  const server = guests();
  await open();
  await button("Comment on the whole page");
  select(0, 4, 9);
  await press("Comment on these words");
  await type("Before they closed.", "Ann");
  server.routes[POST] = refused("guest_password", 401);
  server.routes[GET] = refused("guest_password", 401);
  await press("Send");
  await screen.findByRole("heading", { level: 1, name: "This part is for guests" });
  expect(screen.queryByText(/river/)).toBeNull();
  server.routes[POST] = server.take;
  server.routes[GET] = release(LINES);
  fireEvent.change(screen.getByLabelText("Guest password"), { target: { value: "maple" } });
  await press("Open");
  expect((await said()).value).toBe("Before they closed.");
  expect(await shownWords()).toBe("river");
  expect(screen.getByRole("status").textContent).toBe("Your comment is not sent yet.");
  await press("Go on writing");
  expect(document.activeElement).toBe(await said());
  expect(screen.queryByRole("button", { name: "Go on writing" })).toBeNull();
  await press("Send");
  await button("Your comment on “river”");
});

test("a part that was taken down leaves what was typed on the screen", async () => {
  const server = guests();
  await open();
  await press("Comment on the whole page");
  await type("Still here.", "Ann");
  server.routes[POST] = refused("not_found", 404);
  await press("Send");
  expect((await screen.findByRole("alert")).textContent).toContain("was taken down");
  expect((await said()).value).toBe("Still here.");
});

test("Cancel leads back, and does not throw away what was typed", async () => {
  guests();
  await open();
  await button("Comment on the whole page");
  select(1, 4, 9);
  await press("Comment on these words");
  await type("Not yet.", "Ann");
  await press("Cancel");
  expect(document.activeElement?.textContent).toBe("The river froze.");
  expect(screen.getByRole("status").textContent).toContain("Not sent.");
  expect(marks()).toEqual([]);
  await press("Comment on the whole page");
  expect((await said()).value).toBe("Not yet.");
  expect(screen.getByText("About the whole page")).toBeTruthy();
});

test("a storage that is full or blocked does not stop anything", async () => {
  const no = () => {
    throw new DOMException("no", "QuotaExceededError");
  };
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(no);
  const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(no);
  const server = guests();
  const { unmount } = await open();
  await press("Comment on the whole page");
  await type("Only here.", "Ann");
  expect(screen.getByText(/^This browser cannot keep your comment/)).toBeTruthy();
  unmount();
  await open();
  expect((await said()).value).toBe("Only here.");
  await press("Send");
  await screen.findByRole("heading", { name: "Your comments" });
  expect(server.bodies).toHaveLength(1);
  set.mockRestore();
  get.mockRestore();
});

test("what is kept in another form is left alone", async () => {
  localStorage.setItem("clc.comment.the-flood.one", '{"said":3}');
  guests();
  await open();
  await button("Comment on the whole page");
  expect(screen.queryByLabelText("Your comment")).toBeNull();
});

test("own comments are marked, and open with their replies", async () => {
  const reply = { id: "one", said: "The Mill River.", written_at: "2026-03-03T09:00:00Z" };
  guests({
    name: "Ann",
    comments: [
      comment({ replies: [reply] }),
      comment({ id: "eight", words: "barn", place: null, is_gone: true, said: "Whose barn?" }),
      comment({ id: "nine", words: "", place: null, said: "Good." }),
    ],
  });
  await open();
  fireEvent.click(await button("Your comment on “river”, with a reply"));
  const sheet = screen.getByRole("dialog", { name: "Your comment" });
  expect(within(sheet).getByText("Which one?")).toBeTruthy();
  expect(within(sheet).getByRole("heading", { name: "The author replied" })).toBeTruthy();
  expect(within(sheet).getByText("The Mill River.")).toBeTruthy();
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  const list = screen.getByRole("region", { name: "Your comments" });
  const items = within(list).getAllByRole("listitem");
  expect(items).toHaveLength(3);
  expect(items[1]?.textContent).toContain("These words are no longer in the text.");
  expect(items[2]?.textContent).toContain("About the whole page");
});

test("places from a newer copy open that copy, and only once", async () => {
  const server = guests({ name: "Ann", comments: [comment({ place: 16 })] });
  let asked = 0;
  server.routes[GET] = () =>
    asked++ === 0
      ? release(LINES)
      : release(["It was May.", ...LINES], "guests", "2026-04-01T09:00:00Z");
  await open();
  await screen.findByText("It was May.");
  await waitFor(() => {
    expect(marks()).toEqual(["river"]);
  });
  expect(asked).toBe(2);
});

test("places that never fit do not make it ask for ever", async () => {
  const server = guests({ name: "Ann", comments: [comment({ place: 1 })] });
  await open();
  await screen.findByRole("heading", { name: "Your comments" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(server.count(GET)).toBe(2);
  expect(marks()).toEqual([]);
});

test("nothing of this is there for whoever is signed in, or on a public part", async () => {
  const server = guests({}, { signedIn: true });
  const { unmount } = await open();
  await waitFor(() => {
    expect(server.count(GET_OWN)).toBe(1);
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  const isBare = () => {
    expect(screen.queryByText(/comment/i)).toBeNull();
    expect(document.querySelector(".comment-bar")).toBeNull();
  };
  isBare();
  expect(server.count(POST)).toBe(0); // it is not found out by trying
  unmount();
  server.calls.length = 0;
  server.routes[GET] = release(LINES, "public");
  await open();
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  isBare();
  expect(server.calls.filter((one) => one.includes("comments"))).toEqual([]);
});

test("without an answer about the comments the text is there, and they can be asked for again", async () => {
  const server = guests();
  server.routes[GET_OWN] = refused("unavailable", 503);
  await open();
  await screen.findByText(/^Your comments could not be opened/);
  expect(screen.getByText("The river froze.")).toBeTruthy();
  server.routes[GET_OWN] = () => server.own;
  await press("Try again");
  await button("Comment on the whole page");
  expect(screen.queryByText(/could not be opened/)).toBeNull();
});

test("after Cancel and a reload it is said that a comment is there", async () => {
  guests();
  const { unmount } = await open();
  await press("Comment on the whole page");
  await type("Not yet.", "Ann");
  await press("Cancel");
  unmount();
  await open();
  await screen.findByText("Your comment is not sent yet.");
  expect(screen.queryByLabelText("Your comment")).toBeNull();
  await press("Go on writing");
  expect((await said()).value).toBe("Not yet.");
  expect(document.activeElement).toBe(await said());
});

test.each([
  ["it became public", { audience: "public", can_write: true }],
  ["nobody may write any more", { audience: "guests", can_write: false }],
])("what was typed stays on the page when %s", async (_, { audience, can_write }) => {
  const server = guests();
  await open();
  await button("Comment on the whole page");
  select(1, 4, 15);
  await press("Comment on these words");
  await type("Cold!", "Ann");
  server.routes[POST] = refused("words_gone", 409);
  server.routes[GET] = release(["It thawed."], audience, "2026-04-01T09:00:00Z");
  server.own.can_write = can_write;
  await press("Send");
  await screen.findByText(/^Comments can no longer be sent for this page/);
  expect(screen.queryByRole("form")).toBeNull();
  expect(screen.getByText("Cold!")).toBeTruthy();
  expect(screen.getByText("river froze")).toBeTruthy();
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await press("Copy your comment");
  await screen.findByText("Copied.");
  expect(writeText).toHaveBeenCalledWith("Cold!");
  Reflect.deleteProperty(navigator, "clipboard");
  await press("Delete it");
  await press("Keep it");
  expect(screen.getByText("Cold!")).toBeTruthy();
  await press("Delete it");
  await press("Delete");
  expect(screen.queryByText("Cold!")).toBeNull();
  expect(kept()).toBeNull();
});

/** The server, with somebody who leaves. */
function leaving(given: Partial<Own> = {}) {
  const server = guests(given);
  server.routes["POST /read/leave"] = () => {
    server.routes[GET] = refused("guest_password", 401);
    return null;
  };
  return server;
}
const isGone = async () => {
  await screen.findByRole("heading", { level: 1, name: "This part is for guests" });
  expect(document.body.textContent).not.toMatch(/comment|river|Ann/i);
  expect(Object.keys(localStorage).filter((one) => one.startsWith("clc.comment"))).toEqual([]);
};

test("Leave asks about a comment that is not sent, and deletes it", async () => {
  const server = leaving();
  localStorage.setItem("clc.comment.the-mill.one", "of another part");
  await open();
  await press("Comment on the whole page");
  await type("Half of it", "Ann");
  await press("Leave");
  const dialog = () => screen.findByRole("dialog");
  expect((await dialog()).textContent).toContain(
    "Your comment is not sent yet. Leave and delete it?",
  );
  fireEvent.click(within(await dialog()).getByRole("button", { name: "Stay" }));
  expect(server.count("POST /read/leave")).toBe(0);
  expect((await said()).value).toBe("Half of it");
  await press("Leave");
  fireEvent.click(within(await dialog()).getByRole("button", { name: "Leave" }));
  await isGone();
});

test("Leave says that this device will no longer show what was sent", async () => {
  leaving({ name: "Ann", comments: [comment()] });
  await open();
  await button(/^Your comment on/);
  await press("Leave");
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("this device will no longer show them");
  fireEvent.click(within(dialog).getByRole("button", { name: "Leave" }));
  await isGone();
});

test("Leave asks one question for both, and none if there is nothing", async () => {
  leaving({ name: "Ann", comments: [comment()] });
  const { unmount } = await open();
  await press("Comment on the whole page");
  await type("Half of it");
  await press("Leave");
  expect((await screen.findByRole("dialog")).textContent).toContain(
    "Your comment is not sent yet, and this device will no longer show those you sent.",
  );
  unmount();
  localStorage.clear();
  leaving();
  await open();
  await button("Comment on the whole page");
  await press("Leave");
  await isGone();
});

test("a guest who left in another tab is gone here too", async () => {
  const server = leaving();
  await open();
  await press("Comment on the whole page");
  await type("Half of it", "Ann");
  localStorage.clear();
  server.routes[GET] = refused("guest_password", 401);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "clc.guest-left", newValue: "1" }));
  });
  await isGone();
});

test("what was typed for a part that is public now goes too when the guest leaves elsewhere", async () => {
  const server = guests();
  const { unmount } = await open();
  await press("Comment on the whole page");
  await type("Half of it", "Ann");
  unmount();
  server.routes[GET] = release(LINES, "public");
  await open();
  await screen.findByText("Half of it");
  await press("Delete it");
  localStorage.clear();
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: "clc.guest-left", newValue: "1" }));
  });
  expect(screen.queryByText("Half of it")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("The river froze.")).toBeTruthy();
});
