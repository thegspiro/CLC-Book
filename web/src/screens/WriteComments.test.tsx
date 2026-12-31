/** The comments of guests beside the chapter. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "../App";
import { comment, HOME } from "../comments/sample";
import "../screens/Write"; // or it would be loaded first
import { fakeServer, me, setDeviceFinger, setWidth } from "../testing";
import { sample } from "../writing/sample";
import { block, heading, line, words } from "../writing/sampleText";
import type { PieceText } from "../writing/types";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

const tagged = {
  ...words("Tom"),
  marks: [{ type: "tag", attrs: { id: "tom000000000", subject_id: 7, sub: "", listed: true } }],
};
const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 20, revision: 4, updated_at: "2026-03-01T09:00:00Z" },
  editing: null,
  text: block(
    "doc",
    line(words("Eleven people carried folding chairs into a hall.")),
    heading(1, "Finding a home", "findingahome"),
    line(tagged, words(" had borrowed a piano.")),
  ),
};
const ASK = "GET /sharing/comments?piece_id=11";
const tom = {
  ...{ id: 7, kind: "person", thing: null, name: "Avery, Thomas", published: "Hale, Bertram" },
  others: [{ name: "Tom", points: true, published: "Bert" }],
  ...{ note: "", revision: 1, updated_at: "", removed: false, merged_into: null },
};
const some = [
  comment(1),
  comment(2, { name: "Ben Ode", part: HOME, words: "Bert had", before: "", after: " borrowed" }),
  comment(3, { name: "Cara Fox", words: "a red door", before: "", after: "" }),
  comment(4, { name: "Dan Roe", dealt_with_at: "2026-12-29T12:00:00Z" }),
  comment(5, { name: "Eve Kay", part: HOME, is_whole: true, words: "" }),
];

function open(routes: Parameters<typeof fakeServer>[0] = {}, who: object = me) {
  history.replaceState(null, "", "/write/11");
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": sample(),
    "GET /sources": [],
    "GET /subjects": { subjects: [tom] },
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    [ASK]: { comments: some },
    ...routes,
  });
  render(
    <App origin="https://book.example.org" site={{ public_origin: "https://book.example.org" }} />,
  );
  return server;
}
const beside = async () =>
  within(await screen.findByRole("region", { name: "4 comments from guests" }));
const found = () => document.querySelector(".found")?.textContent;

test("those that wait are in the details, and their words are found in the text", async () => {
  const server = open();
  const list = await beside();
  expect(list.getAllByRole("article")).toHaveLength(4);
  expect(list.queryByText("Dan Roe")).toBeNull();
  expect(list.getByText("About all of “Finding a home”")).toBeTruthy();
  fireEvent.click(list.getByRole("button", { name: /folding chairs/ }));
  await waitFor(() => {
    expect(found()).toBe("folding chairs");
  });
  expect(server.count("GET /subjects")).toBe(0);
  fireEvent.click(list.getByRole("button", { name: /a red door/ }));
  await list.findByText(/^These words were not found in the chapter/);
  // The name that a guest has read
  fireEvent.click(list.getByRole("button", { name: /Bert had/ }));
  await waitFor(() => {
    expect(document.querySelectorAll(".found")[0]?.textContent).toBe("Tom");
  });
  expect(server.count(ASK)).toBe(1);
});

test("it is asked for once, also if the panel is closed meanwhile, and a reply stays", async () => {
  const server = open();
  fireEvent.click(
    within((await beside()).getAllByRole("article")[0] as HTMLElement).getByRole("button", {
      name: /^Reply/,
    }),
  );
  fireEvent.change(screen.getByLabelText("Your reply"), { target: { value: "Yes" } });
  fireEvent.click(screen.getByRole("button", { name: "Hide details" }));
  expect(screen.queryByLabelText("Your reply")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show details, 4 comments wait" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Your reply").value).toBe("Yes");
  expect(server.count(ASK)).toBe(1);
});

test("the last one is dealt with, and the panel says nothing of comments", async () => {
  const [first] = some;
  open({
    [ASK]: { comments: [first] },
    "POST /sharing/comments/1/dealt-with": { ...first, dealt_with_at: "2026-12-29T12:00:00Z" },
  });
  const list = within(await screen.findByRole("region", { name: "1 comment from guests" }));
  const done = list.getByRole("button", { name: /^Dealt with/ });
  done.focus();
  fireEvent.click(done);
  await waitFor(() => {
    expect(screen.queryByText(/from guests/)).toBeNull();
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide details" }));
});

test("on a phone the sheet closes over the words", async () => {
  setWidth(24);
  open();
  await screen.findByRole("textbox", { name: /^Text of/ });
  fireEvent.click(await screen.findByRole("button", { name: "Details, 4 comments wait" }));
  fireEvent.click((await beside()).getByRole("button", { name: /folding chairs/ }));
  await waitFor(() => {
    expect(found()).toBe("folding chairs");
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a contributor is told nothing, and nothing is asked", async () => {
  const server = open({}, { ...me, role: "contributor" });
  await screen.findByRole("region", { name: "Details" });
  await screen.findByRole("textbox", { name: /^Text of/ });
  expect(server.calls.filter((one) => one.includes("comments"))).toEqual([]);
});

test("if they cannot be read it says so", async () => {
  const server = open({ [ASK]: { error: "server_error", status: 500 } });
  await screen.findByText("The comments of guests could not be looked up.");
  server.routes[ASK] = { comments: some };
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await beside();
});

test("a contributor has the button without a number", async () => {
  setWidth(24);
  const server = open({}, { ...me, role: "contributor" });
  await screen.findByRole("textbox", { name: /^Text of/ });
  expect(screen.getByRole("button", { name: "Details" }).textContent).toBe("Details");
  expect(server.calls.filter((one) => one.includes("comments"))).toEqual([]);
});

test("a little of what stood around the words is there too", async () => {
  open();
  const go = (await beside()).getByRole("button", { name: /folding chairs/ });
  expect(go.textContent).toContain("eleven people carried folding chairs into a hall.");
  expect(go.querySelector("mark")?.textContent).toBe("folding chairs");
});

test("on touch it is said that the words are shown", async () => {
  setDeviceFinger(true);
  open();
  fireEvent.click((await beside()).getByRole("button", { name: /folding chairs/ }));
  expect((await screen.findByText("The words are shown in the text.")).getAttribute("role")).toBe(
    "status",
  );
});

/** The names are on their way until this is called. */
function waiting() {
  let answer: (one: object) => void = () => undefined;
  return {
    route: () => new Promise<object>((resolve) => (answer = resolve)),
    come: () =>
      act(async () => {
        answer({ subjects: [tom] });
        await new Promise((resolve) => setTimeout(resolve, 20));
      }),
  };
}

test("whoever goes on writing meanwhile is not taken to the words", async () => {
  const names = waiting();
  const server = open({ "GET /subjects": names.route });
  const list = await beside();
  const press = () => {
    fireEvent.click(list.getByRole("button", { name: /Bert had/ }));
    return waitFor(() => {
      expect(server.count("GET /subjects")).toBeGreaterThan(0);
    });
  };
  await press();
  fireEvent.click(list.getAllByRole("button", { name: /^Reply/ })[0] as HTMLElement);
  await names.come();
  expect(found()).toBeUndefined();
  expect(document.activeElement).toBe(screen.getByLabelText("Your reply"));
});

test("of two presses the last one counts, and none once the panel is gone", async () => {
  const names = waiting();
  const server = open({ "GET /subjects": names.route });
  const list = await beside();
  fireEvent.click(list.getByRole("button", { name: /Bert had/ }));
  await waitFor(() => {
    expect(server.count("GET /subjects")).toBe(1);
  });
  fireEvent.click(list.getByRole("button", { name: /a red door/ }));
  fireEvent.click(screen.getByRole("button", { name: "Hide details" }));
  await names.come();
  expect(found()).toBeUndefined();
});

test("if the names cannot be read, it is not said that the words are not there", async () => {
  open({ "GET /subjects": { error: "server_error", status: 500 } });
  const list = await beside();
  fireEvent.click(list.getByRole("button", { name: /Bert had/ }));
  await list.findByText("These words could not be looked for just now. Try again.");
  expect(list.queryByText(/not found/)).toBeNull();
});
