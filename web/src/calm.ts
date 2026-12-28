/** Nothing opens over the page while someone types: it would take the keys, and with them words. */

const CALM_MS = 1_500;
let last = -Infinity;
/** The same without what was pressed: a link or a button ends the typing before it. */
let lastWord = -Infinity;
let listens = false;

function listen(): void {
  if (listens) return;
  listens = true;
  const note = ({ target }: Event) => {
    last = performance.now();
    const isPressed = target instanceof Element && target.closest("a, button") !== null;
    lastWord = isPressed ? -Infinity : last;
  };
  // `input` too, as a keyboard on the screen has no real keys.
  for (const kind of ["keydown", "beforeinput", "compositionupdate"])
    window.addEventListener(kind, note, { capture: true, passive: true });
  window.addEventListener("pointerdown", () => (lastWord = -Infinity), { capture: true });
}
listen();

/** Whether someone is in the middle of typing, and has not pressed anything since. */
export const isTyping = () => performance.now() < lastWord + CALM_MS;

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
