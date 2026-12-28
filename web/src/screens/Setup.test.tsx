import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
const options = { challenge_id: "c1", options: { challenge: "x" }, display_name: "Test Admin" };
const open = (token: string) => {
  history.replaceState(null, "", `/setup${token && "#"}${token}`);
  render(<App origin={site.public_origin} site={site} />);
};
const create = () => screen.findByRole("button", { name: "Create passkey" });

test("without a token, says to open the link again", () => {
  const { calls } = fakeServer({});
  open("");
  expect(screen.getByRole("heading").textContent).toBe("Open your setup link again");
  expect(calls).toEqual([]);
});

test("makes a passkey, then the recovery code, and never asks who is signed in", async () => {
  const server = fakeServer({
    "POST /setup/options": options,
    "POST /setup/verify": { ...me, passkey_count: 1, needs_recovery_code: true },
    "POST /recovery-code": { code: "AAAAA-BBBBB-CCCCC-DDDDD-EEEEEE" },
  });
  browser.startRegistration.mockResolvedValue({ id: "new" });
  open("t1");
  const button = await create();
  expect(screen.getByRole("heading").textContent).toBe("Welcome, Test Admin");
  fireEvent.change(screen.getByLabelText("Name for this passkey"), {
    target: { value: " My laptop " },
  });
  fireEvent.click(button);
  await findCode("AAAAA-BBBBB-CCCCC-DDDDD-EEEEEE");
  expect(server.bodies["POST /setup/verify"]).toEqual({
    token: "t1",
    challenge_id: "c1",
    credential: { id: "new" },
    label: "My laptop",
  });
  expect(server.count("GET /me")).toBe(0);
  expect(location.pathname).toBe("/");
});

test("cancelling the prompt goes quietly back to the button", async () => {
  const server = fakeServer({ "POST /setup/options": options });
  browser.startRegistration.mockRejectedValue(
    Object.assign(new Error("no"), { name: "NotAllowedError" }),
  );
  open("t2");
  const button = await create();
  button.focus();
  fireEvent.click(button);
  await waitFor(() => {
    expect(server.count("POST /setup/options")).toBe(2);
    expect(button.getAttribute("aria-disabled")).toBeNull();
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(button);
});

test("a passkey needs a name, and nothing is sent without one", async () => {
  const server = fakeServer({ "POST /setup/options": options });
  open("t3");
  const button = await create();
  const field = screen.getByLabelText("Name for this passkey");
  fireEvent.change(field, { target: { value: "   " } });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("80");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(field);
  expect(server.count("POST /setup/options")).toBe(1);
});

test("a used link says how to get another", async () => {
  fakeServer({ "POST /setup/options": { error: "bad_setup_link", status: 400 } });
  open("t4");
  expect(
    await screen.findByRole("heading", { name: "This setup link no longer works" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create passkey" })).toBeNull();
});

test("a busy server can be tried again", async () => {
  const server = fakeServer({ "POST /setup/options": { error: "busy", status: 503 } });
  open("t5");
  const retry = await screen.findByRole("button", { name: "Try again" });
  server.routes["POST /setup/options"] = options;
  fireEvent.click(retry);
  expect(await create()).toBeTruthy();
});

test("a browser without passkeys is told so", () => {
  browser.browserSupportsWebAuthn.mockReturnValueOnce(false);
  const { calls } = fakeServer({});
  open("t6");
  expect(screen.getByRole("heading").textContent).toBe("This browser cannot use passkeys");
  expect(calls).toEqual([]);
});

test("a newer link opened in the same tab is used", async () => {
  const server = fakeServer({ "POST /setup/options": options });
  open("t7");
  await create();
  history.replaceState(null, "", "/setup#t8");
  act(() => {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() => {
    expect(server.bodies["POST /setup/options"]).toEqual({ token: "t8" });
  });
  expect(location.hash).toBe("");
});
