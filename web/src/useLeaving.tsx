import { useState } from "react";
import { photoDrafts } from "./photos/drafts";
import { useUnreadCaptions } from "./photos/PhotosProvider";
import { useMe } from "./session";
import { NotSaved } from "./ui/NotSaved";
import { count } from "./writing/words";
import { sourceDrafts } from "./sources/drafts";
import { useFromZotero } from "./sources/SourcesProvider";
import type { FromZotero } from "./sources/zotero";
import { subjectDrafts } from "./subjects/drafts";

/** Where something can be typed that is not saved at once. */
const forms = [
  { about: "sources", drafts: sourceDrafts, what: "What you typed for a source" },
  { about: "people", drafts: subjectDrafts, what: "What you typed under People and places" },
  { about: "photos", drafts: photoDrafts, what: "What you typed about a photo" },
];
const kept =
  "is not saved, so nobody else can see it. This browser keeps it, and it is here again when you come back.";
const lost =
  "is not saved. This browser cannot keep it, so it is only in this window, and is lost when it closes. Save it first.";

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

/** Asks before someone signs out who has something in a form, or from Zotero, that is not saved. */
export function useLeaving() {
  const { user_key } = useMe();
  const fromZotero = useFromZotero();
  const hasUnread = useUnreadCaptions();
  const [asks, setAsks] = useState<{ about: string; words: string; go: () => void } | null>(null);
  const [asksAboutFile, setAsksAboutFile] = useState<(() => void) | null>(null);
  const askAboutFile = (go: () => void) => {
    if (fromZotero === null || fromZotero.atRisk() === null) go();
    else setAsksAboutFile(() => go);
  };
  /** One after the other, as each needs its own answer. */
  const askFrom = (at: number, go: () => void) => {
    const form = forms[at];
    if (form === undefined) {
      askAboutFile(go);
      return;
    }
    const { about, drafts, what } = form;
    const next = () => {
      askFrom(at + 1, go);
    };
    const isUnread = about === "photos" && hasUnread();
    if (drafts.draftsOf(user_key).length === 0 && !isUnread) next();
    else {
      const becomes = isUnread || drafts.isOnlyHere(user_key) ? lost : kept;
      setAsks({ about, words: `${what} ${becomes}`, go: next });
    }
  };
  return {
    askAboutForms: (go: () => void) => {
      askFrom(0, go);
    },
    question:
      asks !== null ? (
        <NotSaved
          key={asks.about}
          words={asks.words}
          go="Sign out"
          onGo={asks.go}
          onClose={() => {
            setAsks(null);
          }}
        />
      ) : (
        asksAboutFile !== null &&
        fromZotero !== null && (
          <NotSaved
            {...aboutFile(fromZotero)}
            go="Sign out"
            onGo={asksAboutFile}
            onClose={() => {
              setAsksAboutFile(null);
            }}
          />
        )
      ),
  };
}
