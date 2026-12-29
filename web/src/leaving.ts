/**
 * Lets a screen hear of the browser's own Back and Forward before anything else does, to call it
 * off. A window tells its listeners in the order in which they came, so this one is loaded first:
 * before the router, and before what listens for letters typed on the way to a chapter.
 */

let guard: ((event: PopStateEvent) => void) | null = null;

window.addEventListener("popstate", (event) => guard?.(event));

/** One screen at a time. Returns the way to stop. */
export function onBack(hear: (event: PopStateEvent) => void): () => void {
  guard = hear;
  return () => {
    if (guard === hear) guard = null;
  };
}
