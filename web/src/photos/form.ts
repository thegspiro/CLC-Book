/** What is typed about a photo, and what of it is saved. */

import type { Difference } from "../forms/useEditor";
import { tidy } from "../sources/form";
import { dateWords } from "../sources/formatter";
import { dateOf } from "../subjects/facts";
import { captionRuns } from "../writing/photos/shape";
import type { Caption, Content } from "./types";
import { captionWords } from "./words";

export interface Form extends Omit<Content, "taken"> {
  /** The date as it is typed. */
  taken: string;
}

export const emptyForm = (): Form => ({
  ...{ caption: [], credit: "", taken: "", place_id: null, people: [], permission: "", note: "" },
});

export const formOf = (content: Content): Form => {
  const { caption, credit, taken, place_id, people, permission, note } = content;
  return {
    ...{ caption, credit, place_id, people, permission, note },
    taken: taken === null ? "" : dateWords(taken),
  };
};

/** Without half letters. */
const clean = (words: string) => words.replace(/[\0\p{Cs}]/gu, "");

/** Without what is around it, and with what looks the same in one. */
export function tidyCaption(caption: Caption): Caption {
  const runs = captionRuns(caption).map((run) => ({ ...run, text: clean(run.text) }));
  const whole = runs.map(({ text }) => text).join("");
  const from = whole.length - whole.trimStart().length;
  const to = whole.trimEnd().length;
  let at = 0;
  return runs.flatMap(({ text, bold, italic }): Caption => {
    const own = text.slice(Math.max(0, from - at), Math.max(0, to - at));
    at += text.length;
    if (own === "") return [];
    const marks = [
      ...(bold ? [{ type: "bold" as const }] : []),
      ...(italic ? [{ type: "italic" as const }] : []),
    ];
    return [{ type: "text", text: own, ...(marks.length > 0 && { marks }) }];
  });
}

/** What would be saved. A date that nobody has touched stays exactly as it is. */
export const contentOf = (form: Form, before: Pick<Content, "taken"> | null): Content => ({
  caption: tidyCaption(form.caption),
  credit: tidy(form.credit),
  taken: dateOf(form.taken, before?.taken),
  ...{ place_id: form.place_id, people: form.people },
  permission: clean(form.permission).trim(),
  note: clean(form.note).trim(),
});

export const isSame = (one: Content, other: Content): boolean => {
  const [a, b] = [one, other].map(
    ({ caption, credit, taken, place_id, people, permission, note }) =>
      JSON.stringify([
        captionRuns(caption),
        ...[credit, taken === null ? "" : dateWords(taken), place_id, people, permission, note],
      ]),
  );
  return a === b;
};

// As in server/clcbook/photos/store.py, which counts a letter outside the common ones once.
const limits = { caption: 2_000, credit: 300, taken: 2_000, permission: 1_000, note: 20_000 };
const PEOPLE = 100;

export const labels = {
  caption: "Caption",
  people: "People in this photo",
  taken: "Date",
  place_id: "Place",
  credit: "Credit",
  permission: "Permission",
  note: "Notes to yourself",
} as const;
export type FieldName = keyof typeof labels;

/** What is wrong, by field, in the order of the form. */
export function problemsOf(form: Form): Map<FieldName, string> {
  const found = new Map<FieldName, string>();
  const words = { ...form, caption: captionWords(form.caption) };
  for (const field of ["caption", "people", "taken", "credit", "permission", "note"] as const) {
    if (field === "people") {
      if (form.people.length > PEOPLE) found.set(field, `There can be up to ${PEOPLE} people.`);
      continue;
    }
    const over = Array.from(words[field].trim()).length - limits[field];
    if (over > 0)
      found.set(field, `This is too long by ${over} ${over === 1 ? "character" : "characters"}.`);
  }
  return found;
}

/** The name of a person or place, by its number. */
export type NameOf = (id: number) => string;

/** The words, and which of them stand out, as a comparison has no other way to say it. */
function captionSaid(caption: Caption): string {
  const looks = (["bold", "italic"] as const).flatMap((look) => {
    const its = captionRuns(caption).filter((run) => run[look]);
    return its.length === 0
      ? []
      : [`${look}: ${its.map(({ text }) => `“${text.trim()}”`).join(", ")}`];
  });
  return captionWords(caption) + (looks.length > 0 ? ` (${looks.join("; ")})` : "");
}

/** What two states of a photo do not have in common, in the order of the form. */
export const differences = (one: Content, other: Content, nameOf?: NameOf): Difference[] =>
  (Object.keys(labels) as FieldName[])
    .map((field) => {
      const say = (content: Content): string => {
        const name = nameOf ?? ((id: number) => `number ${id}`);
        switch (field) {
          case "caption":
            return captionSaid(content.caption);
          case "people":
            return content.people.map(name).join("; ");
          case "place_id":
            return content.place_id === null ? "" : name(content.place_id);
          case "taken":
            return content.taken === null ? "" : dateWords(content.taken);
          default:
            return content[field];
        }
      };
      return { label: labels[field], one: say(one), other: say(other) };
    })
    .filter(({ one, other }) => one !== other);
