/** Nothing opens over the page while someone types: it would take the keys, and with them words. */

const CALM_MS = 1_500;
let last = -Infinity;
let listens = false;

function listen(): void {
  if (listens) return;
  listens = true;
  const note = () => (last = performance.now());
  // `input` too, as a keyboard on the screen has no real keys.
  for (const kind of ["keydown", "beforeinput", "compositionupdate"])
    window.addEventListener(kind, note, { capture: true, passive: true });
}
listen();

/** Does it as soon as nobody has typed for a moment. Returns the way to call it off. */
export function whenCalm(work: () => void): () => void {
  const wait = () => Math.max(0, last + CALM_MS - performance.now());
  const look = () => {
    const more = wait();
    if (more > 0) timer = setTimeout(look, more);
    else work();
  };
  let timer = setTimeout(look, wait());
  return () => {
    clearTimeout(timer);
  };
}
