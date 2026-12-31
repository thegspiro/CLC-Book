/** The photos that show a person or a thing, or were taken at a place, on the page of the record. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useAction } from "../action";
import { photoMessage } from "../messages";
import { endIn } from "../subjects/search";
import type { Subject } from "../subjects/types";
import { kindOf } from "../subjects/words";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Notice } from "../ui/Notice";
import { newId } from "../writing/ids";
import { count, counted } from "../writing/words";
import { MOST } from "./Picking";
import { usePhotos, usePreparing, useSendingNow } from "./PhotosProvider";
import type { Revised, Short } from "./types";
import { Tiles, Wall } from "./Wall";

/** So many are shown at first: whole rows, however wide the page is. */
const FIRST = 12;

interface News {
  words: string;
  undo: Revised[] | null;
}

export function OfSubject({ subject, all }: { subject: Subject; all: Subject[] }) {
  const { photos, error, reload, unfill, onWall } = usePhotos();
  usePreparing();
  const { busy, error: failed, run } = useAction();
  const [isAll, setAll] = useState(false);
  const [isChoosing, setChoosing] = useState(false);
  const [news, setNews] = useState<News | null>(null);
  const { id, kind, thing } = subject;
  const isPlace = kind === "place";
  // A merge that was made a moment ago is in this list, and may not be in that of the photos.
  const shows = useCallback(
    ({ people, place_id }: Short) =>
      (isPlace ? [place_id ?? 0] : people).some((one) => (endIn(all, one)?.id ?? one) === id),
    [all, id, isPlace],
  );
  const its = photos?.filter((one) => !one.removed && shows(one)) ?? [];
  const ids = its.map((one) => one.id).join();
  // From one of them, "Next" leads to the next one of these.
  useEffect(() => {
    if (ids !== "") onWall.current = ids.split(",").map(Number);
  }, [ids, onWall]);
  const wall = useRef<HTMLDivElement>(null);
  // The button is gone by then.
  useEffect(() => {
    if (isAll)
      wall.current?.querySelector<HTMLElement>(`li:nth-child(${FIRST + 1}) [data-photo]`)?.focus();
  }, [isAll]);

  const what = isPlace
    ? "place"
    : kind === "person"
      ? "person"
      : thing === "other" || thing === null
        ? "thing"
        : kindOf(subject).toLowerCase();
  const undo = (changed: Revised[]) =>
    run(async () => {
      const { left } = await unfill(changed);
      setNews({
        words:
          left === 0
            ? "They are as they were before."
            : `${counted(left, "photo")} ${left === 1 ? "was" : "were"} changed since, and ${left === 1 ? "stays" : "stay"} as ${left === 1 ? "it is" : "they are"}.`,
        undo: null,
      });
    });
  return (
    <section className="source-cited subject-photos" aria-labelledby="photos-title">
      <h2 id="photos-title">Photos</h2>
      {photos === null && error === null && <p className="quiet">Looking for photos</p>}
      {error !== null && (
        <div className="source-claims-failed">
          <p>
            {photos === null
              ? "The photos could not be read."
              : "This may be out of date, as the photos could not be read again."}
          </p>
          <Button onClick={() => void reload()}>Try again</Button>
        </div>
      )}
      {photos !== null && (
        <p className="quiet">
          {its.length > 0
            ? counted(its.length, "photo")
            : `There is no photo of ${kind === "person" ? "them" : "it"}${subject.removed ? "" : " yet"}.`}
        </p>
      )}
      {its.length > 0 && (
        <div ref={wall}>
          <Tiles photos={isAll ? its : its.slice(0, FIRST)} />
        </div>
      )}
      <div role="status" className={news === null ? "sr-only" : "subject-photos-done"}>
        {news !== null && (
          <>
            <p>{news.words}</p>
            {news.undo !== null && (
              <Button
                busy={busy}
                onClick={() => {
                  if (news.undo !== null) void undo(news.undo);
                }}
              >
                Undo
              </Button>
            )}
          </>
        )}
      </div>
      {failed !== null && (
        <Notice tone="error">
          <p>{photoMessage(failed)}</p>
        </Notice>
      )}
      <div className="actions">
        {!isAll && its.length > FIRST && (
          <Button
            onClick={() => {
              setAll(true);
            }}
          >
            Show all {count(its.length)}
          </Button>
        )}
        {!subject.removed && photos !== null && (
          <Button
            onClick={() => {
              setNews(null);
              setChoosing(true);
            }}
          >
            Add photos of this {what}
          </Button>
        )}
      </div>
      {isChoosing && (
        <Choose
          {...{ subject, what, shows }}
          onDone={setNews}
          onClose={() => {
            setChoosing(false);
          }}
        />
      )}
    </section>
  );
}

const meanwhile: Record<string, string> = {
  photo_changed:
    "Some of these were changed in another place meanwhile, so nothing was done. Press the button again.",
  photo_removed:
    "Some of these were removed meanwhile, so nothing was done. They are left out now. Press the button again.",
};

/** Chooses them in the library. New ones can be added to it here, and are chosen as they arrive. */
function Choose(props: {
  subject: Subject;
  what: string;
  /** Whether a photo has this record already. */
  shows: (photo: Short) => boolean;
  onDone: (news: News) => void;
  onClose: () => void;
}) {
  const { subject, what, shows, onDone, onClose } = props;
  const { photos, fill } = usePhotos(false);
  const { total } = useSendingNow();
  const { busy, error, run } = useAction();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [asked, setAsked] = useState(false);
  /** The key of what was tried last, for when its answer was lost. */
  const last = useRef<{ what: string; key: string } | null>(null);
  const [known, setKnown] = useState(photos);
  if (photos !== known) {
    setKnown(photos);
    const before = new Set(known?.map(({ id }) => id));
    const added = photos?.filter(({ id }) => !before.has(id)) ?? [];
    if (known !== null && total > 0 && added.length > 0)
      setPicked(new Set([...picked, ...added.map(({ id }) => id)]));
  }
  const isOffered = useCallback((photo: Short) => !shows(photo), [shows]);
  const its = photos?.filter((one) => picked.has(one.id) && !one.removed && !shows(one)) ?? [];
  const isPlace = subject.kind === "place";
  const elsewhere = isPlace ? its.filter(({ place_id }) => place_id !== null).length : 0;
  const why =
    its.length === 0
      ? "Choose one or more photos first."
      : its.length > MOST
        ? `Up to ${MOST} can be added at once.`
        : null;
  const add = () => {
    setAsked(why !== null);
    if (why !== null) return;
    const what = JSON.stringify(its.map(({ id }) => id));
    if (last.current?.what !== what) last.current = { what, key: newId() };
    const { key } = last.current;
    void run(async () => {
      const changed = await fill({
        key,
        photos: its.map(({ id, revision }) => ({ id, revision })),
        set: isPlace ? { place_id: subject.id } : {},
        ...(!isPlace && { add_people: [subject.id] }),
      });
      onDone({
        words: `${counted(changed.length, "photo")} ${changed.length === 1 ? "was" : "were"} added.`,
        undo: changed.length > 0 ? changed : null,
      });
      onClose();
    });
  };
  return (
    <Dialog title={`Which photos are of this ${what}?`} onClose={onClose}>
      <Wall many={{ picked, onPick: setPicked, isOffered }} />
      <div className="photo-chosen">
        <p role="status">
          {its.length === 0 ? "None chosen" : `${counted(its.length, "photo")} chosen`}
        </p>
        {elsewhere > 0 && (
          <p>
            {`${count(elsewhere)} of them ${elsewhere === 1 ? "has" : "have"} another place already. ${elsewhere === 1 ? "It" : "They"} will be replaced.`}
          </p>
        )}
        {(error !== null || (asked && why !== null)) && (
          <p role="alert" className="field-error">
            {error === null ? why : (meanwhile[error] ?? photoMessage(error))}
          </p>
        )}
        <div className="actions">
          <Button kind="main" busy={busy} onClick={add}>
            {its.length === 0 ? "Add" : `Add ${counted(its.length, "photo")}`}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Dialog>
  );
}
