/** What someone has typed for a record and not saved: see forms/drafts.ts. */

import { draftsIn, isNumberOrNull, isObject, type Begun } from "../forms/drafts";
import type { Form } from "./form";
import { kinds, things } from "./types";

export interface Draft extends Begun<Form> {
  /** The id of the record, or null for a new one. */
  subject: number | null;
}

/** Whether it is what this file wrote, and not of an older version of it, or cut off. */
function isDraft(value: unknown): value is Draft {
  if (!isObject(value) || !isObject(value.form) || typeof value.key !== "string") return false;
  const { kind, thing, name, others, note } = value.form;
  return (
    isNumberOrNull(value.revision) &&
    isNumberOrNull(value.subject) &&
    typeof value.at === "number" &&
    kinds.some((one) => one === kind) &&
    (kind === "thing" ? things.some((one) => one === thing) : thing === null) &&
    typeof name === "string" &&
    Array.isArray(others) &&
    others.every(
      (other) =>
        isObject(other) &&
        [other.id, other.name].every((one) => typeof one === "string") &&
        typeof other.points === "boolean",
    ) &&
    typeof note === "string"
  );
}

export const subjectDrafts = draftsIn("subject-draft", isDraft);
export const { draftBy, keepDraft, dropDraft, draftsOf, isOnlyHere, forgetHere } = subjectDrafts;
