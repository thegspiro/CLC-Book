import { useId, useState } from "react";
import { useAction } from "../action";
import { apiFor } from "../api";
import { exportMessage } from "../messages";
import { useMe } from "../session";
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
      const body = { layout: "everything", ...askedFor(null, null) };
      list.add(await apiFor(user_key).post<Pdf>("/exports", body));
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
        loose pieces and those set aside, your sources for Zotero with your private notes about
        them, and every Word file that was brought in, with its pictures. It is no backup: marks,
        comments, earlier versions, and the trash are not in it.
      </p>
      <div className="actions">
        <Button busy={making.busy} onClick={start}>
          Make one file of everything
        </Button>
      </div>
      {making.error !== null && (
        <Notice tone="error">
          <p>{`The ${name} was not begun. ${exportMessage(making.error)}`}</p>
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
