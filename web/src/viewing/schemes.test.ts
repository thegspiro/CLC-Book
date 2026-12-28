import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { schemes } from "./schemes";

const all = ["light", "dark", "contrast"] as const;

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("contrast is measured as WCAG does", () => {
  expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21);
  expect(contrast("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
});

test.each(all)("%s text is readable", (s) => {
  const c = schemes[s];
  for (const bg of [c.bg, c.page, c.sel])
    expect(contrast(c.ink, bg)).toBeGreaterThanOrEqual(s === "contrast" ? 7 : 4.5);
  for (const bg of [c.bg, c.page]) expect(contrast(c.mut, bg)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.on, c.pri)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.aon, c.acc)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.ctl, c.page)).toBeGreaterThanOrEqual(3);
});

test("links and attention marks are readable where they are used", () => {
  for (const s of all)
    for (const bg of [schemes[s].bg, schemes[s].page]) {
      expect(contrast(schemes[s].pri, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(schemes[s].acc, bg)).toBeGreaterThanOrEqual(4.5);
    }
});

test.each(all)("the stylesheet has the same %s colors", (s) => {
  const css = readFileSync("src/viewing/schemes.css", "utf8");
  const block = new RegExp(`\\[data-scheme="${s}"\\] \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const found = Object.fromEntries(
    [...block.matchAll(/--(\w+): ([^;]+);/g)].map(([, name = "", value = ""]) => [name, value]),
  );
  const wanted = Object.entries(schemes[s]).map(([k, v]) => [
    k,
    v.startsWith("#") ? v.toLowerCase() : v,
  ]);
  expect(found).toEqual(Object.fromEntries(wanted));
  expect(block).toContain(`color-scheme: ${s === "dark" ? "dark" : "light"};`);
});
