// Footnotes and the bibliography in the Chicago style. The browser and the server both run this,
// so that the screen and the printed book say the same.
import type { Edition, Formatter } from "./types.ts";

export { dateWords, parseDate } from "./dates.ts";
export { FIELDS_OF } from "./kinds.ts";
export { plain } from "./runs.ts";
export { DATE_FIELDS, NAME_FIELDS, TEXT_FIELDS } from "./types.ts";
export type * from "./types.ts";

const formatters = new Map<Edition, Promise<Formatter>>();

/** One for each edition, kept. If it cannot be fetched, the next call tries again. */
export function loadFormatter(edition: Edition): Promise<Formatter> {
  const kept = formatters.get(edition);
  if (kept) return kept;
  // citeproc and the styles are most of what there is here, so a page gets them only for this.
  const made = import("./formatter.ts").then(({ makeFormatter }) => makeFormatter(edition));
  formatters.set(edition, made);
  made.catch(() => formatters.delete(edition));
  return made;
}
