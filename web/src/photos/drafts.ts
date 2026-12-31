/** What someone has typed about a photo and not saved: see forms/drafts.ts. */

import { draftsIn, isNumberOrNull, isObject, type Begun } from "../forms/drafts";
import type { Form } from "./form";

export interface Draft extends Begun<Form> {
  /** The id of the photo. */
  photo: number | null;
}

/** However long it is: one that cannot be saved may have been typed for an hour. */
const isText = (node: unknown) =>
  isObject(node) &&
  node.type === "text" &&
  typeof node.text === "string" &&
  (node.marks === undefined ||
    (Array.isArray(node.marks) &&
      node.marks.every(
        (mark) => isObject(mark) && (mark.type === "bold" || mark.type === "italic"),
      )));

/** Whether it is what this file wrote, and not of an older version of it, or cut off. */
function isDraft(value: unknown): value is Draft {
  if (!isObject(value) || !isObject(value.form) || typeof value.key !== "string") return false;
  const { caption, credit, taken, place_id, people, permission, note } = value.form;
  return (
    isNumberOrNull(value.revision) &&
    typeof value.photo === "number" &&
    typeof value.at === "number" &&
    Array.isArray(caption) &&
    caption.every(isText) &&
    [credit, taken, permission, note].every((one) => typeof one === "string") &&
    isNumberOrNull(place_id) &&
    Array.isArray(people) &&
    people.every((one) => typeof one === "number")
  );
}

export const photoDrafts = draftsIn("photo-draft", isDraft);
