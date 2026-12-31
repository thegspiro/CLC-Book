/** Writing captions, one photo after another, from the keyboard or with one thumb. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Choose } from "../forms/EditorFrame";
import type { Keys } from "../forms/useDraft";
import { isInWord, untilEnterIsUp } from "../held";
import { keysOf } from "../keyNames";
import { photoMessage } from "../messages";
import type { Draft } from "../photos/drafts";
import { problemsOf, tidyCaption } from "../photos/form";
import { fileOf } from "../photos/server";
import { Large } from "../photos/Large";
import { changedElsewhere, usePhotoDraft, usePhotoEditor } from "../photos/PhotoEditor";
import { DetailFields } from "../photos/PhotoForm";
import { usePhotos, usePreparing, useSavingNow } from "../photos/PhotosProvider";
import { PeoplePick } from "../photos/Picks";
import { beforeIt, firstFrom, nextAfter, peopleBefore, withoutCaption } from "../photos/run";
import { indexed, namesOf, searchPhotos } from "../photos/search";
import { StayingField, useBound, useStaying, type Staying } from "../photos/staying";
import type { Caption, Photo, Short } from "../photos/types";
import { usePhoto } from "../photos/usePhoto";
import { useTakenBack } from "../photos/useTakenBack";
import { captionWords } from "../photos/words";
import { useMe, useSession } from "../session";
import { recall, remember } from "../stored";
import { useSubjects } from "../subjects/SubjectsProvider";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useMedia } from "../useMedia";
import { count, counted } from "../writing/words";

/** Where the person was last, in this browser. */
const LAST = "photos.captions";
/** Whether the date, the place, and the credit are open. */
const MORE = "photos.captions.more";

const back = (
  <Link to="/photos" className="link link-tall source-back">
    <Icon name="right" />
    All photos
  </Link>
);

const none: Short[] = [];

/** /photos/captions */
export function Captions() {
  const { user_key } = useMe();
  const { photos: all, error, reload } = usePhotos();
  const saving = useSavingNow();
  // With what is on its way, as if it had arrived.
  const photos = useMemo(() => {
    const its = new Map(saving.map((one) => [one.photo, one]));
    return (
      all?.map((photo): Short => {
        const one = its.get(photo.id);
        if (one === undefined || one.is === "wrong") return photo;
        if (one.form === null) return { ...photo, words: photo.words || "…" };
        const { caption, people } = one.form;
        return { ...photo, words: captionWords(tidyCaption(caption)), people };
      }) ?? null
    );
  }, [all, saving]);
  const { subjects } = useSubjects();
  usePreparing();
  const [search, setSearch] = useSearchParams();
  const words = search.get("words") ?? "";
  const asked = Number(search.get("photo") ?? "");
  const isWide = useMedia("(width >= 60rem)");

  /** Those that were shown on this way, the last one at the end. */
  const [trail, setTrail] = useState<readonly number[]>([]);
  const its = useMemo(
    () =>
      photos === null || (words !== "" && subjects === null)
        ? none
        : searchPhotos(photos, words, indexed(photos, namesOf(subjects))),
    [photos, words, subjects],
  );
  const left = useMemo(() => withoutCaption(its), [its]);
  /** The one that is shown, or null at the end. The address follows, and may be behind. */
  const [here, setHere] = useState<{ at: number | null } | null>(null);
  const isKnown = photos?.some(({ id }) => id === asked) ?? false;
  const last = recall(LAST, user_key);
  const first = isKnown ? asked : firstFrom(left, typeof last === "number" ? last : null);
  const at = here === null ? first : here.at;

  const go = (to: number | null) => {
    setHere({ at: to });
    const next = new URLSearchParams(words === "" ? {} : { words });
    if (to !== null) next.set("photo", `${to}`);
    // The Back button leads out of it, and not through all of them.
    setSearch(next, { replace: true });
  };
  // Once it has its caption it is no longer among those that are left, and is to stay until asked.
  const pin = useRef(go);
  useEffect(() => {
    pin.current = go;
  });
  useEffect(() => {
    if (here === null && at !== null) pin.current(at);
  }, [here, at]);
  useEffect(() => {
    if (at === null) return;
    remember(LAST, user_key, at);
    setTrail((before) => (before.at(-1) === at ? before : [...before, at]));
  }, [at, user_key]);

  const isLoading = photos === null || (words !== "" && subjects === null);
  let page;
  if (isLoading)
    page =
      error === null ? (
        <p className="loading" role="status">
          Opening your photos
        </p>
      ) : (
        <div className="column">
          <Title>Write captions</Title>
          <Notice tone="error">
            <p>{photoMessage(error)}</p>
          </Notice>
          <div className="actions">
            <Button onClick={() => void reload()}>Try again</Button>
          </div>
        </div>
      );
  else if (at === null)
    page = (
      <Through
        {...{ left, words }}
        waiting={its.filter(({ state, removed }) => state === "waits" && !removed).length}
        onAgain={() => {
          go(left[0]?.id ?? null);
        }}
        onGo={go}
      />
    );
  else
    page = (
      <Way
        id={at}
        left={left.length}
        words={words}
        next={nextAfter(left, at)}
        previous={beforeIt(photos, left, new Set(trail), at)}
        people={peopleBefore(photos, trail, at)}
        onGo={go}
      />
    );
  const isWriting = !isLoading && at !== null;
  return (
    <Layout
      menu
      account
      // A small screen is for the photo and its words.
      {...(isWriting &&
        !isWide && {
          bar: (
            <div className="captions-bar">
              {back}
              <Left {...{ words }} left={left.length} />
            </div>
          ),
        })}
    >
      {page}
    </Layout>
  );
}

const Left = ({ left, words }: { left: number; words: string }) => (
  <p className="quiet">
    {count(left)} left{words !== "" && <span dir="auto"> with “{words}”</span>}
  </p>
);

/** When there is no next one. */
function Through(props: {
  left: Short[];
  words: string;
  waiting: number;
  onAgain: () => void;
  onGo: (to: number | null) => void;
}) {
  const { left, words, waiting, onAgain, onGo } = props;
  const isDone = left.length === 0;
  const which = words === "" ? "" : ` with “${words}”`;
  return (
    <div className="column">
      <Title>{isDone ? "Every photo has its caption" : "You are at the end"}</Title>
      <p className="lead" dir="auto">
        {isDone
          ? `There is none left${which} that waits for one.`
          : `${counted(left.length, "photo")}${which} still ${left.length === 1 ? "has" : "have"} no caption.`}
        {waiting > 0 &&
          ` ${counted(waiting, "photo")} ${waiting === 1 ? "is" : "are"} still being prepared.`}
      </p>
      <OnTheirWay onGo={onGo} />
      <div className="actions">
        {!isDone && (
          <Button kind="main" onClick={onAgain}>
            Go through {left.length === 1 ? "it" : "them"}
          </Button>
        )}
        <Link className={`button button-${isDone ? "main" : "plain"}`} to="/photos">
          All photos
        </Link>
      </div>
    </div>
  );
}

interface WayProps {
  id: number;
  left: number;
  words: string;
  next: number | null;
  previous: number | null;
  /** Those of the photo before. */
  people: number[];
  onGo: (to: number | null) => void;
}

/** What another try alone does not help. */
const settled: Record<string, string | undefined> = {
  photo_changed: "The photo was changed in another place meanwhile. Go to it, and save it again.",
  photo_removed: "The photo was removed meanwhile. Put it back on its own page first.",
};

/** What the server does not have yet, once that is worth a word. */
function OnTheirWay({ onGo }: { onGo: (to: number) => void }) {
  const { saving } = usePhotos(false);
  const all = useSavingNow();
  const wrong = all.filter(({ is }) => is === "wrong");
  const [first] = wrong;
  const isHeld = all.some(({ is }) => is === "held");
  const waiting = all.length - wrong.length;
  return (
    <>
      {first !== undefined && (
        <div className="captions-unsaved" role="alert">
          <p>
            <Icon name="attention" />
            <span>
              <strong>
                {counted(wrong.length, "caption")} {wrong.length === 1 ? "is" : "are"} not saved
              </strong>
              . {settled[first.error ?? ""] ?? photoMessage(first.error ?? "")}
            </span>
          </p>
          <div className="photo-ways">
            <Button
              onClick={() => {
                onGo(first.photo);
              }}
            >
              Go to {wrong.length === 1 ? "it" : "the first"}
            </Button>
            {wrong.some(({ error }) => settled[error ?? ""] === undefined) && (
              <Button onClick={saving.tryAgain}>Try again</Button>
            )}
          </div>
        </div>
      )}
      <p role="status" className="quiet captions-held">
        {isHeld &&
          `${counted(waiting, "caption")} ${waiting === 1 ? "is" : "are"} not saved yet. You can go on: ${waiting === 1 ? "it is" : "they are"} saved as soon as the server can be reached.`}
      </p>
    </>
  );
}

function Way(props: WayProps) {
  const { id, left, words, next, onGo } = props;
  const { photo, error, reload } = usePhoto(id);
  const { open, saving, photos } = usePhotos(false);
  const following = photos?.find((one) => one.id === next);
  const { hold } = useSession();
  const field = useStaying(id);
  const returned = useTakenBack(id);
  const onItsWay = useSavingNow().find((one) => one.photo === id);
  // The next one is here before it is asked for.
  const ahead = useRef(open);
  useEffect(() => {
    ahead.current = open;
  });
  useEffect(() => {
    if (next !== null) ahead.current(next).catch(() => undefined); // then it is read when it is its turn
  }, [next]);
  const unread = returned?.taken?.typed === null ? returned.taken.ahead : null;
  useLayoutEffect(() => {
    if (unread !== null) field.putBack(unread);
  }, [field, unread]);
  // Words for a photo that is not here yet stay with it, wherever the person goes.
  useEffect(() => {
    const hasWords = () => field.now().ahead.length > 0;
    const letGo = hold(hasWords, { asksItself: true });
    const ask = (event: BeforeUnloadEvent) => {
      if (hasWords()) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      letGo();
      window.removeEventListener("beforeunload", ask);
      if (hasWords()) saving.addAhead(field.photo, field.takeAhead(), true);
    };
  }, [field, hold, saving]);

  const goTo = (to: number | null) => {
    field.go(to, (caption, to) => {
      if (caption.length > 0) saving.addAhead(id, caption, false);
      onGo(to);
    });
  };
  const goOn = () => {
    untilEnterIsUp(); // held a moment too long, it would go on through all of them
    goTo(next);
  };
  const latest = useRef(goOn);
  useLayoutEffect(() => {
    latest.current = goOn;
  });
  // From wherever the focus is. In a field of one line Enter alone does it too.
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const isIt =
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        (event.key === "Enter" || event.key.toLowerCase() === "s");
      if (!isIt || isInWord(event)) return;
      event.preventDefault(); // or the browser would save the page as a file
      if (event.repeat || (event.target instanceof Element && event.target.closest("dialog")))
        return;
      latest.current();
    };
    document.addEventListener("keydown", press);
    return () => {
      document.removeEventListener("keydown", press);
    };
  }, []);
  let fixed: Caption | null = null;
  if (onItsWay?.isAway) fixed = onItsWay.form?.caption ?? [];
  else if (photo === null && error !== null) fixed = [];
  return (
    <div className="captions">
      <div className="captions-head">
        {back}
        <Title>Write captions</Title>
        <Left {...{ left, words }} />
      </div>
      <p role="status" className="sr-only">
        {photo !== null && `${photo.file_name}. ${count(left)} left.`}
      </p>
      <div className="captions-photo">
        {photo !== null ? (
          <Large key={id} photo={photo} />
        ) : error === null ? (
          <p className="loading">Opening it</p>
        ) : (
          <Notice tone="error">
            <p>{photoMessage(error)}</p>
            <div className="actions">
              <Button onClick={() => void reload()}>Try again</Button>
              <Button
                onClick={() => {
                  goTo(next);
                }}
              >
                Go on without it
              </Button>
            </div>
          </Notice>
        )}
      </div>
      <StayingField
        {...{ field, fixed }}
        help={`Enter saves it and goes on to the next photo. From elsewhere on this page, ${keysOf("Ctrl+Enter")} does.`}
        onEnter={() => {
          // After the field is done with the key, and before the next one comes.
          queueMicrotask(goOn);
        }}
      />
      {photo !== null && returned !== null && (
        <Details key={id} {...{ ...props, photo, reload, field, goTo, goOn }} />
      )}
      <div className="captions-news">
        <OnTheirWay onGo={goTo} />
      </div>
      {following && <img src={`/api${fileOf(following, "large")}`} alt="" hidden />}
    </div>
  );
}

interface DetailsProps extends WayProps {
  photo: Photo;
  reload: () => Promise<Photo | null>;
  field: Staying;
  /** Each with all that is in the field. */
  goTo: (to: number | null) => void;
  goOn: () => void;
}

function Details(props: DetailsProps) {
  const found = usePhotoDraft(props.photo.id, null);
  if (found === null) return null; // for a moment, in which nothing is to jump
  return (
    <Editing
      {...props}
      begun={found.draft}
      keys={found.keys}
      isElsewhere={found.elsewhere.length > 0}
    />
  );
}

/** What is typed is kept as on the page of the photo, and can be gone on with there. */
function Editing(props: DetailsProps & { begun: Draft | null; keys: Keys; isElsewhere: boolean }) {
  const { photo, field, previous, people, onGo, goTo, goOn, isElsewhere } = props;
  const { user_key } = useMe();
  const { saving } = usePhotos(false);
  const { editor, alarm, problems } = usePhotoEditor(props);
  const { form, change, submit, busy, isChanged, isKept } = editor;
  const [more, setMore] = useState(() => recall(MORE, user_key) === true);
  /** At once. It is saved while the next one is written. */
  const leave = (to: number | null) => {
    if (busy) return; // after a choice between two
    const typed = editor.now();
    // What was typed for one that is removed is kept, and listed above all photos.
    if (typed === null || photo.removed) {
      onGo(to);
      return;
    }
    if (problemsOf(typed.form).size > 0 || typed.revision !== photo.revision) {
      submit(); // which says what is wrong, or asks which is right
      return;
    }
    const { key, form, revision, at } = typed;
    saving.add(photo.id, { draft: { key, form, revision, at }, before: photo });
    onGo(to);
  };
  useBound(field, {
    ...{ value: form.caption, error: problems.get("caption") ?? null },
    onChange: (caption) => {
      change({ ...(editor.now()?.form ?? form), caption });
    },
    onGo: leave,
  });
  // A press leaves the cursor, and the keys of a phone, where they are.
  const stays = {
    onMouseDown: (event: { preventDefault: () => void }) => {
      event.preventDefault();
    },
  };
  return (
    <>
      <div
        className="captions-details"
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.ctrlKey || event.metaKey) return;
          if (isInWord(event.nativeEvent) || !(event.target instanceof HTMLInputElement)) return;
          if (event.target.closest("dialog") !== null) return;
          event.preventDefault();
          goOn();
        }}
      >
        <PeoplePick
          people={form.people}
          before={people}
          error={problems.get("people") ?? null}
          onChange={(people) => {
            change({ ...form, people });
          }}
        />
        <button
          type="button"
          className="below-open"
          aria-expanded={more}
          onClick={() => {
            setMore(!more);
            remember(MORE, user_key, more ? null : true);
          }}
        >
          Date, place, and credit
          <Icon name={more ? "down" : "right"} />
        </button>
        {more && <DetailFields {...{ form, problems }} onChange={change} />}
        <Link className="link link-tall" to={`/photos/${photo.id}`}>
          Open the page of this photo
        </Link>
      </div>
      <div className="captions-go">
        {alarm !== null && (
          <p role={editor.error === null ? "status" : "alert"} className="source-save-bar-words">
            <Icon name="attention" />
            <span>{alarm}</span>
          </p>
        )}
        {alarm === null && editor.said !== null && editor.bringBack !== null && (
          <p role="status">
            {editor.said}{" "}
            <button type="button" className="link-button" onClick={editor.bringBack}>
              Bring mine back
            </button>
          </p>
        )}
        {photo.removed && (
          <p>
            This photo was removed.
            {isChanged && " What you typed is kept, and is listed above all photos."}
          </p>
        )}
        {isElsewhere && (
          <p className="quiet">Another window has changes to this one that are not saved yet.</p>
        )}
        {!isKept && (
          <p className="quiet">This browser cannot keep what you type, so save before you leave.</p>
        )}
        <div className="captions-buttons">
          {previous !== null && (
            <Button
              {...stays}
              busy={busy}
              onClick={() => {
                goTo(previous);
              }}
            >
              Previous
            </Button>
          )}
          <Button kind="main" busy={busy} {...stays} onClick={goOn}>
            {isChanged && !photo.removed
              ? "Save and next"
              : photo.caption.length === 0 && !photo.removed
                ? "Skip this one"
                : "Next"}
            <kbd aria-hidden="true">Enter</kbd>
          </Button>
        </div>
      </div>
      {editor.choice !== null && <Choose title={changedElsewhere} {...editor.choice} />}
    </>
  );
}
