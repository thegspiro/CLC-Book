import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "../App";
import { fakeServer, findCode, me } from "../testing";

const browser = vi.hoisted(() => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
  browserSupportsWebAuthn: vi.fn(() => true),
}));
vi.mock("@simplewebauthn/browser", () => browser);

const site = { public_origin: "https://book.example.org" };
const signedOut = {
  "GET /me": { error: "not_signed_in", status: 401 },
  "POST /auth/options": { challenge_id: "c1", options: {} },
};
const open = (path: string) => {
  history.replaceState(null, "", path);
  render(<App origin={site.public_origin} site={site} />);
};
const signIn = () => screen.findByRole("button", { name: "Sign in" });

test("signing in returns to the page that was asked for", async () => {
  const server = fakeServer({ ...signedOut, "POST /auth/verify": me });
  browser.startAuthentication.mockResolvedValue({ id: "k" });
  open("/settings");
  fireEvent.click(await signIn());
  expect(await screen.findByRole("heading", { level: 1, name: "Viewing" })).toBeTruthy();
  expect(server.bodies["POST /auth/verify"]).toEqual({
    challenge_id: "c1",
    credential: { id: "k" },
  });
  expect(server.count("GET /me")).toBe(1);
});

test("a refusal is announced in plain words, and the button works again", async () => {
  const server = fakeServer({
    ...signedOut,
    "POST /auth/verify": { error: "unknown_passkey", status: 400 },
  });
  browser.startAuthentication.mockResolvedValue({ id: "k" });
  open("/");
  fireEvent.click(await signIn());
  expect((await screen.findByRole("alert")).textContent).toContain("recovery code");
  server.routes["POST /auth/verify"] = me;
  fireEvent.click(await signIn());
  expect(await screen.findByText("Test Admin")).toBeTruthy();
});

test("the recovery code signs in, returns to the page, and asks for a new code", async () => {
  const server = fakeServer({
    ...signedOut,
    "POST /auth/recover": { ...me, needs_recovery_code: true },
    "POST /recovery-code": { code: "NEW" },
    "POST /recovery-code/confirm": null,
  });
  open("/settings");
  fireEvent.click(await screen.findByRole("link", { name: "Use my recovery code" }));
  const field = screen.getByLabelText("Recovery code");
  fireEvent.click(await signIn());
  expect((await screen.findByRole("alert")).textContent).toContain("Type your recovery code");
  expect(server.count("POST /auth/recover")).toBe(0);
  fireEvent.change(field, { target: { value: "aaaaa-bbbbb" } });
  fireEvent.click(await signIn());
  await screen.findByRole("heading", { name: "Print your recovery code" });
  expect(server.bodies["POST /auth/recover"]).toEqual({ code: "aaaaa-bbbbb" });
  await findCode("NEW");
  fireEvent.click(screen.getByLabelText("I have saved or printed this code"));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("heading", { level: 1, name: "Viewing" });
  expect(location.pathname).toBe("/settings");
});

test("a page address that points outside goes home after a recovery code", async () => {
  fakeServer({ ...signedOut, "POST /auth/recover": me });
  history.replaceState(null, "", "/recover");
  history.replaceState({ usr: { from: "//evil.example/x" }, key: "k", idx: 0 }, "");
  render(<App origin={site.public_origin} site={site} />);
  fireEvent.change(await screen.findByLabelText("Recovery code"), { target: { value: "x" } });
  fireEvent.click(await signIn());
  await screen.findByText("Test Admin");
  expect(location.href).toBe(`${location.origin}/outline`);
});

test("without passkey support, the recovery code is still offered", async () => {
  browser.browserSupportsWebAuthn.mockReturnValue(false);
  fakeServer(signedOut);
  open("/");
  expect(await screen.findByText(/This browser cannot use passkeys/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(screen.getByRole("link", { name: "Use my recovery code" })).toBeTruthy();
  browser.browserSupportsWebAuthn.mockReturnValue(true);
});

test("only one attempt runs at a time", async () => {
  const server = fakeServer(signedOut);
  browser.startAuthentication.mockReturnValue(new Promise(() => undefined));
  open("/");
  const button = await signIn();
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => {
    expect(button.getAttribute("aria-disabled")).toBe("true");
  });
  expect(server.count("POST /auth/options")).toBe(1);
});
