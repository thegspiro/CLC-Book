/** What of a stored text can be trusted to be what it seems. No editor here. */

export type Things = Record<string, unknown>;

/** Exactly these keys, and no other: one that is not known here would be lost without a word. */
export const has = (value: unknown, ...keys: string[]): value is Things =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
export const isList = (value: unknown): value is unknown[] => Array.isArray(value);

/** The server counts characters, of which some are two here. */
export const lengthOf = (words: string) => Array.from(words).length;
export const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && !/[\p{Surrogate}\0]/u.test(value) && lengthOf(value) <= most;
