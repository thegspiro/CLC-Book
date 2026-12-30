import { useState } from "react";
import { useMe } from "../session";
import { NotSaved } from "../ui/NotSaved";
import { count } from "../writing/words";
import { draftsOf, isOnlyHere } from "./drafts";
import { useFromZotero } from "./SourcesProvider";
import type { FromZotero } from "./zotero";

const kept =
  "What you typed for a source is not saved, so nobody else can see it. This browser keeps it, and it is here again when you come back.";
const lost =
  "What you typed for a source is not saved. This browser cannot keep it, so it is only in this window, and is lost when it closes. Save it first.";

/** What becomes of the file from Zotero. */
function aboutFile(fromZotero: FromZotero): { title: string; words: string } {
  const { made, wanted } = fromZotero.now();
  return fromZotero.atRisk() === "rest"
    ? {
        title: "Not all of them are in yet",
        words: `${count(made.size)} of ${count(wanted)} sources from Zotero are in. If you sign out now, the others do not come in. You can choose the same file again later, and none comes in twice.`,
      }
    : {
        title: "Nothing has come in yet",
        words:
          "You chose which sources from Zotero are to come in, and they are not in yet. If you sign out now, you have to choose the file and tick them again.",
      };
}

/** Asks before someone signs out who has something for the sources that is not saved. */
export function useLeaving() {
  const { user_key } = useMe();
  const fromZotero = useFromZotero();
  const [then, setThen] = useState<{ about: "drafts" | "file"; go: () => void } | null>(null);
  const askAboutFile = (go: () => void) => {
    if (fromZotero === null || fromZotero.atRisk() === null) go();
    else setThen({ about: "file", go });
  };
  return {
    askAboutSources: (go: () => void) => {
      if (draftsOf(user_key).length === 0) askAboutFile(go);
      else
        setThen({
          about: "drafts",
          go: () => {
            askAboutFile(go);
          },
        });
    },
    question: then !== null && (
      <NotSaved
        key={then.about}
        {...(then.about === "file" && fromZotero !== null
          ? aboutFile(fromZotero)
          : { words: isOnlyHere(user_key) ? lost : kept })}
        go="Sign out"
        onGo={then.go}
        onClose={() => {
          setThen(null);
        }}
      />
    ),
  };
}
