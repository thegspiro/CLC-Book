import { schema } from "./schema";
import type { Doc } from "./types";

/** Never shown with something missing: whoever then saved it would lose that. */
export function canShow(text: Doc): boolean {
  try {
    schema.nodeFromJSON(text).check();
    return true;
  } catch {
    return false;
  }
}
