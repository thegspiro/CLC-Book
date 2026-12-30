import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import type { DraftStore } from "./drafts";

/** What is typed and not saved, also in the other windows of this browser. */
export function useDrafts<Draft>({ draftsOf }: DraftStore<Draft>, user: string): Draft[] {
  const [drafts, setDrafts] = useState(() => draftsOf(user));
  useEffect(() => {
    const look = () => {
      setDrafts(draftsOf(user));
    };
    window.addEventListener("storage", look);
    return () => {
      window.removeEventListener("storage", look);
    };
  }, [user, draftsOf]);
  return drafts;
}

/**
 * Which unsaved words the form has, in the address of the page, so that it has the same after a
 * reload, also when another window has other words for the same record.
 */
export function useDraftInAddress() {
  const [search, setSearch] = useSearchParams();
  const draft = search.get("draft");
  return {
    draft,
    onDraft: (key: string | null) => {
      if (key !== draft) setSearch(key === null ? {} : { draft: key }, { replace: true });
    },
  };
}
