import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const css = readFileSync("src/styles.css", "utf8");
const own = css.slice(css.indexOf("/* The sources: the list */"), css.indexOf("/* Export */"));

test("the styles of the sources change no other screen", () => {
  const selectors = own
    .replace(/\/\*.*?\*\//gs, "")
    .split(/[{};]/)
    .map((one) => one.trim())
    .filter((one) => /^(html|dialog|[.:[])/.test(one))
    .flatMap((one) => one.split(/,\s*\n/));
  expect(selectors.length).toBeGreaterThan(50);
  for (const one of selectors) expect(one).toMatch(/\.sources?(?![a-z])/);
});
