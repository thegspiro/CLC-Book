/** What a person has typed in the outline and not saved, for as long as the page is open. */

export class Unsaved {
  /** Planning notes and titles, by the id of their section or piece. */
  readonly notes = new Map<string, string>();
  readonly titles = new Map<string, string>();
  /** Notes that will be saved without being asked, so that the outline does not open them as unfinished. */
  readonly sending = new Set<string>();
  /** The title over a text, while someone types in it. */
  typing = false;
  /** How many changes have no answer yet. */
  onTheirWay = 0;
  /** What could not be sent when the session ended, in words. */
  lost: string | null = null;
  // Ids that were given to the same writing, one after another. A section that becomes a chapter
  // gets a new one, and its old one again when that is undone.
  private readonly kin: [string, string][] = [];

  /** Whether closing the window now would lose any of it. */
  isAtRisk(): boolean {
    return this.typing || this.onTheirWay > 0 || this.notes.size + this.titles.size > 0;
  }

  join(old: string, now: string): void {
    if (old !== now) this.kin.push([old, now]);
  }

  /** The id under which it is found among these, or the same one if it is not there. */
  home(id: string, present: ReadonlySet<string>): string {
    const seen = new Set([id]);
    for (const one of seen) {
      if (present.has(one)) return one;
      for (const [a, b] of this.kin) {
        if (a === one) seen.add(b);
        if (b === one) seen.add(a);
      }
    }
    return id;
  }

  /** Takes every draft along to where its writing is now. */
  rehome(present: ReadonlySet<string>): void {
    for (const drafts of [this.notes, this.titles])
      for (const [id, text] of [...drafts]) {
        const now = this.home(id, present);
        if (now === id) continue;
        drafts.delete(id);
        const there = drafts.get(now);
        drafts.set(now, there === undefined ? text : `${there}\n${text}`);
      }
  }
}

// Outside React, so that a session that ends does not take it along. Each person has their own.
export const unsaved = new Map<string, Unsaved>();

export function unsavedOf(userKey: string): Unsaved {
  const own = unsaved.get(userKey) ?? new Unsaved();
  unsaved.set(userKey, own);
  return own;
}
