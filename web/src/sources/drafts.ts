/** What someone has typed for a source and not saved: see forms/drafts.ts. */

import { draftsIn, isNumberOrNull, isObject, type Begun } from "../forms/drafts";
import { newId } from "../writing/ids";
import type { Form } from "./form";
import { kinds } from "./kinds";

export interface Draft extends Begun<Form> {
  /** The id of the source, or null for a new one. */
  source: number | null;
}

/** Whether it is what this file wrote, and not of an older version of it, or cut off. */
function isDraft(value: unknown): value is Draft {
  if (!isObject(value) || !isObject(value.form) || typeof value.key !== "string") return false;
  const { kind, text, names, dates, note, always_listed } = value.form;
  return (
    isNumberOrNull(value.revision) &&
    isNumberOrNull(value.source) &&
    typeof value.at === "number" &&
    typeof kind === "string" &&
    Object.hasOwn(kinds, kind) &&
    [text, dates].every(
      (part) => isObject(part) && Object.values(part).every((one) => typeof one === "string"),
    ) &&
    isObject(names) &&
    Object.values(names).every(
      (list) =>
        Array.isArray(list) &&
        list.every(
          (name) =>
            isObject(name) &&
            [name.id, name.first, name.last, name.whole].every((one) => typeof one === "string"),
        ),
    ) &&
    typeof note === "string" &&
    typeof always_listed === "boolean"
  );
}

export const sourceDrafts = draftsIn("source-draft", isDraft);
export const { draftBy, keepDraft, dropDraft, draftsOf, isOnlyHere, forgetHere } = sourceDrafts;

export const newKey = newId;
