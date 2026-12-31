import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useAction } from "../action";
import { useDraftInAddress } from "../forms/useDrafts";
import { photoMessage } from "../messages";
import { photoDrafts, type Draft } from "../photos/drafts";
import { differences, emptyForm, contentOf } from "../photos/form";
import { InTheBook } from "../photos/InTheBook";
import { Large } from "../photos/Large";
import { OtherFiles } from "../photos/OtherFile";
import { PhotoEditor } from "../photos/PhotoEditor";
import { usePhotos, usePreparing } from "../photos/PhotosProvider";
import { useNames } from "../photos/Picks";
import { fileOf } from "../photos/server";
import type { Photo } from "../photos/types";
import { usePhoto } from "../photos/usePhoto";
import { Versions } from "../photos/Versions";
import { canTryAgain, captionWords } from "../photos/words";
import { useMe } from "../session";
import { useSubjects } from "../subjects/SubjectsProvider";
import { Button } from "../ui/Button";
import { Download } from "../ui/Download";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { count } from "../writing/words";
import { NotFound } from "./NotFound";

const back = (
  <Link to="/photos" className="link link-tall source-back">
    <Icon name="right" />
    All photos
  </Link>
);

const draftsFor = (id: number, user: string) =>
  photoDrafts.draftsOf(user).filter(({ photo }) => photo === id);

/** /photos/:photoId */
export function PhotoPage() {
  const { photoId = "" } = useParams();
  const { user_key } = useMe();
  // Here and not for each photo, or the way to the next one would read all of them again.
  usePhotos();
  useSubjects(); // for the names
  const id = Number(photoId);
  if (!/^[1-9]\d{0,15}$/.test(photoId)) return <NotFound />;
  // Another photo has another form.
  return <Opened key={id} id={id} user={user_key} />;
}

function Opened({ id, user }: { id: number; user: string }) {
  const { photo, error, reload } = usePhoto(id);
  usePreparing();
  if (error === "not_found") {
    const drafts = draftsFor(id, user);
    return drafts.length > 0 ? <Gone {...{ drafts, user }} /> : <NotFound />;
  }
  return (
    <Layout menu account>
      <div className="source photo">
        {photo !== null ? (
          <One {...{ photo, reload, user, outdated: error }} />
        ) : error === null ? (
          <p className="loading" role="status">
            Opening it
          </p>
        ) : (
          <>
            {back}
            <Title>Photos</Title>
            <Notice tone="error">
              <p>{photoMessage(error)}</p>
            </Notice>
            <div className="actions">
              <Button onClick={() => void reload()}>Try again</Button>
            </div>
          </>
        )}
      </div>
    </Layout>
  );
}

const TITLE_LENGTH = 90;
/** The beginning of its caption, or else the name of its file. */
function titleOf({ caption, file_name }: Photo): string {
  const words = captionWords(caption).trim();
  if (words === "") return file_name;
  if (words.length <= TITLE_LENGTH) return words;
  return `${words.slice(0, TITLE_LENGTH).replace(/\s+\S*$/, "")} …`;
}

function One(props: {
  photo: Photo;
  reload: () => Promise<Photo | null>;
  /** Why it could not be read again, if it could not. */
  outdated: string | null;
  user: string;
}) {
  const { photo, reload, outdated, user } = props;
  const { remove, putBack, tryAgain, tell } = usePhotos(false);
  const { busy, error, run } = useAction();
  const navigate = useNavigate();
  const { draft, onDraft } = useDraftInAddress();
  const { id, removed, file_name, width, height, state, problem } = photo;
  // What was typed for one that someone else has removed meanwhile is still shown.
  const [hasWords, setHasWords] = useState(() => draftsFor(id, user).length > 0);
  const takeOut = () =>
    run(async () => {
      await remove(id);
      tell({ words: "The photo was removed.", undo: id });
      void navigate("/photos");
    });
  const again = canTryAgain(photo) && !removed && (
    <Button
      busy={busy}
      onClick={() =>
        void run(async () => {
          await tryAgain(id);
        })
      }
    >
      Try again
    </Button>
  );
  const picture = <Large photo={photo} />;
  return (
    <>
      <div className="source-head">
        {back}
        <div className="photo-ways">
          <Neighbours id={id} />
          {!removed && (
            <Button busy={busy} onClick={() => void takeOut()}>
              Remove
            </Button>
          )}
        </div>
      </div>
      <Title about={`${id}`}>{titleOf(photo)}</Title>
      {removed && (
        <Notice tone="attention">
          <p>This photo was removed, so it is no longer among the others. It is kept.</p>
          <Button
            busy={busy}
            onClick={() =>
              void run(async () => {
                await putBack(id);
              })
            }
          >
            Put back
          </Button>
        </Notice>
      )}
      {state === "faulty" && (
        <Notice tone="attention">
          <p>{photoMessage(problem ?? "photo_damaged")}</p>
          {again}
        </Notice>
      )}
      {state === "waits" && problem !== null && (
        <Notice tone="attention">
          <p>
            {problem === "photo_unreadable" || problem === "no_room"
              ? photoMessage(problem)
              : "The server could not prepare this photo yet, perhaps because it had too much else to do. It is tried again by itself. The original is safe."}
          </p>
          {again}
        </Notice>
      )}
      {outdated !== null && (
        <Notice tone="attention">
          <p>This page may be out of date. {photoMessage(outdated)}</p>
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>{photoMessage(error)}</p>
        </Notice>
      )}
      {removed && !hasWords ? (
        <>
          {picture}
          <InTheBook photo={photo} />
        </>
      ) : (
        <PhotoEditor
          {...{ photo, reload, picture, draft }}
          onDraft={(key) => {
            if (key !== null) setHasWords(true);
            onDraft(key);
          }}
        >
          {(isChanged) => (
            <>
              <InTheBook photo={photo} />
              <section className="source-cited" aria-labelledby="file-title">
                <h2 id="file-title">The file</h2>
                <p>
                  <span dir="auto">{file_name}</span>
                  {width !== null && height !== null && (
                    <span className="quiet">
                      {count(width)} by {count(height)} pixels
                    </span>
                  )}
                </p>
                <div className="actions">
                  <Download path={fileOf(photo, "original")} message={photoMessage}>
                    Download the original
                  </Download>
                </div>
                {!removed && <OtherFiles photo={photo} />}
              </section>
              {!removed && <Versions {...{ photo, isChanged, reload }} />}
            </>
          )}
        </PhotoEditor>
      )}
    </>
  );
}

/** The way to the ones beside it, among those that the wall showed last. */
function Neighbours({ id }: { id: number }) {
  const { photos, onWall } = usePhotos(false);
  const there = new Set(photos?.filter(({ removed }) => !removed).map((one) => one.id));
  const all = (onWall.current ?? [...there]).filter((one) => there.has(one));
  // The newest are first, also if this one is not among them any more.
  const before = all.findLast((one) => one > id);
  const after = all.find((one) => one < id);
  return (
    <nav aria-label="Photos beside it" className="photo-ways">
      {before !== undefined && (
        <Link className="button button-plain" to={`/photos/${before}`}>
          Previous
        </Link>
      )}
      {after !== undefined && (
        <Link className="button button-plain" to={`/photos/${after}`}>
          Next
        </Link>
      )}
    </nav>
  );
}

/**
 * No photo has this number any more, as after an older backup was put back. What someone has typed
 * for it is then all that there is of it, and can be copied.
 */
function Gone({ drafts, user }: { drafts: Draft[]; user: string }) {
  const navigate = useNavigate();
  useSubjects();
  const nameOf = useNames();
  return (
    <Layout menu account>
      <div className="source">
        {back}
        <Title>This photo is no longer there</Title>
        <Notice tone="attention">
          <p>
            It is not in the library, nor among those that were removed. What you typed for it is
            still here. If you add the photo again, you can copy it from here first.
          </p>
        </Notice>
        {drafts.map(({ key, form }) => (
          <dl key={key} className="source-facts">
            {differences(contentOf(form, null), contentOf(emptyForm(), null), nameOf).map(
              ({ label, one }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd dir="auto">{one}</dd>
                </div>
              ),
            )}
          </dl>
        ))}
        <div className="actions">
          <Button
            onClick={() => {
              for (const { key } of drafts) photoDrafts.dropDraft(user, key);
              void navigate("/photos");
            }}
          >
            Throw away what I typed
          </Button>
        </div>
      </div>
    </Layout>
  );
}
