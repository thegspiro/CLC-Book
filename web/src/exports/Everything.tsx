import { useEffect, useId, useState } from "react";
import { useAction } from "../action";
import { apiFor } from "../api";
import { isUnanswered, notBegunMessage } from "../messages";
import { codeOf, useMe } from "../session";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { NotSavedYet } from "./NotSavedYet";
import { askedFor, type Pdf, type SizeOfAll } from "./types";
import type { useExports } from "./useExports";
import { kindName, sizeOf } from "./words";
import { count } from "../writing/words";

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
  const [size, setSize] = useState<SizeOfAll | null>(null);
  const [isWithout, setWithout] = useState(false);
  // Each file that is made or deleted leaves another room.
  const files = list.pdfs?.length;
  useEffect(() => {
    if (files === undefined) return;
    let isCurrent = true;
    apiFor(user_key)
      .get<SizeOfAll>("/exports/everything")
      .then(
        (found) => {
          if (isCurrent) setSize(found);
        },
        () => {
          // It is only told beforehand. The file can be made all the same.
          if (isCurrent) setSize(null);
        },
      );
    return () => {
      isCurrent = false;
    };
  }, [files, user_key]);
  const hasPhotos = size !== null && size.photos > 0;
  const bytes = size === null ? 0 : size.bytes - (isWithout ? size.photo_bytes : 0);

  const make = () =>
    void making.run(async () => {
      const body = {
        ...{ layout: "everything", ...askedFor(null, null, "published") },
        ...(hasPhotos && isWithout ? { without_photos: true } : {}),
      };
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
        and places, both with your private notes about them, your photos as they were sent, with a
        table of what you wrote about them, the texts and recordings of your sources, with your
        notes about passages, and every Word file that was brought in, with its pictures. It can be
        very large, so it is best downloaded on a computer.
      </p>
      <p>
        It is no backup: your notes in the outline, the status of each piece, marks, comments, tags,
        earlier versions, the trash, and people, places, sources, and photos that were removed are
        not in it.
      </p>
      {size !== null && (
        <p>
          {`It will have about ${sizeOf(bytes)}.`}
          {hasPhotos &&
            !isWithout &&
            ` ${sizeOf(size.photo_bytes)} of that are the ${size.photos === 1 ? "original of 1 photo" : `originals of ${count(size.photos)} photos`}.`}
        </p>
      )}
      {hasPhotos && (
        <div>
          <label className="tick">
            <input
              type="checkbox"
              aria-describedby={`${id}-without`}
              checked={isWithout}
              onChange={() => {
                setWithout(!isWithout);
              }}
            />
            Without the photos
          </label>
          <p id={`${id}-without`} className="quiet tick-about">
            The table Photos.csv, and the photos of the text in the Word file, are in it all the
            same.
          </p>
        </div>
      )}
      {size !== null && bytes > size.room && (
        <Notice tone="attention">
          <p>
            {`The server’s drive has room for about ${sizeOf(size.room)}, so it cannot be made now.`}{" "}
            Delete files you no longer need under Your files
            {hasPhotos && !isWithout ? ", or make it without the photos." : "."}
          </p>
        </Notice>
      )}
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
