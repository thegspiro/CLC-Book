import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, test } from "vitest";
import { App, Start } from "./App";
import { fakeServer, me, setWidth } from "./testing";

const site = { public_origin: "https://book.example.org" };
const show = () => render(<App origin={site.public_origin} site={site} />);
const signedOut = { error: "not_signed_in", status: 401 };

test("another address names the right one", () => {
  const { calls } = fakeServer({});
  render(<App origin="http://192.0.2.10" site={{ public_origin: "https://book.example.org" }} />);
  const link = screen.getByRole("link", { name: "https://book.example.org" });
  expect(link.getAttribute("href")).toBe("https://book.example.org");
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(calls).toEqual([]);
});

test("signed out shows the sign-in screen at any page, and keeps the address", async () => {
  history.replaceState(null, "", "/settings/passkeys");
  fakeServer({ "GET /me": signedOut });
  show();
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(location.pathname).toBe("/settings/passkeys");
});

test("asks who is signed in once, even in StrictMode", async () => {
  const { count } = fakeServer({ "GET /me": me });
  render(
    <StrictMode>
      <App origin={site.public_origin} site={site} />
    </StrictMode>,
  );
  await screen.findByText("Test Admin");
  expect(count("GET /me")).toBe(1);
});

test("a server that cannot be reached is explained, and can be tried again", async () => {
  const server = fakeServer({ "GET /site": { error: "unavailable", status: 503 } });
  render(<Start origin={site.public_origin} />);
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByRole("heading").textContent).toBe("The book cannot be reached");
  server.routes["GET /site"] = site;
  server.routes["GET /me"] = { error: "busy", status: 503 };
  fireEvent.click(retry);
  await screen.findByText(/busy/);
  server.routes["GET /me"] = me;
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Test Admin")).toBeTruthy();
});

test("a new screen takes the focus and names the window", async () => {
  fakeServer({ "GET /me": me });
  show();
  fireEvent.click(await screen.findByRole("link", { name: "Settings" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Viewing" }));
  expect(document.title).toBe("Viewing, CLC Book");
});

test("a screen's heading has the focus as soon as it is there", async () => {
  fakeServer({ "GET /me": me });
  // Looked at in the same moment the heading appears, before anything else can run.
  const focused = new Promise<boolean>((resolve) => {
    new MutationObserver((_, observer) => {
      const heading = document.querySelector("h1");
      if (heading === null) return;
      observer.disconnect();
      resolve(document.activeElement === heading);
    }).observe(document.body, { childList: true, subtree: true });
  });
  show();
  // Outside act, as the app runs, so that React schedules its work as it would there.
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
  const before = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    expect(await focused).toBe(true);
  } finally {
    environment.IS_REACT_ACT_ENVIRONMENT = before;
  }
});

test("a page that is not there leads to the outline", async () => {
  history.replaceState(null, "", "/nowhere");
  fakeServer({ "GET /me": me });
  show();
  fireEvent.click(await screen.findByRole("link", { name: "Go to the outline" }));
  expect(location.pathname).toBe("/outline");
});

test("signing out goes home, and a failure to sign out is said", async () => {
  history.replaceState(null, "", "/settings");
  const server = fakeServer({
    "GET /me": me,
    "POST /auth/sign-out": { error: "unavailable", status: 503 },
  });
  show();
  const button = await screen.findByRole("button", { name: "Sign out" });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("You may still be signed in");
  server.routes["POST /auth/sign-out"] = null;
  fireEvent.click(button);
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(location.pathname).toBe("/");
});

test("on a phone the name and Sign out are in a list behind one button", async () => {
  setWidth(24);
  history.replaceState(null, "", "/settings");
  const server = fakeServer({
    "GET /me": me,
    "POST /auth/sign-out": { error: "unavailable", status: 503 },
  });
  show();
  const account = await screen.findByRole("button", { name: "Account" });
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  const signOut = () => {
    fireEvent.click(account);
    const choice = screen.getByRole("menuitem", { name: /^Sign out/ });
    expect(choice.textContent).toContain("Signed in as Test Admin");
    fireEvent.click(choice);
  };
  signOut();
  expect((await screen.findByRole("alert")).textContent).toContain("You may still be signed in");
  server.routes["POST /auth/sign-out"] = null;
  signOut();
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
});

test("the notes kept from a cut go with Sign out, and stay if that fails", async () => {
  const NAME = "clc.taken.a";
  localStorage.setItem(NAME, JSON.stringify({ changed: 1, all: [{ notes: { x: "secret" } }] }));
  const server = fakeServer({
    "GET /me": me,
    "POST /auth/sign-out": { error: "unavailable", status: 503 },
  });
  history.replaceState(null, "", "/settings");
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
  await screen.findByText(/You may still be signed in/);
  expect(localStorage.getItem(NAME)).toContain("secret");
  server.routes["POST /auth/sign-out"] = null;
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await waitFor(() => {
    expect(localStorage.getItem(NAME) ?? "").not.toContain("secret");
  });
});
