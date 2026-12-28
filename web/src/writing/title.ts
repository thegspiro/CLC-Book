/** The title as it is stored: on one line, with no space around it. */
export const tidy = (title: string) => title.replace(/\s+/g, " ").trim();

/** Counted as the server does, by characters and not by their halves. */
export const isTooLong = (title: string) => Array.from(title).length > 300;
