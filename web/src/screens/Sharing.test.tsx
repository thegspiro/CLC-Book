import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { password, preview, problem, shared } from "../sharing/sample";
import { forgetTicks } from "../sharing/ticks";
import type { SharingData } from "../sharing/types";
import { fakeServer, me, setWidth } from "../testing";
import { sample } from "../writing/sample";

const site = { public_origin: "https://book.example.org" };
const home = "findingahome";

type Routes = Parameters<typeof fakeServer>[0];
function open(path: string, routes: Routes = {}, who: object = me) {
  history.replaceState(null, "", path);
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": sample(),
    "GET /sources": [],
    "GET /subjects": [],
    "GET /sharing": {
      ...{ parts: [], passwords: [], comments_waiting: 0, has_comments: false },
    } satisfies SharingData,
    ...routes,
  });
  render(<App origin={site.public_origin} site={site} />);
  return server;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const link = (name: string | RegExp) => screen.getByRole("link", { name });
const heading = (name: string) => screen.findByRole("heading", { name });
const lineOf = (setting: HTMLElement) => within(setting.closest("li") as HTMLElement);
const refused = (error: string, status = 409) => ({ error, status });

let copied: string[];
beforeEach(() => {
  forgetTicks();
  copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) => {
        copied.push(text);
        return Promise.resolve();
      },
    },
  });
});

// --- the way there

test("only an admin finds Sharing", async () => {
  open("/sharing", {}, { ...me, role: "contributor" });
  await heading("There is no page here");
  expect(screen.queryByRole("link", { name: "Sharing" })).toBeNull();
});

test("Sharing comes after Export, and on a phone it is in the account menu", async () => {
  open("/settings");
  await heading("Viewing");
  const names = () =>
    within(screen.getByRole("navigation", { name: "Main" }))
      .getAllByRole("link")
      .map((one) => one.textContent);
  expect(names().slice(-3)).toEqual(["Export", "Sharing", "Settings"]);
  act(() => {
    setWidth(24);
  });
  expect(names()).not.toContain("Sharing");
  fireEvent.click(button("Account"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Sharing" }));
  await heading("Sharing");
  expect(location.pathname).toBe("/sharing");
});

// --- the list

const setting = (name: string | RegExp) => screen.findByRole("button", { name });

test("each chapter and section has a setting, and all begin as private", async () => {
  open("/sharing");
  await setting("Private: who can read 1. A rented hall");
  expect(screen.queryByRole("button", { name: /Finding a home/ })).toBeNull();
  fireEvent.click(button(/^2 private sections/));
  fireEvent.click(await setting("Private: who can read Finding a home"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Guests/ }));
  expect(location.pathname + location.search).toBe(`/sharing/11/${home}?for=guests`);
});

test("a shared part has its link, what changed since, and the way to close it", async () => {
  const parts = [
    shared(1, 11, { names_changed: true, text_changed: true }),
    shared(2, 11, { heading_id: home, audience: "guests", title: "Finding a home" }),
    shared(3, 13, { text_changed: true, title: "The new building" }),
  ];
  const server = open("/sharing", {
    "GET /sharing": { parts, passwords: [] },
    "POST /sharing/1/take-down": { parts: parts.slice(1), passwords: [] },
  });
  const first = lineOf(await setting("Public: who can read 1. A rented hall"));
  expect(first.getAllByText(/^A published name in it has changed/)).toHaveLength(1);
  expect(first.getByRole("link", { name: /^Publish again/ }).getAttribute("href")).toBe(
    "/sharing/11?for=public",
  );
  // It is shared, so it is there without unfolding the others.
  const section = lineOf(await setting("Guests: who can read Finding a home"));
  expect(section.queryByRole("link", { name: /^Publish again/ })).toBeNull();
  expect(
    lineOf(await setting(/^Public: who can read 3/)).getByText(/^You have changed the text/),
  ).toBeTruthy();
  expect(screen.getByText(/still have an old name|still has an old name/)).toBeTruthy();

  fireEvent.click(section.getByRole("button", { name: /^Copy link/ }));
  await section.findByText("Copied.");
  expect(copied).toEqual([`${location.origin}/read/slug-2`]);

  const down = button(/^Take down ?1\. A rented hall$/);
  down.focus();
  fireEvent.click(down);
  await screen.findByText(/^“1. A rented hall” is private now/);
  expect(document.activeElement).toBe(button("Private: who can read 1. A rented hall"));
  expect(server.names["POST /sharing/1/take-down"]).toBe("a");
});

test("choosing Private takes it down", async () => {
  const server = open("/sharing", {
    "GET /sharing": { parts: [shared(1, 11)], passwords: [] },
    "POST /sharing/1/take-down": { parts: [], passwords: [] },
  });
  fireEvent.click(await setting("Public: who can read 1. A rented hall"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^Private/ }));
  await setting("Private: who can read 1. A rented hall");
  expect(server.count("POST /sharing/1/take-down")).toBe(1);
});

test("a part that could not be taken down is said to be open still", async () => {
  open("/sharing", {
    "GET /sharing": { parts: [shared(1, 11)], passwords: [] },
    "POST /sharing/1/take-down": refused("unavailable", 503),
  });
  fireEvent.click(await setting(/^Take down ?1\. A rented hall$/));
  expect((await screen.findByRole("alert")).textContent).toMatch(/may still be open/);
  await setting("Public: who can read 1. A rented hall");
});

test("parts that left the outline are below it, and what is gone can only go off the list", async () => {
  const parts = [
    shared(1, null, { is_there: "gone", title: "The old mill", names_changed: false }),
    shared(2, 77, { is_there: "trash", title: "The ferry" }),
  ];
  open("/sharing", {
    "GET /sharing": { parts, passwords: [] },
    "POST /sharing/1/take-down": { parts: parts.slice(1), passwords: [] },
  });
  const below = within(await screen.findByRole("region", { name: "Not in the outline" }));
  const [gone, trashed] = below.getAllByRole("listitem").map((one) => within(one));
  expect(gone?.queryByRole("button", { name: /Copy link|Take down/ })).toBeNull();
  expect(gone?.queryByRole("link")).toBeNull();
  expect(trashed?.getByText(/^It is in the trash/)).toBeTruthy();
  expect(trashed?.getByRole("button", { name: /^Take down ?The ferry$/ })).toBeTruthy();
  fireEvent.click(button(/^Take off the list ?The old mill$/));
  await waitFor(() => {
    expect(below.queryByText("The old mill")).toBeNull();
  });
  await screen.findByText("“The old mill” is off the list.");
});

test("if the outline cannot be opened, what is shared can still be taken down", async () => {
  open("/sharing", {
    "GET /outline": refused("unavailable", 503),
    "GET /sharing": { parts: [shared(1, 11)], passwords: [] },
  });
  await setting(/^Take down ?A rented hall$/);
});

test("a list that cannot be opened can be tried again", async () => {
  const server = open("/sharing", { "GET /sharing": refused("unavailable", 503) });
  await screen.findByRole("alert");
  // Nothing may look private while that is not known.
  expect(screen.queryByRole("button", { name: /who can read/ })).toBeNull();
  server.routes["GET /sharing"] = { parts: [], passwords: [] };
  fireEvent.click(button("Try again"));
  await setting("Private: who can read 1. A rented hall");
});

/** Answers when the test says so. */
function later() {
  let give: (answer: object) => void = () => undefined;
  const answer = new Promise<object>((done) => (give = done));
  const settle = (now: object) =>
    act(async () => {
      give(now);
      await new Promise((done) => setTimeout(done));
    });
  return { answer: () => answer, settle };
}

test("a private section says that the chapter around it is open", async () => {
  open("/sharing", { "GET /sharing": { parts: [shared(1, 11)], passwords: [] } });
  await setting("Public: who can read 1. A rented hall");
  expect(screen.queryByRole("button", { name: /^2 private sections/ })).toBeNull();
  fireEvent.click(button(/^2 sections that are open with the chapter/));
  const line = lineOf(await setting("Private: who can read Finding a home"));
  expect(line.getByText("Anyone can read it in the chapter, which is public.")).toBeTruthy();
  fireEvent.click(button("Private: who can read Finding a home"));
  expect(screen.getByRole("menuitemradio", { name: /^Private/ }).textContent).not.toMatch(
    /Only people with an account/,
  );
});

test("if the chapter has changed since, a section only may be open", async () => {
  const parts = [shared(1, 11, { text_changed: true })];
  open("/sharing", { "GET /sharing": { parts, passwords: [] } });
  fireEvent.click(await setting(/^2 sections that may be open with the chapter/));
  expect(screen.getAllByText(/^Anyone may be able to read it in the chapter/)).toHaveLength(2);
});

test("a section that is taken down is not called private while its chapter is open", async () => {
  const inside = shared(2, 11, { heading_id: home, audience: "guests", title: "Finding a home" });
  open("/sharing", {
    "GET /sharing": { parts: [shared(1, 11), inside], passwords: [] },
    "POST /sharing/2/take-down": { parts: [shared(1, 11)], passwords: [] },
  });
  const line = lineOf(await setting("Guests: who can read Finding a home"));
  expect(line.getByText(/^Anyone can read it in the chapter/)).toBeTruthy();
  fireEvent.click(line.getByRole("button", { name: /^Take down/ }));
  const said = await screen.findByText(/^The link of “Finding a home” no longer opens it/);
  expect(said.textContent).toMatch(
    /anyone can still read it in the chapter.*take down the chapter/,
  );
  expect(screen.queryByText(/is private now/)).toBeNull();
});

test("two parts can be taken down at the same time, whichever answer comes first", async () => {
  const [one, two] = [shared(1, 11), shared(2, 13, { title: "The new building" })];
  const [first, second] = [later(), later()];
  const server = open("/sharing", {
    "GET /sharing": { parts: [one, two], passwords: [] },
    "POST /sharing/1/take-down": first.answer,
    "POST /sharing/2/take-down": second.answer,
  });
  fireEvent.click(await setting(/^Take down ?1\. A rented hall$/));
  fireEvent.click(button(/^Take down ?3\. /));
  expect(server.count("POST /sharing/2/take-down")).toBe(1);
  server.routes["GET /sharing"] = { parts: [], passwords: [] };
  // The server did the second one first, so its answer still has the other one.
  await second.settle({ parts: [one], passwords: [] });
  await first.settle({ parts: [], passwords: [] });
  await setting("Private: who can read 1. A rented hall");
  await setting(/^Private: who can read 3\. /);
  expect(screen.getByText(/A rented hall.*private now.*private now/)).toBeTruthy();
});

test("an old answer does not open again what was taken down since", async () => {
  const [one, two] = [shared(1, 11), shared(2, 13, { title: "The new building" })];
  const [first, second] = [later(), later()];
  const server = open("/sharing", {
    "GET /sharing": { parts: [one, two], passwords: [] },
    "POST /sharing/1/take-down": first.answer,
    "POST /sharing/2/take-down": second.answer,
  });
  fireEvent.click(await setting(/^Take down ?1\. A rented hall$/));
  fireEvent.click(button(/^Take down ?3\. /));
  server.routes["GET /sharing"] = refused("unavailable", 503);
  await second.settle({ parts: [], passwords: [] });
  await first.settle({ parts: [two], passwords: [] });
  expect(button(/^Private: who can read 3\. /)).toBeTruthy();
});

test("a part that could not be taken down is told on whatever screen is open by then", async () => {
  const closing = later();
  open("/sharing", {
    "GET /sharing": { parts: [shared(1, 11)], passwords: [] },
    "POST /sharing/1/take-down": closing.answer,
  });
  fireEvent.click(await setting(/^Take down ?1\. A rented hall$/));
  fireEvent.click(link("Settings"));
  await heading("Viewing");
  await closing.settle(refused("server_error", 500));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /“1\. A rented hall” may still be open/,
  );
  fireEvent.click(link("Open Sharing"));
  await heading("Sharing");
  expect((await screen.findByRole("alert")).textContent).toMatch(/may still be open/);
  fireEvent.click(button("Close"));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a part that is not there any more is not looked for on the same screen", async () => {
  const server = open("/sharing", {
    "GET /sharing": { parts: [shared(1, 11)], passwords: [] },
    "POST /sharing/1/take-down": refused("not_found", 404),
  });
  const down = await setting(/^Take down ?1\. A rented hall$/);
  server.routes["GET /sharing"] = { parts: [], passwords: [] };
  fireEvent.click(down);
  await screen.findByText(/^“1\. A rented hall” was gone already/);
  await setting("Private: who can read 1. A rented hall");
  expect(screen.queryByText(/Look at the Sharing screen/)).toBeNull();
});

test("a part whose answer was lost is not called open once the list says otherwise", async () => {
  const server = open("/sharing", {
    "GET /sharing": { parts: [shared(1, 11)], passwords: [] },
    "POST /sharing/1/take-down": refused("unavailable", 503),
  });
  const down = await setting(/^Take down ?1\. A rented hall$/);
  server.routes["GET /sharing"] = { parts: [], passwords: [] };
  fireEvent.click(down);
  await screen.findByText(/^“1\. A rented hall” is private now/);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("what is told of a lost publish does not wait for the list", async () => {
  const list = later();
  const server = open(path, { [ask]: preview(), [publish]: refused("server_error", 500) });
  await screen.findByText("Bert brought the piano.");
  server.routes["GET /sharing"] = list.answer;
  fireEvent.click(toPublish());
  expect((await screen.findByRole("alert")).textContent).toMatch(/not known whether/);
});

test("a password that could not be canceled is told on whatever screen is open by then", async () => {
  const canceling = later();
  open("/sharing", {
    "GET /sharing": { parts: [], passwords: [password(5)] },
    "POST /sharing/passwords/5/cancel": canceling.answer,
  });
  fireEvent.click(await setting("Cancel Reading group"));
  fireEvent.click(button("Cancel the password"));
  fireEvent.click(link("Settings"));
  await heading("Viewing");
  await canceling.settle(refused("unavailable", 503));
  expect((await screen.findByRole("alert")).textContent).toMatch(/“Reading group” may still work/);
});

// --- the preview

const ask = "POST /sharing/preview";
const publish = "POST /sharing/publish";
const path = "/sharing/11?for=guests";
const toPublish = () => button(/^Publish for/);
const isOff = () => toPublish().getAttribute("aria-disabled") === "true";

test("the preview is being made, then shows what readers get", async () => {
  let release: (answer: object) => void = () => undefined;
  const server = open(path, { [ask]: () => new Promise<object>((done) => (release = done)) });
  await screen.findByText(/^Making the preview/);
  expect(isOff()).toBe(true);
  await waitFor(() => {
    expect(server.bodies[ask]).toEqual({ piece_id: 11, heading_id: null, audience: "guests" });
  });
  await act(async () => {
    release(
      preview({
        real_names: ["Ruth Ellison", "Zoë Šimek"],
        warnings: [{ code: "come_back", count: 2 }],
      }),
    );
    await Promise.resolve();
  });
  await screen.findByText("Bert brought the piano.");
  expect(screen.getByText(/Ruth Ellison and Zoë Šimek/)).toBeTruthy();
  expect(screen.getByText(/^2 places to come back to/)).toBeTruthy();
  expect(screen.getAllByText(/hides a name, not a person/)).toHaveLength(1);
  expect(isOff()).toBe(false);
});

test("nothing is published until each problem is ticked", async () => {
  const problems = [problem("k1", "name_untagged"), problem("k2", "stand_in_missing")];
  const server = open(path, {
    [ask]: preview({ problems }),
    [publish]: { parts: [shared(9, 11, { audience: "guests" })], passwords: [] },
    "GET /sharing": { parts: [], passwords: [password(1)] },
  });
  await screen.findByText(/^2 things are left/);
  fireEvent.click(toPublish());
  expect(server.count(publish)).toBe(0);
  const [one, two] = screen.getAllByRole("checkbox", { name: /^This is fine/ });
  fireEvent.click(one as HTMLElement);
  await screen.findByText(/^1 thing is left/);
  expect(isOff()).toBe(true);
  fireEvent.click(two as HTMLElement);
  expect(isOff()).toBe(false);
  server.routes["GET /sharing"] = {
    parts: [shared(9, 11, { audience: "guests" })],
    passwords: [password(1)],
  };
  fireEvent.click(toPublish());
  await screen.findByText("“A rented hall” is published for guests.");
  expect(server.bodies[publish]).toEqual({
    ...{ piece_id: 11, heading_id: null, audience: "guests", digest: "d1" },
    fine: ["k1", "k2"],
  });
  expect(location.pathname).toBe("/sharing");
});

test("nobody is pulled back to Sharing by what is published after they left", async () => {
  const publishing = later();
  const server = open(path, { [ask]: preview(), [publish]: publishing.answer });
  await screen.findByText("Bert brought the piano.");
  fireEvent.click(toPublish());
  fireEvent.click(link("Settings"));
  await heading("Viewing");
  const now = { parts: [shared(9, 11, { audience: "guests" })], passwords: [] };
  server.routes["GET /sharing"] = now;
  await publishing.settle(now);
  expect(location.pathname).toBe("/settings");
  fireEvent.click(link("Sharing"));
  await screen.findByText("“A rented hall” is published for guests.");
  // Said once.
  fireEvent.click(link("Settings"));
  fireEvent.click(link("Sharing"));
  await setting("Guests: who can read 1. A rented hall");
  expect(screen.queryByText(/is published for guests/)).toBeNull();
});

test("the list follows what is still being published", async () => {
  const publishing = later();
  const server = open(path, { [ask]: preview(), [publish]: publishing.answer });
  await screen.findByText("Bert brought the piano.");
  fireEvent.click(toPublish());
  fireEvent.click(link("Back to Sharing"));
  await setting("Private: who can read 1. A rented hall");
  expect(screen.getByText("“1. A rented hall” is still being published.")).toBeTruthy();
  const now = { parts: [shared(9, 11, { audience: "guests" })], passwords: [] };
  server.routes["GET /sharing"] = now;
  await publishing.settle(now);
  await setting("Guests: who can read 1. A rented hall");
  expect(screen.getByText("“A rented hall” is published for guests.")).toBeTruthy();
  expect(screen.queryByText(/still being published/)).toBeNull();
});

test.each([
  ["changed_since", 409, /“1\. A rented hall” was not published.*changed after the preview/],
  ["server_error", 500, /not known whether “1\. A rented hall” was published/],
  ["not_found", 404, /“1\. A rented hall” was not published.*no longer in the book/],
])("%s is told after the preview was left", async (code, status, words) => {
  const publishing = later();
  open(path, { [ask]: preview(), [publish]: publishing.answer });
  await screen.findByText("Bert brought the piano.");
  fireEvent.click(toPublish());
  fireEvent.click(link("Settings"));
  await heading("Viewing");
  await publishing.settle(refused(code, status));
  expect((await screen.findByRole("alert")).textContent).toMatch(words);
});

test("what was ticked before is ticked, and can be taken back", async () => {
  open(path, { [ask]: preview({ problems: [problem("k1", "name_untagged", { fine: true })] }) });
  const box = await screen.findByRole<HTMLInputElement>("checkbox", { name: /^This is fine/ });
  expect(box.checked).toBe(true);
  expect(isOff()).toBe(false);
  fireEvent.click(box);
  expect(isOff()).toBe(true);
});

test("ticks are kept while something is fixed on another page", async () => {
  const problems = [problem("k1", "name_untagged"), problem("k2", "something")];
  open(path, { [ask]: preview({ problems }) });
  await screen.findByText(/^2 things are left/);
  fireEvent.click(screen.getAllByRole("checkbox", { name: /^This is fine/ })[1] as HTMLElement);
  fireEvent.click(link("Sharing"));
  await heading("Sharing");
  act(() => {
    history.back();
  });
  await screen.findByText(/^1 thing is left/);
});

test("if it changed since, it is shown anew, and the ticks that still hold stay", async () => {
  const problems = [problem("k1", "name_untagged"), problem("k2", "stand_in_missing")];
  const server = open(path, {
    [ask]: preview({ problems }),
    [publish]: refused("changed_since"),
  });
  await screen.findByText(/^2 things are left/);
  for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
  server.routes[ask] = preview({
    digest: "d2",
    problems: [problem("k2", "stand_in_missing"), problem("k3", "name_untagged")],
    blocks: [{ t: "p", runs: [{ t: "text", s: "Bert sold the piano." }] }],
  });
  fireEvent.click(toPublish());
  expect((await screen.findByRole("alert")).textContent).toMatch(/changed.*nothing was published/);
  await screen.findByText("Bert sold the piano.");
  expect(screen.getAllByRole<HTMLInputElement>("checkbox").map(({ checked }) => checked)).toEqual([
    true,
    false,
  ]);
  expect(isOff()).toBe(true);
});

test("for the other readers all is looked at anew", async () => {
  const forWhom = (body: unknown) => (body as { audience: string }).audience;
  open(path, {
    [ask]: (body: unknown) => preview({ problems: [problem(forWhom(body), "stand_in_missing")] }),
    [publish]: refused("changed_since"),
  });
  const box = () => screen.findByRole<HTMLInputElement>("checkbox", { name: /^This is fine/ });
  fireEvent.click(await box());
  fireEvent.click(toPublish());
  await screen.findByText(/nothing was published/);
  fireEvent.click(screen.getByRole("radio", { name: /^Public/ }));
  expect(screen.queryByText(/nothing was published/)).toBeNull();
  await screen.findByText(/^What was fine for guests is asked again/);
  expect((await box()).checked).toBe(false);
  fireEvent.click(screen.getByRole("radio", { name: /^Guests/ }));
  await waitFor(async () => {
    expect((await box()).checked).toBe(true);
  });
  expect(screen.queryByText(/is asked again/)).toBeNull();
});

test("for anyone is another preview", async () => {
  const server = open(path, { [ask]: preview() });
  await screen.findByText("Bert brought the piano.");
  fireEvent.click(screen.getByRole("radio", { name: /^Public/ }));
  await waitFor(() => {
    expect(server.count(ask)).toBe(2);
  });
  expect(server.bodies[ask]).toMatchObject({ audience: "public" });
  expect(location.search).toBe("?for=public");
  await waitFor(() => {
    expect(isOff()).toBe(false);
  });
  expect(toPublish().textContent).toBe("Publish for anyone");
});

test("a late preview for the other readers is not taken for this one", async () => {
  const waiting: ((answer: object) => void)[] = [];
  open(path, { [ask]: () => new Promise<object>((done) => waiting.push(done)) });
  await waitFor(() => {
    expect(waiting).toHaveLength(1);
  });
  fireEvent.click(screen.getByRole("radio", { name: /^Public/ }));
  await waitFor(() => {
    expect(waiting).toHaveLength(2);
  });
  await act(async () => {
    waiting[0]?.(preview());
    await new Promise((done) => setTimeout(done));
  });
  expect(isOff()).toBe(true);
});

test("an empty part says why it cannot be published", async () => {
  open(path, {
    [ask]: preview({ blocks: [], warnings: [{ code: "nothing_written", count: 1 }] }),
  });
  await screen.findByText(/^Nothing is written here yet/);
  expect(isOff()).toBe(true);
});

test("for guests without a password nobody could read it", async () => {
  open(path, { [ask]: preview() });
  await screen.findByText(/^There is no guest password yet/);
});

test("a preview that cannot be made says why, and can be tried again", async () => {
  const server = open(path, { [ask]: refused("citations_failed", 503) });
  expect((await screen.findByRole("alert")).textContent).toMatch(/^The footnotes/);
  server.routes[ask] = preview();
  fireEvent.click(button("Try again"));
  await screen.findByText("Bert brought the piano.");
});

test("a part that is not there leads back", async () => {
  open("/sharing/99?for=guests", { [ask]: refused("not_found", 404) });
  expect((await screen.findByRole("alert")).textContent).toMatch(/no longer in the book/);
  expect(link("Back to Sharing")).toBeTruthy();
});

test("an answer that never came does not claim that nothing was published", async () => {
  open(path, { [ask]: preview(), [publish]: refused("unavailable", 503) });
  await screen.findByText("Bert brought the piano.");
  fireEvent.click(toPublish());
  expect((await screen.findByRole("alert")).textContent).toMatch(/not known whether/);
});

// --- guest passwords

test("a password is made with a suggestion, and shown once", async () => {
  let suggestions = 0;
  const server = open("/sharing", {
    "GET /sharing/passwords/suggestion": () => ({
      password: suggestions++ === 0 ? "maple river stone lamp" : "cedar boat candle hill",
    }),
    "POST /sharing/passwords": { id: 5 },
  });
  fireEvent.click(await setting("Add a password"));
  const field = await screen.findByLabelText<HTMLInputElement>("Password");
  await waitFor(() => {
    expect(field.value).toBe("maple river stone lamp");
  });
  fireEvent.click(button("Another one"));
  await waitFor(() => {
    expect(field.value).toBe("cedar boat candle hill");
  });
  fireEvent.change(screen.getByLabelText("Who it is for"), { target: { value: "Reading group" } });
  server.routes["GET /sharing"] = { parts: [], passwords: [password(5)] };
  fireEvent.click(button("Add"));
  await screen.findByText(/shown only now/);
  expect(server.bodies["POST /sharing/passwords"]).toEqual({
    label: "Reading group",
    password: "cedar boat candle hill",
  });
  fireEvent.click(button("Copy"));
  await screen.findByText("Copied.");
  expect(copied).toEqual(["cedar boat candle hill"]);
  fireEvent.click(button("Done"));
  expect(screen.queryByText("cedar boat candle hill")).toBeNull();
  expect(document.activeElement).toBe(button("Add a password"));
  await setting("Cancel Reading group");
});

test.each([
  ["invalid_label", 422, "Who it is for"],
  ["password_too_short", 422, "Password"],
  ["password_taken", 409, "Password"],
])("%s is said at its field", async (code, status, label) => {
  open("/sharing", {
    "GET /sharing/passwords/suggestion": { password: "maple river stone lamp" },
    "POST /sharing/passwords": refused(code, status),
  });
  fireEvent.click(await setting("Add a password"));
  const field = await screen.findByLabelText(label);
  fireEvent.click(button("Add"));
  await waitFor(() => {
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });
  expect(document.activeElement).toBe(field);
});

test("a suggestion that comes late does not take the place of what was typed", async () => {
  let release: (answer: object) => void = () => undefined;
  open("/sharing", {
    "GET /sharing/passwords/suggestion": () => new Promise<object>((done) => (release = done)),
  });
  fireEvent.click(await setting("Add a password"));
  const field = await screen.findByLabelText<HTMLInputElement>("Password");
  fireEvent.change(field, { target: { value: "our very own words" } });
  await act(async () => {
    release({ password: "maple river stone lamp" });
    await new Promise((done) => setTimeout(done));
  });
  expect(field.value).toBe("our very own words");
});

test("canceling a password asks first, and tells how it was used", async () => {
  const used = { entered: 12, devices: 3, last_used_at: "2026-12-20T12:00:00Z" };
  const server = open("/sharing", {
    "GET /sharing": { parts: [], passwords: [password(5, used), password(6, { label: "Choir" })] },
    "POST /sharing/passwords/5/cancel": null,
  });
  await screen.findByText(/Entered 12 times, on about 3 devices/);
  fireEvent.click(button("Cancel Reading group"));
  const dialog = within(screen.getByRole("dialog", { name: "Cancel “Reading group”?" }));
  fireEvent.click(dialog.getByRole("button", { name: "Keep it" }));
  expect(server.count("POST /sharing/passwords/5/cancel")).toBe(0);
  fireEvent.click(button("Cancel Reading group"));
  server.routes["GET /sharing"] = {
    parts: [],
    passwords: [
      password(5, { ...used, canceled_at: "2026-12-21T12:00:00Z" }),
      password(6, { label: "Choir" }),
    ],
  };
  fireEvent.click(button("Cancel the password"));
  await screen.findByText(/^“Reading group” is canceled/);
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Cancel Reading group" })).toBeNull();
  });
  expect(button("Cancel Choir")).toBeTruthy();
  fireEvent.click(button("1 canceled password"));
  expect(screen.getByText(/Canceled December 21, 2026/)).toBeTruthy();
});
