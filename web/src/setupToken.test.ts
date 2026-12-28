import { expect, test } from "vitest";
import { takeSetupToken } from "./setupToken";

test("the token leaves the address bar at once, and adds nothing to the history", () => {
  history.replaceState(null, "", "/setup#secret-token");
  const before = history.length;
  expect(takeSetupToken()).toBe("secret-token");
  expect(location.href).toBe(`${location.origin}/setup`);
  expect(history.length).toBe(before);
});

test("asking again gives it again, and a newer link replaces it", () => {
  history.replaceState(null, "", "/setup#one");
  takeSetupToken();
  expect(takeSetupToken()).toBe("one");
  history.replaceState(null, "", "/setup#two");
  expect(takeSetupToken()).toBe("two");
});

test("a fragment on another page is left alone", () => {
  history.replaceState(null, "", "/settings#two");
  takeSetupToken();
  expect(location.hash).toBe("#two");
});
