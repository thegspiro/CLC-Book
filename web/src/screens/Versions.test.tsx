import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Versions"; // or they would be loaded while the clock of the tests stands still
import "../screens/Write";
import { loadFormatter } from "../../../citations/src/index.ts";
import { cafe, rivers } from "../sources/sample";
import { fakeServer, kept, me, setWidth } from "../testing";
import { restores } from "../writing/restores";
import { sample } from "../writing/sample";
import { block, cited, footnote, heading, line, words } from "../writing/sampleText";
import type { PieceText, Version, VersionText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

await loadFormatter("18"); // for the same reason

const zone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "America/New_York";
  vi.useFakeTimers({ now: new Date("2026-12-28T20:00:00Z") });
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  process.env.TZ = zone;
  vi.useRealTimers();
  unsaved.clear();
  for (const one of restores.all()) restores.close(one);
});

const p = (text: string) => line(words(text));
const old = block(
  "doc",
  heading(1, "The first gathering", "gathering", { note: "Ask Ruth" }),
  p("They met on a wet Sunday in the hall."),
  ...["One", "Two", "Three", "Four"].map((one) => p(`${one} more came every week.`)),
  p("The piano was out of tune."),
);
const present = block(
  "doc",
  heading(1, "The first gathering", "gathering", { note: "Ask Ruth" }),
  p("They met on a dry Sunday in the hall."),
  ...["One", "Two", "Three", "Four"].map((one) => p(`${one} more came every week.`)),
  p("The piano was out of tune."),
  p("Nobody minded at all."),
);
const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 40, revision: 4, updated_at: "2026-12-28T19:00:00Z" },
  ...{ editing: null, text: present },
};
const version = (id: number, created_at: string, more: Partial<Version> = {}): Version => ({
  ...{ id, created_at, by: "Test Admin", words: 4215, reason: "writing" },
  ...{ name: null, device: null, from_title: null, ...more },
});
const all = [
  version(9, "2026-12-28T19:05:00Z", { reason: "unsent", device: "Tablet", by: "Test Helper" }),
  version(8, "2026-12-27T19:05:00Z", { reason: "outline" }),
  version(7, "2026-12-22T19:55:00Z"),
  version(6, "2026-12-22T19:40:00Z"),
  version(5, "2026-12-22T19:30:00Z", { reason: "named", name: "Before the March review" }),
  version(4, "2026-12-22T19:10:00Z"),
  version(3, "2026-12-22T17:10:00Z", { from_title: "Missions" }),
];
const texts = Object.fromEntries(
  all.map((one): [string, VersionText] => [
    `GET /versions/${one.id}`,
    { ...one, piece_id: 11, title: "A rented hall", text: old },
  ]),
);

function open(path = "/write/11/versions", more: object = {}, who: object = me) {
  history.replaceState(null, "", path);
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": sample(),
    "GET /sources": { edition: "18", sources: [] },
    "GET /pieces/11": hall,
    "GET /pieces/11/versions": all,
    ...texts,
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": { revision: 5, words: 1, saved_at: hall.updated_at },
    "POST /pieces/11/restore": () => {
      const { kept, ...piece } = { ...hall, revision: 5, text: old, kept: made };
      server.routes["POST /pieces/11/editing"] = { token: "u", piece };
      return { ...piece, kept };
    },
    ...more,
  });
  render(
    <App origin="https://book.example.org" site={{ public_origin: "https://book.example.org" }} />,
  );
  return server;
}
const made = version(20, "2026-12-28T20:00:00Z", { reason: "restore" });
const link = (name: string | RegExp) => screen.getByRole("link", { name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const title = (name: string) => screen.findByRole("heading", { level: 1, name });
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const helper = { ...me, role: "contributor", display_name: "Test Helper" };

test("lists the versions by day, with who, how many words, and why each was kept", async () => {
  open();
  const day = async (label: string) => {
    const region = await screen.findByRole("region", { name: label });
    return within(region)
      .getAllByRole("listitem")
      .map((one) => [...one.querySelectorAll("a > *")].map((part) => part.textContent).join("; "));
  };
  expect(await day("Today, December 28")).toEqual([
    "2:05 PM; Unsent words from Tablet; Test Helper, 4,215 words",
  ]);
  expect(await day("Yesterday, December 27")).toEqual([
    "2:05 PM; Before the outline changed; Test Admin, 4,215 words",
  ]);
  const tuesday = await day("Tuesday, December 22");
  expect(tuesday).toHaveLength(4);
  expect(tuesday[2]).toBe(
    "2:30 PM; Before the March review; Kept by hand; Test Admin, 4,215 words",
  );
  expect(tuesday[3]).toContain("Of “Missions”, which is part of this now");
  const more = button("2 more between 2 PM and 3 PM");
  expect(more.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(more);
  expect(await day("Tuesday, December 22")).toHaveLength(6);
  expect(button("2 more between 2 PM and 3 PM").getAttribute("aria-expanded")).toBe("true");
  expect(document.title).toBe("Earlier versions, CLC Book");
  expect(link(/^Back to 1\. A rented hall/).getAttribute("href")).toBe("/write/11");
});

test("a footnote that was changed is told with what it cites, and its number is in the text", async () => {
  const text = (source_id: number) =>
    block("doc", line(words("They met."), footnote("a", cited(source_id, "12"))));
  open("/write/11/versions?version=5&with=now", {
    "GET /pieces/11": { ...hall, text: text(rivers.id) },
    "GET /versions/5": { ...all[4], piece_id: 11, title: "A rented hall", text: text(cafe.id) },
    "GET /sources": { edition: "18", sources: [rivers, cafe] },
  });
  await waitFor(() => {
    expect(document.querySelector(".diff-note")?.textContent).toBe(
      "Footnote 1 was “Zoë Šimek, “The Café That Was a Chapel,” Springfield Courier, May 2, 1951, 12.”, and is “Ann Doe and Bo Roe, A History of Rivers (Example Press, 1987), 12.” now.",
    );
  });
  const titles = [...document.querySelectorAll(".diff-note i")].map((one) => one.textContent);
  expect(titles).toEqual(["Springfield Courier", "A History of Rivers"]);
  expect(document.querySelector(".compared sup")?.textContent).toBe(" Footnote 1");
});

test("a version is read with its footnotes under it, and their numbers lead to them", async () => {
  const text = block(
    "doc",
    line(words("They met."), footnote("a", cited(rivers.id, "12"))),
    line(words("They sang."), footnote("b", cited(rivers.id, "13"))),
  );
  open("/write/11/versions?version=5", {
    "GET /versions/5": { ...all[4], piece_id: 11, title: "A rented hall", text },
    "GET /sources": { edition: "18", sources: [rivers] },
  });
  const list = within(await screen.findByRole("region", { name: "Footnotes" }));
  await waitFor(() => {
    expect(list.getAllByRole("listitem").map((one) => one.textContent)).toEqual([
      "1. Ann Doe and Bo Roe, A History of Rivers (Example Press, 1987), 12.",
      "2. Doe and Roe, A History of Rivers, 13.",
    ]);
  });
  fireEvent.click(list.getByRole("button", { name: "Footnote 2, go to it in the text" }));
  expect(list.getAllByRole("listitem")[1]?.getAttribute("aria-current")).toBe("location");
});

test("a text with no versions yet says when there will be some", async () => {
  open("/write/11/versions", { "GET /pieces/11/versions": [] });
  expect(await screen.findByText(/There are none yet/)).toBeTruthy();
});

test("a version is read as a page, its notes with it, and compared with now first", async () => {
  open();
  fireEvent.click(await screen.findByRole("link", { name: /Before the March review/ }));
  await title("Tuesday, December 22, 2:30 PM");
  expect(document.activeElement?.tagName).toBe("H1");
  const text = await screen.findByRole("textbox", { name: "A rented hall as it was then" });
  expect(text.textContent).toContain("wet Sunday");
  expect(text.getAttribute("aria-readonly")).toBe("true");
  expect(text.getAttribute("contenteditable")).toBe("false");
  expect(screen.getByText("1 private note")).toBeTruthy();
  expect(screen.getByText(/Ask Ruth/)).toBeTruthy();
  const now = link("Compare with now");
  expect(now.className).toContain("button-main");
  expect(location.search).toBe("?version=5");
  fireEvent.click(now);
  await title("What changed since Tuesday, December 22, 2:30 PM");
  expect(location.search).toBe("?version=5&with=now");
  act(() => {
    history.back();
  });
  await title("Tuesday, December 22, 2:30 PM");
});

test("comparing says what was added and removed in signs and words, and folds the rest", async () => {
  open("/write/11/versions?version=5&with=now");
  await title("What changed since Tuesday, December 22, 2:30 PM");
  expect(await screen.findByText("5 words added, 1 removed, in 2 places.")).toBeTruthy();
  const [first, second] = screen.getAllByRole("group", { name: /^Change \d of 2/ });
  expect(first?.textContent).toBe(
    "They met on a − removed: wet  end of removed. + added: dry  end of added. Sunday in the hall.",
  );
  expect(second?.textContent).toBe("+ Added paragraphNobody minded at all.");
  const fold = button("3 paragraphs with no change");
  expect(screen.queryByText("Two more came every week.")).toBeNull();
  fireEvent.click(fold);
  expect(screen.getByText("Two more came every week.")).toBeTruthy();
  expect(button("3 paragraphs with no change").getAttribute("aria-expanded")).toBe("true");
});

test("a button and a key lead from change to change, and say which one it is", async () => {
  open("/write/11/versions?version=5&with=now");
  const next = await screen.findByRole("button", { name: "Next change" });
  next.focus();
  fireEvent.click(next);
  expect(screen.getByText("Change 1 of 2")).toBeTruthy();
  expect(document.activeElement).toBe(next);
  fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true });
  expect(screen.getByText("Change 2 of 2")).toBeTruthy();
  expect(document.activeElement?.textContent).toContain("Nobody minded");
  expect(next.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(document.body, { key: "ArrowUp", altKey: true });
  expect(screen.getByText("Change 1 of 2")).toBeTruthy();
});

test("another version to compare with is chosen from the same list", async () => {
  open("/write/11/versions?version=8");
  fireEvent.click(await screen.findByRole("button", { name: "Compare with another" }));
  const dialog = within(screen.getByRole("dialog", { name: "Compare with" }));
  expect(dialog.queryByRole("link", { name: /Before the outline changed/ })).toBeNull();
  fireEvent.click(dialog.getByRole("link", { name: /Before the March review/ }));
  // The earlier one is always first.
  await title("What changed from Tuesday, December 22, 2:30 PM to yesterday, 2:05 PM");
  expect(location.search).toBe("?version=8&with=5");
  expect(await screen.findByText(/These two are the same/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Restore this version" })).toBeNull();
});

test("a version gets a name, another one, and none, which can be taken back", async () => {
  const names: unknown[] = [];
  open("/write/11/versions?version=8", {
    "PATCH /versions/8": (body: { name: string | null }) => {
      names.push(body.name);
      if (body.name === "bad") return { error: "bad_name", status: 422 };
      return { ...all[1], name: body.name };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Name this version" }));
  const field = () => screen.getByLabelText("Name");
  expect(document.activeElement).toBe(field());
  fireEvent.change(field(), { target: { value: "bad" } });
  fireEvent.click(button("Save the name"));
  expect((await screen.findByRole("alert")).textContent).toContain("1 to 120 characters");
  expect((field() as HTMLInputElement).value).toBe("bad"); // to be put right
  fireEvent.change(field(), { target: { value: "First full draft" } });
  fireEvent.click(button("Save the name"));
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  expect(link(/First full draft/)).toBeTruthy();
  fireEvent.click(button("More"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Take the name away" }));
  expect(await screen.findByText("The name “First full draft” was taken away.")).toBeTruthy();
  fireEvent.click(button("Undo"));
  await waitFor(() => {
    expect(names).toEqual(["bad", "First full draft", null, "First full draft"]);
  });
});

test("the text as it is now can be kept with a name", async () => {
  const server = open("/write/11/versions", {
    "POST /pieces/11/versions": () => {
      server.routes["GET /pieces/11/versions"] = [version(21, made.created_at, named), ...all];
      return { ...version(21, made.created_at, named), piece_id: 11 };
    },
  });
  const named = { reason: "named", name: "Before I cut it" } as const;
  fireEvent.click(await screen.findByRole("button", { name: "Name the text as it is now" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Before I cut it" } });
  fireEvent.click(button("Save the name"));
  expect(await screen.findByRole("link", { name: /Before I cut it/ })).toBeTruthy();
  expect(server.bodies["POST /pieces/11/versions"]).toMatchObject({ name: "Before I cut it" });
});

test("restoring keeps the present text first, says so, and leads back to it", async () => {
  const server = open("/write/11/versions?version=5&with=now");
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  const said = await screen.findByText(/This is the text from Tuesday, December 22, 2:30 PM\./);
  expect(said.textContent).toContain(
    "What was here before is kept with the earlier versions as “Before a restore”, today, 3:00 PM.",
  );
  expect(server.bodies["POST /pieces/11/restore"]).toEqual({ version_id: 5, token: "t" });
  expect((await screen.findByRole("textbox", { name: /^Text of/ })).textContent).toContain("wet");
  expect(server.count("POST /pieces/11/editing/leave")).toBe(1);
  expect(link("See the text from before").getAttribute("href")).toBe(
    "/write/11/versions?version=20&with=now",
  );
  // Not said again after a reload, or when the person comes back.
  expect(history.state).not.toMatchObject({ usr: { restored: {} } });
  fireEvent.click(button("Close"));
  expect(screen.queryByText(/This is the text from/)).toBeNull();
});

const draft = {
  ...{ id: "d", user: "a", piece: 11, title: "A rented hall", token: "gone", base: 4 },
  ...{ text: block("doc", p("Unsent.")), sent: null, at: 0, count: 1 },
};
test("unsent words of this device are saved before a restore", async () => {
  const server = open("/write/11/versions?version=5", {
    // The first look, when the page opens, does not reach the server.
    "PUT /pieces/11/text": { error: "unavailable", status: 503 },
  });
  kept.all.set("d", draft);
  await screen.findByRole("button", { name: "Restore this version" });
  server.routes["PUT /pieces/11/text"] = { revision: 5, words: 1, saved_at: hall.updated_at };
  fireEvent.click(button("Restore this version"));
  await screen.findByText(/This is the text from/);
  const saved = server.calls.lastIndexOf("PUT /pieces/11/text");
  expect(server.bodies["PUT /pieces/11/text"]).toMatchObject({ text: draft.text });
  expect(saved).toBeGreaterThan(-1);
  expect(saved).toBeLessThan(server.calls.indexOf("POST /pieces/11/restore"));
});

test("words that cannot be saved now stop a restore, and nothing is changed", async () => {
  const server = open("/write/11/versions?version=5", {
    "PUT /pieces/11/text": { error: "unavailable", status: 503 },
  });
  kept.all.set("d", draft);
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  await settle(20_000);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Your last words in this text are not saved yet, so nothing was restored.",
  );
  expect(server.count("POST /pieces/11/restore")).toBe(0);
  expect(kept.all.size).toBe(1);
});

test("sections that would be in the book twice, or not at all, are named before a restore", async () => {
  const moved = block(
    "doc",
    heading(1, "The roof", "theroof"),
    p("It leaked."),
    p("Still."),
    heading(1, "Breaking ground", "ground"),
  );
  const server = open("/write/11/versions?version=5", {
    "GET /versions/5": { ...texts["GET /versions/5"], text: moved },
    "GET /pieces/11": { ...hall, text: block("doc", heading(1, "Only here", "onlyhere"), p("x")) },
  });
  const press = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
    return within(await screen.findByRole("dialog", { name: "Restore this version?" }));
  };
  const dialog = await press();
  expect(dialog.getAllByRole("listitem").map((one) => one.textContent)).toEqual([
    "“The roof”, now in “3. The new building”",
    // Known only by its title, which may be a chance.
    "“Breaking ground”, which may be “2. Breaking ground” now",
    "“Only here”",
  ]);
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Leave it as it is" }));
  fireEvent.click(dialog.getByRole("button", { name: "Leave it as it is" }));
  await settle(1000);
  expect(server.count("POST /pieces/11/restore")).toBe(0);
  fireEvent.click((await press()).getByRole("button", { name: "Restore it" }));
  await screen.findByText(/This is the text from/);
  expect(server.count("POST /pieces/11/restore")).toBe(1);
});

test("a text that is open elsewhere is taken over only when that is said", async () => {
  const editing = { device: "Chrome on Windows", name: "Test Admin", mine: true, idle_seconds: 5 };
  const server = open("/write/11/versions?version=5", {
    "POST /pieces/11/editing": (body: { take: boolean }) =>
      body.take ? { token: "t", piece: hall } : { error: "open_elsewhere", status: 409 },
    "GET /pieces/11": { ...hall, editing },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  const dialog = within(await screen.findByRole("dialog", { name: "This text is open elsewhere" }));
  expect(dialog.getByText(/open on Chrome on Windows/)).toBeTruthy();
  expect(document.activeElement).toBe(dialog.getByRole("button", { name: "Leave it as it is" }));
  expect(server.count("POST /pieces/11/restore")).toBe(0);
  fireEvent.click(dialog.getByRole("button", { name: "Take over and restore" }));
  await screen.findByText(/This is the text from/);
  expect(server.count("POST /pieces/11/restore")).toBe(1);
});

test("a restore whose answer was lost says so, and the second try still names the way back", async () => {
  const server = open("/write/11/versions?version=5", {
    "POST /pieces/11/restore": { error: "unavailable", status: 503 },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  expect((await screen.findByRole("alert")).textContent).toContain("may not have been restored");
  server.routes["POST /pieces/11/restore"] = { ...hall, kept: null };
  server.routes["GET /pieces/11/versions"] = [made, ...all];
  fireEvent.click(button("Restore this version"));
  expect((await screen.findByText(/This is the text from/)).textContent).toContain(
    "“Before a restore”, today, 3:00 PM",
  );
});

test("a contributor reads, compares, and names, but is not shown what is refused to them", async () => {
  open("/write/11/versions?version=5&with=now", {}, helper);
  await screen.findByText(/words added/);
  expect(screen.queryByRole("button", { name: "Restore this version" })).toBeNull();
  fireEvent.click(button("More"));
  const items = screen.getAllByRole("menuitem").map((one) => one.textContent);
  expect(items).toEqual(["Change the name", "Take the name away", "Copy the words"]);
});

test("a version of a piece that is part of this now becomes a loose piece instead", async () => {
  const loose = sample();
  const server = open("/write/11/versions?version=3", {
    "POST /versions/3/as-loose-piece": () => {
      const [missions] = loose.loose;
      if (missions === undefined) throw new Error("no loose piece");
      // Someone else has just made one too.
      loose.loose = [{ ...missions, id: 76 }, ...loose.loose, { ...missions, id: 77 }];
      loose.can_undo = { id: 9, code: "add" };
      loose.made = { piece_id: 77, heading_id: null };
      return { piece_id: 77, outline: loose };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Make a loose piece" }));
  expect(await screen.findByText("It is a loose piece now.")).toBeTruthy();
  expect(link("Open it").getAttribute("href")).toBe("/write/77");
  expect(screen.queryByRole("button", { name: "Restore this version" })).toBeNull();
  expect(server.count("POST /versions/3/as-loose-piece")).toBe(1);
});

test("if the answer to that was lost, no piece is named that may be another one", async () => {
  const loose = sample();
  const server = open("/write/11/versions?version=3", {
    "POST /versions/3/as-loose-piece": () => {
      const [missions] = loose.loose;
      if (missions === undefined) throw new Error("no loose piece");
      loose.loose = [{ ...missions, id: 76 }, ...loose.loose, { ...missions, id: 77 }];
      loose.can_undo = { id: 9, code: "add" };
      server.routes["GET /outline"] = loose;
      return { error: "unavailable", status: 503 };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Make a loose piece" }));
  const said = await screen.findByText(/not certain which loose piece was made/);
  expect(said.textContent).toContain("The version is still here.");
  expect(screen.queryByRole("link", { name: "Open it" })).toBeNull();
});

const second = { ...me, user_key: "b", display_name: "Second Person" };
/** Another window of this browser has signed someone else in. */
const switchTo = (server: ReturnType<typeof open>) => {
  server.session.is = "b";
  server.routes["GET /me"] = second;
};
const isSecond = () => screen.findByText("Second Person", {}, { timeout: 5_000 });

test("after someone else signed in elsewhere, nothing is restored in their name", async () => {
  const server = open("/write/11/versions?version=5");
  await screen.findByRole("button", { name: "Restore this version" });
  switchTo(server);
  fireEvent.click(button("Restore this version"));
  await isSecond();
  expect(server.names["POST /pieces/11/editing"]).toBe("a");
  expect(server.count("POST /pieces/11/restore")).toBe(0);
});

test("nor by a restore that has begun, and whose page was left", async () => {
  let answer: (what: object) => void = () => undefined;
  const server = open("/write/11/versions?version=5", {
    "POST /pieces/11/editing": () => new Promise<object>((resolve) => (answer = resolve)),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  await settle(100);
  fireEvent.click(link("Settings"));
  await settle(100);
  switchTo(server);
  answer({ token: "t", piece: hall });
  await isSecond();
  expect(server.names["POST /pieces/11/restore"]).toBe("a");
  expect(screen.queryByText(/restored/)).toBeNull(); // that is for its owner to read
  expect(restores.all()).toMatchObject([
    { user: "a", error: expect.stringMatching(/was not restored\. Someone else/) as string },
  ]);
});

test("nor is a version named or its name taken away", async () => {
  const server = open("/write/11/versions?version=5");
  fireEvent.click(await screen.findByRole("button", { name: "More" }));
  switchTo(server);
  fireEvent.click(screen.getByRole("menuitem", { name: "Take the name away" }));
  await isSecond();
  expect(server.names["PATCH /versions/5"]).toBe("a");
});

test("nor is the text as it is now named", async () => {
  const server = open("/write/11/versions");
  fireEvent.click(await screen.findByRole("button", { name: "Name the text as it is now" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Mine" } });
  switchTo(server);
  fireEvent.click(button("Save the name"));
  await isSecond();
  expect(server.names["POST /pieces/11/versions"]).toBe("a");
});

test("what is in the trash can be read, but not restored or named", async () => {
  open("/write/11/versions?version=5", { "GET /pieces/11": { ...hall, place: "trash" } });
  expect(await screen.findByText(/This is in the trash/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Restore this version" })).toBeNull();
  fireEvent.click(button("More"));
  expect(screen.queryByRole("menuitem", { name: "Change the name" })).toBeNull();
});

test("one that is no longer kept, and one that went along with its piece", async () => {
  open("/write/11/versions?version=99", {
    "GET /versions/99": { error: "not_found", status: 404 },
  });
  await title("This version is no longer kept");
  expect(screen.getByRole("link", { name: /Before the March review/ })).toBeTruthy();
});
test("the address of a version leads to the piece whose version it is now", async () => {
  open("/write/11/versions?version=50", {
    "GET /versions/50": { ...texts["GET /versions/5"], id: 50, piece_id: 13 },
    "GET /pieces/13": { ...hall, id: 13 },
    "GET /pieces/13/versions": [{ ...all[4], id: 50 }],
  });
  await waitFor(() => {
    expect(location.pathname + location.search).toBe("/write/13/versions?version=50");
  });
});

test("an answer that comes late changes nothing for someone who has moved on", async () => {
  let answer: (text: VersionText) => void = () => undefined;
  open("/write/11/versions", {
    "GET /versions/8": () => new Promise<VersionText>((resolve) => (answer = resolve)),
  });
  fireEvent.click(await screen.findByRole("link", { name: /Before the outline changed/ }));
  await title("Yesterday, 2:05 PM");
  const other = link(/Before the March review/);
  other.focus();
  answer(texts["GET /versions/8"] as VersionText);
  await screen.findByRole("textbox");
  expect(document.activeElement).toBe(other);
});

test("a version that is slow to come does not take the place of the one chosen after it", async () => {
  let answer: (text: VersionText) => void = () => undefined;
  open("/write/11/versions", {
    "GET /versions/8": () => new Promise<VersionText>((resolve) => (answer = resolve)),
  });
  fireEvent.click(await screen.findByRole("link", { name: /Before the outline changed/ }));
  await title("Yesterday, 2:05 PM");
  fireEvent.click(link(/Before the March review/));
  await screen.findByRole("textbox");
  answer(texts["GET /versions/8"] as VersionText);
  await settle(100);
  expect(screen.getByRole("textbox").textContent).toContain("wet");
  await title("Tuesday, December 22, 2:30 PM");
});

test("the way back after a restore leads to the comparison with what was there before", async () => {
  open("/write/11/versions?version=5&with=now", {
    "GET /versions/20": { ...made, piece_id: 11, title: "A rented hall", text: present },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  fireEvent.click(await screen.findByRole("link", { name: "See the text from before" }));
  await title("What changed since today, 3:00 PM");
  expect(location.search).toBe("?version=20&with=now");
});

/** Types in the writing screen while nothing can be saved, and goes to the versions. */
async function leaveUnsaved(server: ReturnType<typeof open>) {
  let answer: () => void = () => undefined;
  const saved = { revision: 5, words: 1, saved_at: hall.updated_at };
  server.routes["PUT /pieces/11/text"] = () =>
    new Promise<object>((resolve) => {
      answer = () => {
        resolve(saved);
      };
    });
  const text = await screen.findByRole("textbox", { name: /^Text of/ });
  const { view } = (text as HTMLElement & { editor: Editor }).editor;
  act(() => {
    view.dispatch(view.state.tr.insertText("Unsaved ", 1));
  });
  fireEvent.click(link("Earlier versions"));
  await settle(5_000);
  await title("Earlier versions");
  return () => {
    server.routes["PUT /pieces/11/text"] = saved;
    answer();
  };
}

test("the text now is that of this window, also before it is saved", async () => {
  await leaveUnsaved(open("/write/11"));
  fireEvent.click(await screen.findByRole("link", { name: /Before the March review/ }));
  fireEvent.click(await screen.findByRole("link", { name: "Compare with now" }));
  await title("What changed since Tuesday, December 22, 2:30 PM");
  await waitFor(() => {
    expect(document.querySelector(".compared")?.textContent ?? "").toContain("Unsaved");
  });
});

test("the text now gets a name only when the last words are in it", async () => {
  const server = open("/write/11", {
    "POST /pieces/11/versions": { ...version(21, made.created_at), piece_id: 11 },
  });
  const save = await leaveUnsaved(server);
  fireEvent.click(await screen.findByRole("button", { name: "Name the text as it is now" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Before I cut it" } });
  fireEvent.click(button("Save the name"));
  await settle(1_000);
  expect(server.count("POST /pieces/11/versions")).toBe(0);
  save();
  await settle(100);
  expect(server.count("POST /pieces/11/versions")).toBe(1);
});

test.each([2, 3])(
  "back and forth while the chapter opens, %i visits: only the last one has it",
  async (visits) => {
    const answers: (() => void)[] = [];
    const server = open("/write/11/versions?version=5", {
      "POST /pieces/11/editing": () =>
        new Promise<object>((resolve) => {
          answers.push(() => {
            resolve({ token: `t${answers.length}`, piece: hall });
          });
        }),
    });
    for (let count = 0; count < visits; count++) {
      await title("Tuesday, December 22, 2:30 PM");
      fireEvent.click(link(/^Back to/));
      await screen.findByText("Opening the page");
      await settle(100);
      if (count === visits - 1) break;
      act(() => {
        history.back();
      });
      await settle(100);
    }
    expect(answers).toHaveLength(1);
    answers[0]?.();
    await settle(100);
    // The first one was let go of, and one between them never asked.
    expect(server.count("POST /pieces/11/editing/leave")).toBe(1);
    expect(answers).toHaveLength(2);
    answers[1]?.();
    const text = await screen.findByRole("textbox", { name: /^Text of/ });
    expect(text.getAttribute("contenteditable")).toBe("true");
    expect(server.count("POST /pieces/11/editing")).toBe(2);
  },
);

test("a chapter that waits for a restore says so, and a second restore says why it cannot be", async () => {
  let answer: (what: object) => void = () => undefined;
  const server = open("/write/11/versions?version=5", {
    "POST /pieces/11/restore": () => new Promise<object>((resolve) => (answer = resolve)),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  await settle(100);
  fireEvent.click(link(/^Back to/));
  expect((await screen.findByText(/being restored/)).textContent).toBe(
    "An earlier version of this is being restored. It opens when that is done.",
  );
  act(() => {
    history.back();
  });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This version was not restored. Another one is being restored in this text just now. Try again when that is done.Close",
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  answer({ ...hall, kept: made });
  await screen.findByText(/has the text from/);
  expect(server.count("POST /pieces/11/restore")).toBe(1);
});

test("two presses at once restore it once", async () => {
  let answer: (what: object) => void = () => undefined;
  const server = open("/write/11/versions?version=5", {
    "POST /pieces/11/restore": () => new Promise<object>((resolve) => (answer = resolve)),
  });
  const restore = await screen.findByRole("button", { name: "Restore this version" });
  act(() => {
    restore.click();
    restore.click();
  });
  await settle(1_000);
  // The second one is not taken for a window that is in the way either.
  expect(screen.queryByRole("dialog")).toBeNull();
  answer({ ...hall, kept: made });
  await screen.findByText(/This is the text from/);
  expect(server.count("POST /pieces/11/restore")).toBe(1);
});

test("a restore says that it is not known only if the server was asked", async () => {
  const offline = () => Promise.reject(new TypeError("no connection"));
  const server = open("/write/11/versions?version=5", { "POST /pieces/11/restore": offline });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "This version may not have been restored. The server cannot be reached.",
  );
  server.routes["POST /pieces/11/editing"] = offline;
  fireEvent.click(button("Restore this version"));
  await settle(100);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "This version was not restored. The server cannot be reached.",
  );
  expect(server.count("POST /pieces/11/restore")).toBe(1);
});

test("what came of a restore is said on the page that is there by then", async () => {
  let answer: (what: object) => void = () => undefined;
  const server = open("/write/11/versions?version=5", {
    "POST /pieces/11/restore": () => new Promise<object>((resolve) => (answer = resolve)),
  });
  const begin = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
    await settle(100);
  };
  await begin();
  fireEvent.click(link("Settings"));
  await settle(100);
  expect(location.pathname).toMatch(/^\/settings/);
  const { activeElement } = document;
  answer({ ...hall, kept: made });
  expect((await screen.findByText(/has the text from/)).textContent).toBe(
    "“1. A rented hall” has the text from Tuesday, December 22, 2:30 PM again. What was there before is kept with the earlier versions as “Before a restore”, today, 3:00 PM.",
  );
  expect(location.pathname).toMatch(/^\/settings/);
  expect(document.activeElement).toBe(activeElement);
  expect(link("See the text from before").getAttribute("href")).toBe(
    "/write/11/versions?version=20&with=now",
  );
  fireEvent.click(button("Close"));
  expect(screen.queryByText(/has the text from/)).toBeNull();

  // Another version of the same text counts as another page, and a refusal is told too.
  act(() => {
    history.back();
  });
  await title("Tuesday, December 22, 2:30 PM");
  await begin();
  fireEvent.click(link(/Before the outline changed/));
  await title("Yesterday, 2:05 PM");
  answer({ error: "in_trash", status: 409 });
  expect((await screen.findByRole("alert")).textContent).toContain(
    "“1. A rented hall” was not restored. This is in the trash.",
  );
  expect(location.search).toBe("?version=8");
  fireEvent.click(link(/Before the March review/));
  await begin();
  fireEvent.click(link(/Before the outline changed/));
  answer({ ...hall, kept: made });
  await screen.findByText(/has the text from/);
  expect(`${location.pathname}${location.search}`).toBe("/write/11/versions?version=8");
  expect(server.count("POST /pieces/11/restore")).toBe(3);
});

test("closing what came of a restore gives the focus back, in the text and on another page", async () => {
  let answer: (what: object) => void = () => undefined;
  open("/write/11/versions?version=5", {
    "POST /pieces/11/restore": () => new Promise<object>((resolve) => (answer = resolve)),
  });
  const close = () => {
    const box = within(screen.getByRole("region", { name: "Restored meanwhile" }));
    const one = box.getByRole("button", { name: "Close" });
    one.focus();
    fireEvent.click(one);
    expect(screen.queryByRole("region", { name: "Restored meanwhile" })).toBeNull();
  };
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  await settle(100);
  fireEvent.click(link(/^Back to/));
  await settle(100);
  answer({ ...hall, kept: made });
  await settle(1_000);
  const text = screen.getByRole("textbox", { name: "Text of A rented hall" });
  expect(document.activeElement).toBe(text);
  close();
  expect(document.activeElement).toBe(text);

  act(() => {
    history.back();
  });
  fireEvent.click(await screen.findByRole("button", { name: "Restore this version" }));
  await settle(100);
  fireEvent.click(link("Settings"));
  await settle(100);
  answer({ ...hall, kept: made });
  await settle(100);
  const button = screen.getByRole("button", { name: "Sign out" });
  button.focus();
  close();
  expect(document.activeElement).toBe(button);
});

test("of a piece that is part of this now, the rest of the chapter is not taken as added", async () => {
  const part = block("doc", p("The piano was out of tune."), p("Nobody minded much."));
  open("/write/11/versions?version=3&with=now", {
    "GET /versions/3": { ...(texts["GET /versions/3"] as VersionText), text: part },
  });
  expect(await screen.findByText("2 words added, 1 removed, in 1 place.")).toBeTruthy();
  expect(button(/around it in the chapter/)).toBeTruthy();
});

test("a difference that no rule tells of is said, and can be restored", async () => {
  // The heading was typed anew.
  const text = JSON.parse(JSON.stringify(present).replace("gathering", "typedanew")) as object;
  open("/write/11/versions?version=5&with=now", {
    "GET /versions/5": { ...(texts["GET /versions/5"] as VersionText), text },
  });
  expect(await screen.findByText(/Something in the formatting is different/)).toBeTruthy();
  expect(button("Restore this version")).toBeTruthy();
});

test("that a restore leaves the title is said beside the comparison too", async () => {
  open("/write/11/versions?version=5&with=now", {
    "GET /versions/5": { ...(texts["GET /versions/5"] as VersionText), title: "The hall" },
  });
  expect(
    await screen.findByText(
      "The title was “The hall” then. Restoring leaves the title as it is now.",
    ),
  ).toBeTruthy();
});

test("a heading that comes late leaves the focus where someone has gone", async () => {
  let answer: (list: Version[]) => void = () => undefined;
  open("/write/11/versions?version=5", {
    "GET /pieces/11/versions": () => new Promise<Version[]>((resolve) => (answer = resolve)),
  });
  const settings = await screen.findByRole("link", { name: "Settings" });
  settings.focus();
  answer(all);
  await title("Tuesday, December 22, 2:30 PM");
  expect(document.activeElement).toBe(settings);
});

test("after midnight today is yesterday, and new versions are there, with the focus left alone", async () => {
  vi.setSystemTime(new Date("2026-12-29T04:58:00Z")); // 11:58 PM
  const last = version(9, "2026-12-29T04:50:00Z");
  const server = open("/write/11/versions?version=9", {
    "GET /pieces/11/versions": [last, ...all.slice(1)],
    "GET /versions/9": { ...(texts["GET /versions/9"] as VersionText), ...last },
  });
  await title("Today, 11:50 PM");
  const row = link(/11:50 PM/);
  row.focus();
  // One more in the same hour, after which the first is folded unless it is looked at.
  const newer = version(30, "2026-12-29T04:59:30Z");
  server.routes["GET /pieces/11/versions"] = [newer, last, ...all.slice(1)];
  await settle(121_000);
  await title("Yesterday, 11:50 PM");
  expect(screen.getByRole("region", { name: "Yesterday, December 28" })).toBeTruthy();
  expect(link(/11:59 PM/)).toBeTruthy();
  expect(document.activeElement).toBe(link(/11:50 PM/));
  expect(document.title).toBe("Yesterday, 11:50 PM, CLC Book");
});

test("when the page is shown again the list is read anew, and keeps the focus", async () => {
  const server = open("/write/11/versions");
  await screen.findByRole("link", { name: /Before the March review/ });
  const row = link(/2:55 PM/);
  row.focus();
  // It was the last of its hour, and is still there when another one is.
  const newer = version(31, "2026-12-22T19:58:00Z");
  server.routes["GET /pieces/11/versions"] = [...all.slice(0, 2), newer, ...all.slice(2)];
  const show = () => {
    document.dispatchEvent(new Event("visibilitychange"));
  };
  act(show);
  await screen.findByRole("link", { name: /2:58 PM/ });
  expect(document.activeElement).toBe(link(/2:55 PM/));
  // With no connection what is there stays.
  server.routes["GET /pieces/11/versions"] = { error: "unavailable", status: 503 };
  act(show);
  await settle(100);
  expect(link(/2:58 PM/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a list that was asked for before a name was changed does not bring the old one back", async () => {
  let answer: (list: Version[]) => void = () => undefined;
  const server = open("/write/11/versions?version=5", {
    "PATCH /versions/5": version(5, "2026-12-22T19:30:00Z", { reason: "named" }),
  });
  await title("Tuesday, December 22, 2:30 PM");
  server.routes["GET /pieces/11/versions"] = () =>
    new Promise<Version[]>((resolve) => (answer = resolve));
  document.dispatchEvent(new Event("visibilitychange"));
  fireEvent.click(await screen.findByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Take the name away" }));
  await screen.findByText(/was taken away/);
  answer(all);
  await settle(100);
  expect(screen.queryByRole("link", { name: /Before the March review/ })).toBeNull();
});

test("on a phone the list and the version are pages of their own", async () => {
  setWidth(24);
  open();
  fireEvent.click(await screen.findByRole("link", { name: /Before the March review/ }));
  await title("Tuesday, December 22, 2:30 PM");
  expect(screen.queryByRole("region", { name: "Tuesday, December 22" })).toBeNull();
  fireEvent.click(link("All earlier versions"));
  await title("Earlier versions");
  expect(screen.getByRole("region", { name: "Tuesday, December 22" })).toBeTruthy();
});

test("the writing screen leads here, once its words are saved", async () => {
  const server = open("/write/11");
  await screen.findByRole("textbox", { name: /^Text of/ });
  fireEvent.click(link("Earlier versions"));
  await title("Earlier versions");
  expect(location.pathname).toBe("/write/11/versions");
  await settle();
  expect(server.count("POST /pieces/11/editing/leave")).toBe(1);
});

const suggested = (was: string, now: string, id: string) => ({
  ...{ type: "text", text: was },
  marks: [
    {
      type: "suggestion",
      attrs: { id: id.padEnd(12, "0"), by: "An Editor", was, words: [words(now)] },
    },
  ],
});
const withSuggested = (...ids: string[]) =>
  block("doc", ...ids.map((id) => line(words("They "), suggested("recieve", "receive", id))));
const plainAs = (count: number) =>
  block("doc", ...Array.from({ length: count }, () => p("They recieve")));

test.each<[string, object, object, string]>([
  [
    "all are gone from the text",
    withSuggested("one", "two"),
    plainAs(2),
    "No words are different. This version has 2 suggested changes, and the text now has none.",
  ],
  [
    "the version has none",
    plainAs(1),
    withSuggested("one"),
    "No words are different. This version has no suggested changes, and the text now has 1.",
  ],
  [
    "both have as many",
    withSuggested("one"),
    withSuggested("two"),
    "No words are different. This version and the text now have different suggested changes.",
  ],
])("suggested changes that differ are said, and can be restored: %s", async (_, was, now, says) => {
  open("/write/11/versions?version=5&with=now", {
    "GET /pieces/11": { ...hall, text: now },
    "GET /versions/5": { ...(texts["GET /versions/5"] as VersionText), text: was },
  });
  expect(await screen.findByText(says)).toBeTruthy();
  expect(screen.queryByText(/Nothing changed/)).toBeNull();
  expect(button("Restore this version")).toBeTruthy();
});

test("with other words the number of suggested changes is said too, and not if it is the same", async () => {
  const more = block("doc", ...(plainAs(1) as { content: object[] }).content, p("And more."));
  open("/write/11/versions?version=5&with=now", {
    "GET /pieces/11": { ...hall, text: more },
    "GET /versions/5": {
      ...(texts["GET /versions/5"] as VersionText),
      text: withSuggested("one"),
    },
  });
  expect(await screen.findByText("2 words added, 0 removed, in 1 place.")).toBeTruthy();
  expect(
    screen.getByText("This version has 1 suggested change, and the text now has none."),
  ).toBeTruthy();
});

test("two versions with other suggested changes are not said to be the same", async () => {
  open("/write/11/versions?version=5&with=7", {
    "GET /versions/5": { ...(texts["GET /versions/5"] as VersionText), text: withSuggested("one") },
    "GET /versions/7": { ...(texts["GET /versions/7"] as VersionText), text: plainAs(1) },
  });
  expect(
    await screen.findByText(
      "No words are different. The earlier one has 1 suggested change, and the later one has none.",
    ),
  ).toBeTruthy();
});
