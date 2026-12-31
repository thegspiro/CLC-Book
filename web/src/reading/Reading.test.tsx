import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { Outdated } from "../screens/Outdated";
import { fakeServer } from "../testing";

const site = { public_origin: "https://book.example.org" };
const open = (path: string) => {
  history.replaceState(null, "", path);
  return render(<App origin={site.public_origin} site={site} />);
};

const mill = { slug: "the-mill", title: "The Mill", audience: "public" };
const flood = { slug: "the-flood", title: "The Flood", audience: "guests" };
const outside = {
  title: "River Town",
  author: "Test Author",
  parts: [mill],
  is_guest: false,
  asks: true,
};
const inside = { ...outside, parts: [mill, flood], is_guest: true };
const release = (title: string, words: string, audience = "public") => ({
  title,
  audience,
  published_at: "2026-03-01T09:00:00Z",
  blocks: [{ t: "p", runs: [{ t: "text", s: words }] }],
});
const millText = release("The Mill", "The wheel turned.");
const floodText = release("The Flood", "The water rose.", "guests");
const refused = { error: "guest_password", status: 401 };

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
const password = () => screen.findByLabelText<HTMLInputElement>("Guest password");
const enter = async (words: string) => {
  fireEvent.change(await password(), { target: { value: words } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
};

/** A server that lets in whoever has typed the password, as the real one does. */
function guarded(isIn = false) {
  const guest = { isIn };
  const server = fakeServer({
    "GET /read": () => (guest.isIn ? inside : outside),
    "GET /read/the-mill": millText,
    "GET /read/the-flood": () => (guest.isIn ? floodText : refused),
    "GET /read/the-flood/comments": { name: "Ann", comments: [], can_write: true },
    "POST /read/enter": (body) => {
      if ((body as { password: string }).password !== "maple river")
        return { error: "bad_guest_password", status: 400 };
      guest.isIn = true;
      return null;
    },
    "POST /read/leave": () => {
      guest.isIn = false;
      return null;
    },
  });
  return { ...server, guest };
}

test("the front page lists what may be read, and nobody is asked who they are", async () => {
  const { calls } = guarded();
  open("/read");
  await heading("River Town");
  expect(screen.getByText("Test Author")).toBeTruthy();
  expect(document.title).toBe("River Town");
  expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  await password();
  fireEvent.click(screen.getByRole("link", { name: "The Mill" }));
  await screen.findByText("The wheel turned.");
  expect(location.pathname).toBe("/read/the-mill");
  expect(document.title).toBe("The Mill | River Town");
  expect(document.activeElement).toBe(await heading("The Mill"));
  expect(new Set(calls)).toEqual(new Set(["GET /read", "GET /read/the-mill"]));
});

test("a book without a title or an author is still a page", async () => {
  fakeServer({ "GET /read": { ...outside, title: "", author: "", asks: false } });
  open("/read");
  await heading("The book");
  expect(document.title).toBe("The book");
  expect(screen.queryByLabelText("Guest password")).toBeNull();
});

test("nothing public yet is said plainly", async () => {
  const server = fakeServer({ "GET /read": { ...outside, parts: [], asks: false } });
  const { unmount } = open("/read");
  expect(await screen.findByText("Nothing is public yet.")).toBeTruthy();
  unmount();
  server.routes["GET /read"] = { ...inside, parts: [] };
  open("/read");
  expect(await screen.findByText("There is nothing to read here yet.")).toBeTruthy();
});

test("a guest types the password on the front page, and sees more", async () => {
  const server = guarded();
  open("/read");
  await heading("River Town");
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Type the password first.");
  expect(server.count("POST /read/enter")).toBe(0);
  await enter("wrong words");
  await waitFor(() => {
    expect(screen.getByRole("alert").textContent).toMatch(/^That password does not open/);
  });
  expect((await password()).value).toBe("wrong words");
  await enter("maple river");
  const link = await screen.findByRole("link", { name: /^The Flood/ });
  expect(link.closest("li")?.textContent).toContain("For guests");
  expect(screen.queryByLabelText("Guest password")).toBeNull();
  expect(screen.getByRole("button", { name: "Leave" })).toBeTruthy();
});

test("too many tries are explained", async () => {
  const server = guarded();
  server.routes["POST /read/enter"] = { error: "slow_down", status: 429 };
  open("/read");
  await enter("maple river");
  expect((await screen.findByRole("alert")).textContent).toContain("Wait a minute");
});

test("a guests' part without a password shows only where to type it", async () => {
  guarded();
  open("/read/the-flood");
  await heading("This part is for guests");
  await waitFor(() => {
    expect(document.title).toBe("For guests | River Town");
  });
  expect(screen.queryByText(/The Flood|The Mill/)).toBeNull();
  await enter("maple river");
  await screen.findByText("The water rose.");
  await screen.findByRole("button", { name: "Leave" });
  expect(document.title).toBe("The Flood | River Town");
});

test("after Leave nothing of the part is left", async () => {
  guarded(true);
  const { container } = open("/read/the-flood");
  await screen.findByText("The water rose.");
  fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
  await heading("This part is for guests");
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  });
  expect(container.innerHTML).not.toMatch(/water|Flood/);
  expect(document.title).toBe("For guests | River Town");
});

test("leaving that fails is said, and does not look like it worked", async () => {
  const server = guarded(true);
  server.routes["POST /read/leave"] = { error: "unavailable", status: 503 };
  open("/read/the-flood");
  fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
  expect((await screen.findByRole("alert")).textContent).toContain("You have not left yet.");
  expect(screen.getByRole("button", { name: "Leave" })).toBeTruthy();
});

test("a password that is canceled closes an open page at the next request", async () => {
  const { guest } = guarded(true);
  const { container } = open("/read/the-mill");
  await screen.findByText("The wheel turned.");
  const others = await screen.findByRole("navigation", { name: "Other parts" });
  expect(within(others).queryByRole("link", { name: "The Mill" })).toBeNull();
  guest.isIn = false;
  fireEvent.click(within(others).getByRole("link", { name: /^The Flood/ }));
  await heading("This part is for guests");
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  });
  expect(container.innerHTML).not.toMatch(/wheel|water|Flood/);
});

test("the front page forgets the guests' parts when it is opened again", async () => {
  const { guest } = guarded(true);
  open("/read/the-mill");
  await screen.findByRole("link", { name: /^The Flood/ });
  guest.isIn = false;
  fireEvent.click(screen.getByRole("link", { name: "River Town" }));
  await heading("River Town");
  await waitFor(() => {
    expect(screen.queryByRole("link", { name: /^The Flood/ })).toBeNull();
  });
  await password();
});

test("a part that is gone, or never was, leads to the others", async () => {
  const server = guarded();
  server.routes["GET /read/nothing"] = { error: "not_found", status: 404 };
  open("/read/nothing");
  await heading("This page is not here");
  const main = within(screen.getByRole("main"));
  fireEvent.click(main.getByRole("link", { name: "See what can be read" }));
  await heading("River Town");
});

test("no answer is explained, and can be tried again", async () => {
  const server = guarded();
  server.routes["GET /read/the-mill"] = { error: "unavailable", status: 503 };
  open("/read/the-mill");
  await heading("This page could not be opened");
  server.routes["GET /read/the-mill"] = millText;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("The wheel turned.");

  server.routes["GET /read"] = { error: "unavailable", status: 503 };
  fireEvent.click(screen.getByRole("link", { name: "River Town" }));
  await heading("This page could not be opened");
  server.routes["GET /read"] = outside;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await heading("River Town");
});

/** An answer that comes only when it is let go, which waits until somebody has asked for it. */
function held(answer: object) {
  let release: (() => void) | null = null;
  const handler = () =>
    new Promise<object>((resolve) => {
      release = () => {
        resolve(answer);
      };
    });
  return {
    handler,
    release: async () => {
      await waitFor(() => {
        expect(release).not.toBeNull();
      });
      await act(async () => {
        release?.();
        await new Promise((resolve) => setTimeout(resolve));
      });
    },
  };
}

test("a late answer does not take the place of the part opened since", async () => {
  const server = guarded(true);
  const late = held(millText);
  server.routes["GET /read/the-mill"] = late.handler;
  open("/read/the-mill");
  fireEvent.click(await screen.findByRole("link", { name: "River Town" }));
  fireEvent.click(await screen.findByRole("link", { name: /^The Flood/ }));
  await screen.findByText("The water rose.");
  await late.release();
  expect(screen.getByText("The water rose.")).toBeTruthy();
  expect(screen.queryByText("The wheel turned.")).toBeNull();
  expect(document.title).toBe("The Flood | River Town");
});

test("after Leave the window does not keep the name of the part", async () => {
  const server = guarded(true);
  open("/read/the-flood");
  await screen.findByText("The water rose.");
  const late = held(refused);
  server.routes["GET /read/the-flood"] = late.handler;
  fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
  await waitFor(() => {
    expect(screen.queryByText("The water rose.")).toBeNull();
  });
  expect(document.title).toBe("River Town");
  await late.release();
  expect(document.title).toBe("For guests | River Town");
});

test("on the front page the heading has the focus after entering and after leaving", async () => {
  guarded();
  open("/read");
  const field = await password();
  field.focus();
  await enter("maple river");
  await screen.findByRole("link", { name: /^The Flood/ });
  expect(document.activeElement).toBe(await heading("River Town"));
  const leave = screen.getByRole("button", { name: "Leave" });
  leave.focus();
  fireEvent.click(leave);
  await password();
  expect(document.activeElement).toBe(await heading("River Town"));
});

test("the front page shows no guests' part before the server has said it again", async () => {
  const server = guarded(true);
  open("/read/the-mill");
  await screen.findByRole("link", { name: /^The Flood/ });
  const late = held(outside);
  server.routes["GET /read"] = late.handler;
  fireEvent.click(screen.getByRole("link", { name: "River Town" }));
  expect(screen.queryByText(/The Flood/)).toBeNull();
  await late.release();
  await heading("River Town");
  expect(screen.queryByText(/The Flood/)).toBeNull();
});

test("without an answer about the list, a part shows nothing that is for guests", async () => {
  const server = guarded(true);
  open("/read/the-flood");
  const others = await screen.findByRole("navigation", { name: "Other parts" });
  server.routes["GET /read"] = { error: "unavailable", status: 503 };
  fireEvent.click(within(others).getByRole("link", { name: "The Mill" }));
  await screen.findByText("The wheel turned.");
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  });
  expect(screen.queryByText(/The Flood/)).toBeNull();
});

test("a list asked for before the refusal does not bring the guests' parts back", async () => {
  const server = guarded(true);
  open("/read/the-mill");
  const link = await screen.findByRole("link", { name: /^The Flood/ });
  const late = held(inside);
  let asked = 0;
  server.routes["GET /read"] = () => (asked++ === 0 ? late.handler() : outside);
  server.guest.isIn = false;
  fireEvent.click(link);
  await heading("This part is for guests");
  await late.release();
  expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  expect(asked).toBe(2);
});

test("a page from before an update can be reloaded without an account", () => {
  render(<Outdated forReaders />);
  expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
});

test("the look is chosen in the bar, and kept apart from that of the author", async () => {
  guarded();
  localStorage.setItem("clc.viewing.a", '{"scheme":"contrast"}');
  open("/read/the-mill");
  await screen.findByText("The wheel turned.");
  const choose = (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Viewing" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
  };
  choose("Dark");
  choose("Largest text");
  expect(document.documentElement.dataset.scheme).toBe("dark");
  expect(document.documentElement.dataset.textSize).toBe("24");
  fireEvent.click(screen.getByRole("button", { name: "Viewing" }));
  const on = screen.getAllByRole("menuitemradio", { checked: true });
  expect(on.map((one) => one.textContent)).toEqual(["Dark", "Largest text"]);
  expect(localStorage.getItem("clc.viewing.reader")).toContain("dark");
  expect(localStorage.getItem("clc.viewing.a")).toBe('{"scheme":"contrast"}');
});
