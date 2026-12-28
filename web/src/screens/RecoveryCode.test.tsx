import { fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, test, vi } from "vitest";
import { App } from "../App";
import { fakeServer, findCode, me } from "../testing";

const site = { public_origin: "https://book.example.org" };
const unsaved = { ...me, needs_recovery_code: true };
const numbered = () => {
  let made = 0;
  return () => ({ code: `CODE-${++made}` });
};
const open = () =>
  render(
    <StrictMode>
      <App origin={site.public_origin} site={site} />
    </StrictMode>,
  );
const tick = () => fireEvent.click(screen.getByLabelText("I have saved or printed this code"));
const go = () => fireEvent.click(screen.getByRole("button", { name: "Continue" }));

test("comes first on every page, makes one code, and confirms that one", async () => {
  history.replaceState(null, "", "/settings");
  const server = fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": numbered(),
    "POST /recovery-code/confirm": null,
  });
  open();
  await findCode("CODE-1");
  expect(server.count("POST /recovery-code")).toBe(1);
  expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
  tick();
  go();
  expect(await screen.findByRole("heading", { level: 1, name: "Viewing" })).toBeTruthy();
  expect(server.bodies["POST /recovery-code/confirm"]).toEqual({ code: "CODE-1" });
});

test("continuing needs the box, and says so", async () => {
  const server = fakeServer({ "GET /me": unsaved, "POST /recovery-code": numbered() });
  open();
  await findCode("CODE-1");
  go();
  expect((await screen.findByRole("alert")).textContent).toContain("tick the box");
  expect(document.activeElement).toBe(screen.getByRole("checkbox"));
  expect(server.count("POST /recovery-code/confirm")).toBe(0);
});

test("a code replaced in another tab is taken away, and a new one offered", async () => {
  fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": numbered(),
    "POST /recovery-code/confirm": { error: "bad_recovery_code", status: 400 },
  });
  open();
  await findCode("CODE-1");
  tick();
  go();
  expect((await screen.findByRole("alert")).textContent).toContain("no longer works");
  expect(document.body.textContent).not.toContain("CODE-1");
  fireEvent.click(screen.getByRole("button", { name: "Make a new code" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  expect(document.body.textContent).not.toContain("CODE-1"); // not even while waiting
  await findCode("CODE-2");
  expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
});

test("if no code can be made, it can be tried again", async () => {
  const server = fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": { error: "unavailable", status: 503 },
  });
  open();
  const retry = await screen.findByRole("button", { name: "Try again" });
  server.routes["POST /recovery-code"] = numbered();
  fireEvent.click(retry);
  await findCode("CODE-1");
});

test("the printed page has the code, the address, and how to use it", async () => {
  fakeServer({ "GET /me": unsaved, "POST /recovery-code": numbered() });
  const print = vi.fn();
  vi.stubGlobal("print", print);
  open();
  await findCode("CODE-1");
  fireEvent.click(screen.getByRole("button", { name: "Print" }));
  expect(print).toHaveBeenCalledOnce();
  const sheet = document.querySelector(".print-sheet")?.textContent ?? "";
  expect(sheet).toContain("CODE-1");
  expect(sheet).toContain(site.public_origin);
});

test("copying says whether it worked", async () => {
  fakeServer({ "GET /me": unsaved, "POST /recovery-code": numbered() });
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  open();
  await findCode("CODE-1");
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await screen.findByText("Copied.");
  expect(writeText).toHaveBeenCalledWith("CODE-1");
  writeText.mockRejectedValueOnce(new Error("no"));
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(await screen.findByText(/could not be copied/)).toBeTruthy();
});

test("while the code is being made, says so and offers nothing to press", async () => {
  let finish: (code: object) => void = () => undefined;
  const server = fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": () => new Promise((resolve) => (finish = resolve)),
  });
  open();
  await screen.findByRole("heading", { name: "Print your recovery code" });
  // The heading is there before the code is asked for, and `finish` comes with the asking.
  await vi.waitFor(() => {
    expect(server.count("POST /recovery-code")).toBe(1);
  });
  expect(screen.getByText("Making your code").closest("[role=status]")).not.toBeNull();
  const buttons = () =>
    ["Print", "Copy", "Continue"].map((n) => screen.getByRole("button", { name: n }));
  for (const button of buttons()) expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole<HTMLInputElement>("checkbox").disabled).toBe(true);
  finish({ code: "CODE-1" });
  await findCode("CODE-1");
  expect(screen.queryByText("Making your code")).toBeNull();
  for (const button of buttons()) expect(button.getAttribute("aria-disabled")).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("checkbox").disabled).toBe(false);
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const asks = () => screen.queryByRole("heading", { name: "Sign out now?" });

test("signing out before the code is confirmed asks first", async () => {
  const server = fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": numbered(),
    "POST /auth/sign-out": null,
  });
  open();
  await findCode("CODE-1");
  tick();
  press("Sign out");
  expect(asks()).not.toBeNull();
  expect(document.activeElement).toBe(asks());
  const said = document.querySelector("main")?.textContent ?? "";
  expect(said).toContain("Any older recovery code no longer works.");
  expect(said).toContain("new setup link");
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Stay",
    "Sign out anyway",
  ]);
  expect(screen.getByRole("button", { name: "Stay" }).className).toContain("button-main");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(server.count("POST /auth/sign-out")).toBe(0);

  press("Stay");
  await findCode("CODE-1"); // the same code, and nothing asked of the server again
  expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  expect(server.count("POST /recovery-code")).toBe(1);

  press("Sign out");
  press("Sign out anyway");
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(server.count("POST /auth/sign-out")).toBe(1);
});

test("a sign-out that fails after asking is said", async () => {
  fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": numbered(),
    "POST /auth/sign-out": { error: "unavailable", status: 503 },
  });
  open();
  await findCode("CODE-1");
  press("Sign out");
  press("Sign out anyway");
  expect((await screen.findByRole("alert")).textContent).toContain("You may still be signed in");
});

test("signing out when no code could be made asks first too", async () => {
  const server = fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": { error: "unavailable", status: 503 },
  });
  open();
  await screen.findByRole("button", { name: "Try again" });
  press("Sign out");
  expect(asks()).not.toBeNull();
  // Nobody knows whether one was made.
  expect(document.body.textContent).toContain("Any older recovery code may no longer work.");
  expect(server.count("POST /auth/sign-out")).toBe(0);
  press("Stay");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("signing out while the code is being made does not say yet that older ones are dead", async () => {
  let finish: (answer: object) => void = () => undefined;
  const server = fakeServer({
    "GET /me": unsaved,
    "POST /recovery-code": () => new Promise((resolve) => (finish = resolve)),
  });
  const said = () => document.querySelector("main")?.textContent ?? "";
  const asked = (times: number) =>
    vi.waitFor(() => {
      expect(server.count("POST /recovery-code")).toBe(times);
    });
  open();
  await screen.findByRole("heading", { name: "Print your recovery code" });
  await asked(1);
  press("Sign out");
  expect(said()).toContain("Any older recovery code stops working once the new one is made.");
  expect(said()).not.toContain("no longer");
  finish({ error: "unavailable", status: 503 });
  await screen.findByText("Any older recovery code may no longer work.");
  // Trying again does not make that any surer.
  press("Stay");
  press("Try again");
  await asked(2);
  press("Sign out");
  expect(said()).toContain("may no longer work");
  finish({ code: "CODE-1" });
  await screen.findByText("Any older recovery code no longer works.");
});
