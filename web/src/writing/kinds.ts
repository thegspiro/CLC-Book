/** The three private marks, and what they are called. */

export const privateKinds = ["comeBack", "reEdit", "like"] as const;
export type PrivateKind = (typeof privateKinds)[number];

export const isKind = (value: unknown): value is PrivateKind =>
  privateKinds.some((kind) => kind === value);

interface About {
  name: string;
  /** What it means, for the panel. */
  means: string;
  /** What its note is for. */
  note: string;
  icon: "flag" | "pencil" | "star";
  keys: string;
}

export const kinds: Record<PrivateKind, About> = {
  comeBack: {
    ...{ name: "Come back", means: "You stopped here, and it is not finished", icon: "flag" },
    ...{ note: "What is left to do", keys: "Ctrl+Alt+5" },
  },
  reEdit: {
    ...{ name: "Re-edit", means: "Written, but needs another pass", icon: "pencil" },
    ...{ note: "Note to yourself", keys: "Ctrl+Alt+4" },
  },
  like: {
    ...{ name: "I like this", means: "Keep it as it is", icon: "star" },
    ...{ note: "Note to yourself", keys: "Ctrl+Alt+3" },
  },
};

export const STOP_KEYS = "Ctrl+Alt+6";
