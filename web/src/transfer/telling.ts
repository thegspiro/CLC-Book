/** What goes on while no screen shows it, and tells the one that does. */
export class Telling<T> {
  #now: T;
  readonly #listeners = new Set<() => void>();

  constructor(first: T) {
    this.#now = first;
  }

  readonly now = (): T => this.#now;

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  protected tell(now: T): void {
    this.#now = now;
    for (const listener of this.#listeners) listener();
  }
}
