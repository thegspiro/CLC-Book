import { expect, test } from "vitest";
import { safePath } from "./safePath";

test.each(["/", "/settings", "/settings/passkeys?x=1#y"])("%s is inside the app", (path) => {
  expect(safePath(path)).toBe(path);
});

test.each([
  "https://evil.example",
  "//evil.example",
  "///evil.example",
  "/\\evil.example",
  "\\\\evil.example",
  "/\t/evil.example",
  "/\n/evil.example",
  "javascript:alert(1)",
  "settings",
  "",
  undefined,
  null,
  7,
  { pathname: "/" },
])("%j goes home instead", (path) => {
  expect(safePath(path)).toBe("/");
});
