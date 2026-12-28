import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };
const open = () => render(<App origin={site.public_origin} site={site} />);

test("asks for a second passkey while there is one", async () => {
  fakeServer({ "GET /me": { ...me, passkey_count: 1 } });
  open();
  const link = await screen.findByRole("link", { name: "Add a second passkey" });
  expect(link.getAttribute("href")).toBe("/settings/passkeys");
});

test("asks for nothing once there are two", async () => {
  fakeServer({ "GET /me": me });
  open();
  await screen.findByText("Test Admin");
  expect(screen.queryByRole("link", { name: "Add a second passkey" })).toBeNull();
});
