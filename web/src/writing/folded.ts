import { useState } from "react";

const storageName = (userKey: string) => `clc.outline.folded.${userKey}`;

function read(userKey: string): ReadonlySet<number> {
  try {
    const stored = JSON.parse(localStorage.getItem(storageName(userKey)) ?? "[]") as unknown;
    if (!Array.isArray(stored)) return new Set();
    return new Set(stored.filter((id): id is number => typeof id === "number"));
  } catch {
    return new Set();
  }
}

/** The chapters whose sections are hidden, as chosen by this person on this device. */
export function useFolded(userKey: string) {
  const [folded, setFolded] = useState(() => read(userKey));
  const keep = (next: ReadonlySet<number>) => {
    setFolded(next);
    try {
      localStorage.setItem(storageName(userKey), JSON.stringify([...next]));
    } catch {
      // Blocked or full: it holds until the page is closed.
    }
  };
  return [folded, keep] as const;
}
