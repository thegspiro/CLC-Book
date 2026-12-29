const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const LENGTH = 12;
const EVEN = 256 - (256 % LETTERS.length); // above it, some letters would come more often

export const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9]{12}$/.test(value);

/** An id for a heading or a mark, of the same kind as the server makes. */
export function newId(): string {
  let id = "";
  while (id.length < LENGTH)
    for (const byte of crypto.getRandomValues(new Uint8Array(LENGTH * 2)))
      if (byte < EVEN && id.length < LENGTH) id += LETTERS[byte % LETTERS.length] ?? "";
  return id;
}
