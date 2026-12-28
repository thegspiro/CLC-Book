/** What this browser remembers for each person. Nothing depends on it being there. */

export function recall(name: string, userKey: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(`clc.${name}.${userKey}`) ?? "null") as unknown;
  } catch {
    return null;
  }
}

export function remember(name: string, userKey: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(`clc.${name}.${userKey}`);
    else localStorage.setItem(`clc.${name}.${userKey}`, JSON.stringify(value));
  } catch {
    // Blocked or full: it holds until the page is closed.
  }
}
