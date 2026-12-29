import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { App } from "../App";
import { backups, fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };
const open = (path: string) => {
  history.replaceState(null, "", path);
  render(<App origin={site.public_origin} site={site} />);
};
const last = "2026-03-01T09:00:09Z";
const when = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" }).format(
  new Date(last),
);
const failed = {
  state: "failed",
  last_success: last,
  message: "There is no room left on the drive that holds /mnt/backup.",
  needs_attention: true,
};
const never = { state: "never", last_success: null, message: null, needs_attention: false };
const titled = (name: string) => screen.findByRole("heading", { level: 2, name });
const main = () => document.querySelector("main")?.textContent ?? "";
const notice = () => screen.queryByRole("region", { name: "Backups need attention" });

test("a working backup says when it was made, in local time", async () => {
  fakeServer({ "GET /me": me, "GET /backups/status": { ...backups, last_success: last } });
  open("/settings/backups");
  expect(await titled("Your backups are working.")).toBeTruthy();
  expect(main()).toContain(`Last backup: ${when}.`);
  expect(main()).toContain("does not protect against fire or theft");
  expect(notice()).toBeNull();
});

test("a failure says what is wrong, the last good one, and what to do", async () => {
  fakeServer({ "GET /me": me, "GET /backups/status": failed });
  open("/settings/backups");
  expect(await titled("The last backup failed.")).toBeTruthy();
  expect(main()).toContain("There is no room left on the drive that holds /mnt/backup.");
  expect(main()).toContain(`Last good backup: ${when}.`);
  expect(main()).toContain("docker compose run --rm backup backup-now");
});

test("a failure with no good backup before it says so", async () => {
  fakeServer({ "GET /me": me, "GET /backups/status": { ...failed, last_success: null } });
  open("/settings/backups");
  expect(await screen.findByText(/There is no good backup yet/)).toBeTruthy();
});

test("a late backup says since when, and how to start the backups", async () => {
  const late = { state: "late", last_success: last, message: null, needs_attention: true };
  const server = fakeServer({ "GET /me": me, "GET /backups/status": late });
  open("/settings/backups");
  expect(await titled("The last backup is more than a day old.")).toBeTruthy();
  expect(main()).toContain(when);
  expect(main()).toContain("docker compose up -d");
  server.routes["GET /backups/status"] = { ...late, message: "The clock was wrong." };
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText(/The clock was wrong/)).toBeTruthy();
});

test("no backup yet is calm at first, and a warning after a day", async () => {
  const server = fakeServer({ "GET /me": me, "GET /backups/status": never });
  open("/settings/backups");
  expect(await titled("No backup has been made yet.")).toBeTruthy();
  expect(main()).toContain("The first one is made within minutes of setting up.");
  expect(notice()).toBeNull();
  server.routes["GET /backups/status"] = { ...never, needs_attention: true };
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(await screen.findByText("There should have been one by now.")).toBeTruthy();
  expect(main()).toContain("docker compose up -d");
  expect(notice()).not.toBeNull();
});

test("the notice is on every page, leads to the backups, and cannot be closed", async () => {
  fakeServer({ "GET /me": me, "GET /backups/status": failed, "GET /passkeys": [] });
  open("/");
  await screen.findByRole("region", { name: "Backups need attention" });
  for (const path of ["Settings", "Passkeys", "Write"]) {
    fireEvent.click(screen.getByRole("link", { name: path }));
    const shown = within(notice() ?? document.body);
    expect(shown.getByText(/The last backup failed/)).toBeTruthy();
    expect(shown.queryByRole("button")).toBeNull();
  }
  fireEvent.click(screen.getByRole("link", { name: "See what to do" }));
  expect(location.pathname).toBe("/settings/backups");
  expect(await screen.findByRole("heading", { level: 1, name: "Backups" })).toBeTruthy();
  expect(notice()).not.toBeNull();
});

test("it goes when the backups work again", async () => {
  const server = fakeServer({ "GET /me": me, "GET /backups/status": failed });
  open("/settings/backups");
  await screen.findByRole("region", { name: "Backups need attention" });
  server.routes["GET /backups/status"] = backups;
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await titled("Your backups are working.");
  expect(notice()).toBeNull();
});

test("a page left open asks again when it is looked at", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const server = fakeServer({ "GET /me": me });
    open("/");
    await screen.findByText("Test Admin");
    await vi.waitFor(() => {
      expect(server.count("GET /backups/status")).toBe(1);
    });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(server.count("GET /backups/status")).toBe(1); // it has only just asked
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    server.routes["GET /backups/status"] = failed;
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await screen.findByRole("region", { name: "Backups need attention" });
  } finally {
    vi.useRealTimers();
  }
});

test("a state that cannot be asked for is not passed over in silence", async () => {
  const server = fakeServer({
    "GET /me": me,
    "GET /backups/status": { error: "server_error", status: 500 },
  });
  open("/");
  const shown = await screen.findByRole("region", { name: "Backups need attention" });
  expect(shown.textContent).toContain("could not be checked");
  fireEvent.click(screen.getByRole("link", { name: "See what to do" }));
  expect((await screen.findByRole("alert")).textContent).toContain("went wrong on the server");
  server.routes["GET /backups/status"] = backups;
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await titled("Your backups are working.");
});

test("others are neither asked nor shown", async () => {
  const server = fakeServer({ "GET /me": { ...me, role: "contributor" } });
  open("/settings");
  await screen.findByRole("link", { name: "Passkeys" });
  expect(screen.queryByRole("link", { name: "Backups" })).toBeNull();
  cleanup();
  open("/settings/backups");
  expect(await screen.findByRole("heading", { name: "There is no page here" })).toBeTruthy();
  expect(server.count("GET /backups/status")).toBe(0);
});
