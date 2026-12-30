import { useId, useState } from "react";
import { useAction } from "../action";
import { apiFor } from "../api";
import { isUnanswered, notBegunMessage } from "../messages";
import { codeOf, useMe } from "../session";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { NotSavedYet } from "./NotSavedYet";
import { askedFor, type Pdf } from "./types";
import type { useExports } from "./useExports";
import { kindName } from "./words";

/** All there is in one file, for admins. Nothing of what is chosen above counts for it. */
export function Everything(props: {
  list: ReturnType<typeof useExports>;
  /** What is not saved now, of all that would be in it. */
  findUnsaved: () => string[];
}) {
  const { list, findUnsaved } = props;
  const { user_key } = useMe();
  const making = useAction();
  const [unsaved, setUnsaved] = useState<string[] | null>(null);
  const id = useId();
  const name = kindName("everything");

  const make = () =>
    void making.run(async () => {
      const body = { layout: "everything", ...askedFor(null, null, "published") };
      try {
        list.add(await apiFor(user_key).post<Pdf>("/exports", body));
      } catch (cause) {
        if (isUnanswered(codeOf(cause))) void list.ask(); // it may have been begun
        throw cause;
      }
    });
  const start = () => {
    making.clear();
    const names = findUnsaved();
    if (names.length > 0) setUnsaved(names);
    else make();
  };
  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id}>Download everything</h2>
      <p>
        This makes one zip file. In it are the book as a Word file, a second Word file with the
        loose pieces and those set aside, if there are any, your sources for Zotero and your people
        and places, both with your private notes about them, and every Word file that was brought
        in, with its pictures. It can be very large, so it is best downloaded on a computer.
      </p>
      <p>
        It is no backup: your notes in the outline, the status of each piece, marks, comments, tags,
        earlier versions, the trash, and people, places, and sources that were removed are not in
        it.
      </p>
      <div className="actions">
        <Button busy={making.busy} onClick={start}>
          Make one file of everything
        </Button>
      </div>
      {making.error !== null && (
        <Notice tone="error">
          <p>{notBegunMessage(name, making.error)}</p>
        </Notice>
      )}
      <p role="status">{list.saidOfEverything}</p>
      {unsaved !== null && (
        <NotSavedYet
          {...{ name, unsaved }}
          onMake={make}
          onClose={() => {
            setUnsaved(null);
          }}
        />
      )}
    </section>
  );
}
