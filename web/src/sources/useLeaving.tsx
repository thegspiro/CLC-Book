import { useState } from "react";
import { useMe } from "../session";
import { NotSaved } from "../ui/NotSaved";
import { draftSlots, isOnlyHere } from "./drafts";

const kept =
  "What you typed for a source is not saved, so nobody else can see it. This browser keeps it, and it is here again when you come back.";
const lost =
  "What you typed for a source is not saved. This browser cannot keep it, so it is only in this window, and is lost when it closes. Save it first.";

/** Asks before someone signs out who has typed something for a source and not saved it. */
export function useLeaving() {
  const { user_key } = useMe();
  const [go, setGo] = useState<{ signOut: () => void } | null>(null);
  return {
    askBeforeSignOut: (signOut: () => void) => {
      if (draftSlots(user_key).length === 0) signOut();
      else setGo({ signOut });
    },
    question: go !== null && (
      <NotSaved
        words={isOnlyHere(user_key) ? lost : kept}
        go="Sign out"
        onGo={go.signOut}
        onClose={() => {
          setGo(null);
        }}
      />
    ),
  };
}
