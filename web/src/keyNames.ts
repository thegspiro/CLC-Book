/** How keys are written. "Ctrl+B" stands for ⌘B on a Mac. */

export const isApple = /Mac|iPhone|iPad/.test(navigator.userAgent);

/** As it is written on the keys: "Ctrl+B", or "⌘B". */
export const keysOf = (keys: string) =>
  isApple ? keys.replace("Ctrl+", "⌘").replace("Alt+", "⌥").replace("Shift+", "⇧") : keys;

/** For aria-keyshortcuts. */
export const forReaders = (keys: string) => keys.replace("Ctrl", isApple ? "Meta" : "Control");
