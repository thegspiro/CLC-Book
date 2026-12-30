/** The place that each person looked at last, for as long as the page is open, to come back to. */

interface Opened {
  about: number | null;
  id: string;
}

const places = new Map<string, Opened>();
export const openedBy = (user: string) => places.get(user) ?? null;
export const keepOpened = (user: string, opened: Opened) => {
  places.set(user, opened);
};
