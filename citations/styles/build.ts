// Writes the .json file of each style from its original: npm run styles. README.md says when.
import { readFileSync, writeFileSync } from "node:fs";
import CSL from "citeproc";

export const NAMES = [
  ["chicago-notes-bibliography.csl", "chicago-notes-bibliography.json"],
  ["chicago-notes-bibliography-17th-edition.csl", "chicago-notes-bibliography-17th-edition.json"],
  ["locales-en-US.xml", "locales-en-US.json"],
] as const;

export function converted(original: string): string {
  const xml = readFileSync(new URL(original, import.meta.url), "utf8");
  return `${JSON.stringify(CSL.parseXml(xml))}\n`;
}

if (import.meta.main) {
  for (const [original, json] of NAMES) {
    writeFileSync(new URL(json, import.meta.url), converted(original));
  }
}
