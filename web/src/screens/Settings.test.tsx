import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "../App";
import { fakeServer, findCode, me, setDeviceDark } from "../testing";

const browser = vi.hoisted(() => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
  browserSupportsWebAuthn: vi.fn(() => true),
}));
vi.mock("@simplewebauthn/browser", () => browser);

const site = { public_origin: "https://book.example.org" };
const laptop = {
  id: 1,
  label: "Laptop",
  created_at: "2026-03-01T12:00:00Z",
  last_used_at: "2026-03-05T12:00:00Z",
};
const phone = { id: 2, label: "Phone", created_at: "2026-03-02T12:00:00Z", last_used_at: null };
const open = (path: string) => {
  history.replaceState(null, "", path);
  render(<App origin={site.public_origin} site={site} />);
};
const removePhone = () => screen.findByRole("button", { name: "Remove Phone" });
const dialog = () => within(screen.getByRole("dialog"));

test("sections are in order, and the current one is marked", async () => {
  fakeServer({ "GET /me": me });
  open("/settings");
  const nav = within(await screen.findByRole("navigation", { name: "Settings sections" }));
  expect(nav.getAllByRole("link").map((l) => l.textContent)).toEqual([
    "Viewing",
    "Passkeys",
    "Recovery code",
    "Backups",
    "Bring in a Word file",
  ]);
  expect(nav.getByRole("link", { current: "page" }).textContent).toBe("Viewing");
});

test("a scheme is chosen at once and kept for this person", async () => {
  fakeServer({ "GET /me": me });
  open("/settings");
  const light = await screen.findByRole<HTMLInputElement>("radio", { name: "Light" });
  expect(light.checked).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "High contrast" }));
  expect(document.documentElement.dataset.scheme).toBe("contrast");
  expect(localStorage.getItem("clc.viewing.a")).toBe(
    '{"scheme":"contrast","followDevice":false,"textSize":18}',
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Switch between light and dark when my device does" }),
  );
  expect(light.checked).toBe(true);
});

test("choosing the scheme the device is already showing keeps it, and stops following", async () => {
  fakeServer({ "GET /me": me });
  setDeviceDark(true);
  open("/settings");
  const follow = await screen.findByRole<HTMLInputElement>("checkbox");
  fireEvent.click(follow);
  const dark = screen.getByRole<HTMLInputElement>("radio", { name: "Dark" });
  expect(dark.checked).toBe(true);
  fireEvent.click(dark);
  expect(follow.checked).toBe(false);
  expect(localStorage.getItem("clc.viewing.a")).toBe(
    '{"scheme":"dark","followDevice":false,"textSize":18}',
  );
  act(() => {
    setDeviceDark(false);
  });
  expect(document.documentElement.dataset.scheme).toBe("dark");
  // A browser reports no click for the space bar on a choice already checked.
  fireEvent.click(follow);
  fireEvent.keyUp(screen.getByRole("radio", { name: "Light" }), { key: " " });
  expect(follow.checked).toBe(false);
});

test("removing a passkey asks first, and says what it does", async () => {
  const server = fakeServer({
    "GET /me": me,
    "GET /passkeys": [laptop, phone],
    "DELETE /passkeys/2": null,
  });
  open("/settings/passkeys");
  fireEvent.click(await removePhone());
  expect(dialog().getByRole("heading").textContent).toBe("Remove “Phone”?");
  expect(screen.getByRole("dialog").textContent).toContain("signs you out");
  fireEvent.click(dialog().getByRole("button", { name: "Keep it" }));
  expect(server.count("DELETE /passkeys/2")).toBe(0);
  fireEvent.click(await removePhone());
  fireEvent.click(dialog().getByRole("button", { name: "Remove passkey" }));
  expect(await screen.findByText("Phone was removed.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  expect(screen.getByText(/only passkey/)).toBeTruthy();
  // The outline now asks for a second one, without asking the server again.
  expect(server.count("GET /me")).toBe(1);
  fireEvent.click(screen.getByRole("link", { name: "Write" }));
  expect(await screen.findByRole("link", { name: "Add a second passkey" })).toBeTruthy();
});

test("a passkey already removed elsewhere just goes", async () => {
  fakeServer({
    "GET /me": me,
    "GET /passkeys": [laptop, phone],
    "DELETE /passkeys/2": { error: "not_found", status: 404 },
  });
  open("/settings/passkeys");
  fireEvent.click(await removePhone());
  fireEvent.click(dialog().getByRole("button", { name: "Remove passkey" }));
  expect(await screen.findByText("Phone was removed.")).toBeTruthy();
});

test("if it became the last one meanwhile, the list is right again", async () => {
  const server = fakeServer({
    "GET /me": me,
    "GET /passkeys": [laptop, phone],
    "DELETE /passkeys/2": { error: "last_passkey", status: 409 },
  });
  open("/settings/passkeys");
  fireEvent.click(await removePhone());
  server.routes["GET /passkeys"] = [phone];
  fireEvent.click(dialog().getByRole("button", { name: "Remove passkey" }));
  expect((await screen.findByRole("alert")).textContent).toContain("only passkey");
  expect(screen.queryByText("Laptop")).toBeNull();
});

test("adds a passkey under the name given", async () => {
  const server = fakeServer({
    "GET /me": { ...me, passkey_count: 1 },
    "GET /passkeys": [laptop],
    "POST /passkeys/options": { challenge_id: "c1", options: {} },
    "POST /passkeys/verify": phone,
  });
  browser.startRegistration.mockResolvedValue({ id: "new" });
  open("/settings/passkeys");
  await screen.findByText("Laptop");
  fireEvent.change(screen.getByLabelText("Name for the new passkey"), {
    target: { value: "Phone" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add a passkey" }));
  expect(await screen.findByText("Phone was added.")).toBeTruthy();
  expect(server.bodies["POST /passkeys/verify"]).toEqual({
    challenge_id: "c1",
    credential: { id: "new" },
    label: "Phone",
  });
  expect(screen.getByRole("button", { name: "Remove Laptop" })).toBeTruthy();
});

test("a session that has ended leads to signing in, and back to the same page", async () => {
  fakeServer({ "GET /me": me, "GET /passkeys": { error: "not_signed_in", status: 401 } });
  open("/settings/passkeys");
  expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(screen.getByText(/You were signed out/)).toBeTruthy();
  expect(location.pathname).toBe("/settings/passkeys");
});

test("a new recovery code can be made, or left alone if the server fails", async () => {
  const server = fakeServer({
    "GET /me": me,
    "POST /recovery-code": { error: "unavailable", status: 503 },
  });
  open("/settings/recovery-code");
  const make = () => screen.findByRole("button", { name: "Make a new recovery code" });
  fireEvent.click(await make());
  fireEvent.click(await screen.findByRole("button", { name: "Back to settings" }));
  server.routes["POST /recovery-code"] = { code: "NEW" };
  server.routes["POST /recovery-code/confirm"] = null;
  fireEvent.click(await make());
  await findCode("NEW");
  expect(screen.queryByRole("button", { name: "Back to settings" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await make()).toBeTruthy();
});

test("a passkey removed while another is being added stays removed", async () => {
  let finish: (passkey: object) => void = () => undefined;
  const server = fakeServer({
    "GET /me": me,
    "GET /passkeys": [laptop, phone],
    "POST /passkeys/options": { challenge_id: "c1", options: {} },
    "POST /passkeys/verify": () => new Promise((resolve) => (finish = resolve)),
    "DELETE /passkeys/2": null,
  });
  browser.startRegistration.mockResolvedValue({ id: "new" });
  open("/settings/passkeys");
  await removePhone();
  fireEvent.click(screen.getByRole("button", { name: "Add a passkey" }));
  await vi.waitFor(() => {
    expect(server.count("POST /passkeys/verify")).toBe(1);
  });
  fireEvent.click(await removePhone());
  fireEvent.click(dialog().getByRole("button", { name: "Remove passkey" }));
  await screen.findByText("Phone was removed.");
  finish({ ...phone, id: 3, label: "Tablet" });
  await screen.findByText("Tablet was added.");
  expect(
    screen.getAllByRole("listitem").map((row) => row.querySelector("strong")?.textContent),
  ).toEqual(["Laptop", "Tablet"]);
});

test("a passkey can be added when the list did not load, which is then asked for again", async () => {
  const server = fakeServer({
    "GET /me": me,
    "GET /passkeys": { error: "busy", status: 503 },
    "POST /passkeys/options": { challenge_id: "c1", options: {} },
    "POST /passkeys/verify": phone,
  });
  browser.startRegistration.mockResolvedValue({ id: "new" });
  open("/settings/passkeys");
  const retry = await screen.findByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Your passkeys" }));
  await screen.findByRole("button", { name: "Try again" });
  const add = screen.getByRole("button", { name: "Add a passkey" });
  expect(add.getAttribute("aria-disabled")).toBeNull();
  server.routes["GET /passkeys"] = [laptop, phone];
  fireEvent.click(add);
  await screen.findByText("Phone was added.");
  expect(await screen.findByRole("button", { name: "Remove Laptop" })).toBeTruthy();
});

test("a passkey added while the list is being loaded is not missing from it", async () => {
  let added: (passkey: object) => void = () => undefined;
  let listed: (list: object) => void = () => undefined;
  const server = fakeServer({
    "GET /me": me,
    "GET /passkeys": { error: "busy", status: 503 },
    "POST /passkeys/options": { challenge_id: "c1", options: {} },
    "POST /passkeys/verify": () => new Promise((resolve) => (added = resolve)),
  });
  browser.startRegistration.mockResolvedValue({ id: "new" });
  open("/settings/passkeys");
  const retry = await screen.findByRole("button", { name: "Try again" });
  fireEvent.click(screen.getByRole("button", { name: "Add a passkey" }));
  await vi.waitFor(() => {
    expect(server.count("POST /passkeys/verify")).toBe(1);
  });
  server.routes["GET /passkeys"] = () => new Promise((resolve) => (listed = resolve));
  fireEvent.click(retry);
  await vi.waitFor(() => {
    expect(server.count("GET /passkeys")).toBe(2);
  });
  added(phone);
  await screen.findByText("Phone was added.");
  server.routes["GET /passkeys"] = [laptop, phone];
  listed([laptop]); // answered before the new passkey was saved
  expect(await screen.findByRole("button", { name: "Remove Phone" })).toBeTruthy();
  expect(server.count("GET /passkeys")).toBe(3);
});
