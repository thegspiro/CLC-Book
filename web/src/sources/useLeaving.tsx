import { useState } from "react";
import { useMe } from "../session";
import { NotSaved } from "../ui/NotSaved";
import { draftsOf, isOnlyHere } from "./drafts";

const kept =
  "What you typed for a source is not saved, so nobody else can see it. This browser keeps it, and it is here again when you come back.";
const lost =
  "What you typed for a source is not saved. This browser cannot keep it, so it is only in this window, and is lost when it closes. Save it first.";

/** Asks before someone signs out who has typed something for a source and not saved it. */
export function useLeaving() {
  const { user_key } = useMe();
  const [then, setThen] = useState<{ go: () => void } | null>(null);
  return {
    askAboutSources: (go: () => void) => {
      if (draftsOf(user_key).length === 0) go();
      else setThen({ go });
    },
    question: then !== null && (
      <NotSaved
        words={isOnlyHere(user_key) ? lost : kept}
        go="Sign out"
        onGo={then.go}
        onClose={() => {
          setThen(null);
        }}
      />
    ),
  };
}
