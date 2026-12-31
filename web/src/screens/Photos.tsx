import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { useDrafts } from "../forms/useDrafts";
import { useForThisVisit } from "../forms/useForThisVisit";
import { photoMessage } from "../messages";
import { photoDrafts, type Draft } from "../photos/drafts";
import { notNarrowed, usePhotos, useSavingNow } from "../photos/PhotosProvider";
import { Wall } from "../photos/Wall";
import type { Revised } from "../photos/types";
import { captionWords } from "../photos/words";
import { useMe } from "../session";
import { useInTheBook } from "../transfer/useInTheBook";
import { Button } from "../ui/Button";
import { Float } from "../ui/Float";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";
import { count, counted } from "../writing/words";

function undone(back: number, left: number): string {
  const were = back === 1 ? "is as it was before" : "are as they were before";
  const since =
    left === 1
      ? "1 was changed again since, and stays as it is."
      : `${count(left)} were changed again since, and stay as they are.`;
  return `${counted(back, "photo")} ${were}.${left === 0 ? "" : ` ${since}`}`;
}

/** /photos */
export function Photos() {
  const { user_key } = useMe();
  const { news, tell, putBack, unfill, narrow } = usePhotos(false);
  const undoing = useAction();
  const hasFile = useInTheBook();
  const onTheirWay = useSavingNow().filter(({ is }) => is !== "wrong");
  const drafts = useDrafts(photoDrafts, user_key, true).filter(
    (draft) => !onTheirWay.some(({ photo }) => photo === draft.photo),
  );
  useForThisVisit(tell);
  // Which one to go to, once it is there.
  const wanted = useRef<number | null>(null);
  useEffect(() => {
    const tile =
      wanted.current === null ? null : document.getElementById(`photo-${wanted.current}`);
    if (tile === null) return;
    wanted.current = null;
    tile.focus();
  });
  const undo = news?.undo;
  const bringBack = (one: number | Revised[]) =>
    undoing.run(async () => {
      if (typeof one !== "number") {
        const { back, left } = await unfill(one);
        tell({ words: undone(back, left) });
        return;
      }
      await putBack(one);
      narrow(notNarrowed); // or it might not be among those that are shown
      wanted.current = one;
      tell({ words: "The photo is back." });
    });
  return (
    <Layout menu account>
      <div className="sources photos">
        <Wall head={<Title>Photos</Title>}>
          {hasFile && (
            <Link className="link link-tall" to="/photos/from-word">
              Pictures from Word
            </Link>
          )}
          {drafts.length > 0 && (
            <Unsaved drafts={drafts} isLost={photoDrafts.isOnlyHere(user_key)} />
          )}
        </Wall>
      </div>
      <Float
        error={undoing.error === null ? null : photoMessage(undoing.error)}
        news={news?.words ?? null}
      >
        <div className="actions">
          {undo !== undefined && (
            <Button busy={undoing.busy} onClick={() => void bringBack(undo)}>
              Undo
            </Button>
          )}
          <Button
            onClick={() => {
              undoing.clear();
              tell(null);
            }}
          >
            Close
          </Button>
        </div>
      </Float>
    </Layout>
  );
}

function Unsaved({ drafts, isLost }: { drafts: Draft[]; isLost: boolean }) {
  const { photos } = usePhotos(false);
  const nameOf = ({ photo, form }: Draft) =>
    captionWords(form.caption).trim() ||
    (photos?.find(({ id }) => id === photo)?.file_name ?? "A photo that is no longer there");
  return (
    <section className="source-begun" aria-labelledby="unsaved-title">
      <h2 id="unsaved-title">Not saved yet</h2>
      <p className="quiet">
        {isLost
          ? "This browser cannot keep it, so it is lost when this window closes. Open it to save it."
          : "What you typed is kept in this browser. Open it to go on."}
      </p>
      <ul>
        {drafts.map((draft) => (
          <li key={draft.key}>
            <Link
              className="link link-tall"
              to={`/photos/${draft.photo}?draft=${draft.key}`}
              dir="auto"
            >
              {nameOf(draft)}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
