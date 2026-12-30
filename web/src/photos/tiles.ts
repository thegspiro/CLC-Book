/** Moving over a wall of photos with the keys. */

/** The place that a key leads to from this one, or null if it leads nowhere. */
export function placeAfter(key: string, at: number, all: number, columns: number) {
  const last = all - 1;
  const to = {
    ArrowRight: at + 1,
    ArrowLeft: at - 1,
    ArrowUp: at - columns,
    // In the last row there may be none right below.
    ArrowDown:
      at + columns > last && Math.floor(at / columns) < Math.floor(last / columns)
        ? last
        : at + columns,
    Home: 0,
    End: last,
  }[key];
  return to === undefined || to < 0 || to > last || to === at ? null : to;
}

/** Those from one place to another, whichever comes first. */
export const between = (ids: readonly number[], from: number, to: number): number[] => {
  const [a, b] = [ids.indexOf(from), ids.indexOf(to)];
  return a === -1 || b === -1 ? [to] : ids.slice(Math.min(a, b), Math.max(a, b) + 1);
};
