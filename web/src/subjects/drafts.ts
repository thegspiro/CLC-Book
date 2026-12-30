/** What someone has typed for a record and not saved: see forms/drafts.ts. */

import { draftsIn, isNumberOrNull, isObject, type Begun } from "../forms/drafts";
import type { Form } from "./form";
import { factKinds } from "./facts";
import { kinds, things } from "./types";

export interface Draft extends Begun<Form> {
  /** The id of the record, or null for a new one. */
  subject: number | null;
}

const isFact = (value: unknown) =>
  isObject(value) &&
  [value.id, value.words, value.from, value.to, value.pages].every(
    (one) => typeof one === "string",
  ) &&
  factKinds.some((one) => one === value.kind) &&
  isNumberOrNull(value.source_id);

/** Whether it is what this file wrote, and not of an older version of it, or cut off. */
function isDraft(value: unknown): value is Draft {
  if (!isObject(value) || !isObject(value.form) || typeof value.key !== "string") return false;
  const { kind, thing, name, published, others, note, facts, story } = value.form;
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
        typeof other.points === "boolean" &&
        (other.published === undefined || typeof other.published === "string"),
    ) &&
    typeof note === "string" &&
    // From before there were any: see completed() in form.ts.
    (facts === undefined || (Array.isArray(facts) && facts.every(isFact))) &&
    (story === undefined || typeof story === "string") &&
    (published === undefined || typeof published === "string")
  );
}

export const subjectDrafts = draftsIn("subject-draft", isDraft);
export const { draftBy, keepDraft, dropDraft, draftsOf, isOnlyHere, forgetHere } = subjectDrafts;
