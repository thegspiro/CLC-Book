/** The pictures of a Word file that is in the book: which there are, and into the text with them. */

import { useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useAction } from "../action";
import { OpenPieces } from "../mentions/OpenPieces";
import type { OpenPiece } from "../mentions/types";
import { photoMessage } from "../messages";
import { Picture } from "../photos/Picture";
import { usePhotos, usePreparing } from "../photos/PhotosProvider";
import type { Short } from "../photos/types";
import { useMe } from "../session";
import { useReading } from "../subjects/useReading";
import { Button } from "../ui/Button";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import * as changes from "../writing/changes";
import { useOutline } from "../writing/outline";
import { titled } from "../writing/tree";
import { namesOf, WaitingWords } from "../writing/UnsentWords";
import { count, counted } from "../writing/words";
import { importServer, pictureAddress } from "./server";
import {
  canGo,
  chapterOf,
  intoLibrary,
  isSharp,
  nameOf,
  whyWords,
  type WordPhoto,
  type WordPhotos,
} from "./wordPhotos";

/** With more pictures than these, the button is also above them. */
const MANY = 8;

/** /photos/from-word, and with ?of=7 for another file than the newest */
export function ToPhotos() {
  const { user_key } = useMe();
  const [server] = useState(() => importServer(user_key));
  const [given, setGiven] = useSearchParams();
  const of = Number(given.get("of"));
  const id = useId();
  const { data, hasFailed, again, put } = useReading(async () => {
    const files = await server.inTheBook();
    const file = files.find((one) => one.id === of) ?? files[0];
    return { of, files, file, all: file === undefined ? null : await server.photos(file.id) };
  }, `${of}`);
  // What was read of the file before is not of this one.
  const now = data?.of === of ? data : null;
  const all = now?.all ?? null;
  return (
    <Layout menu account>
      <div className="import-overview index-marks word-photos">
        <WaitingWords />
        <Link to="/photos" className="link link-tall source-back">
          <Icon name="right" />
          All photos
        </Link>
        <Title>Pictures from Word</Title>
        {data !== null && data.files.length > 1 && (
          <div className="field">
            <label htmlFor={id}>Word file</label>
            <span className="source-select">
              <select
                id={id}
                value={now?.file?.id ?? of}
                onChange={(event) => {
                  setGiven({ of: event.target.value }, { replace: true });
                }}
              >
                {data.files.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.file_name}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </span>
          </div>
        )}
        {hasFailed && (
          <>
            <Notice tone="error">
              <p>The pictures could not be read just now.</p>
            </Notice>
            <div className="actions">
              <Button onClick={again}>Try again</Button>
            </div>
          </>
        )}
        {now === null ? (
          !hasFailed && (
            <p className="loading" role="status">
              Looking for the pictures
            </p>
          )
        ) : all === null ? (
          <p>
            No Word file is in the book, so there are no pictures to look at. If you bring one in,
            its pictures are shown here.
          </p>
        ) : all.pictures.length === 0 ? (
          <p dir="auto">There is no picture in “{all.file_name}”.</p>
        ) : (
          <Pictures
            key={all.id}
            all={all}
            onLook={again}
            onChanged={() =>
              // If it fails, it is read again when the person is back at the page.
              server.photos(all.id).then(
                (read) => {
                  put({ ...now, all: read });
                  return read;
                },
                () => null,
              )
            }
            onTake={(numbers, onDone) => intoLibrary(server, all.id, numbers, onDone)}
          />
        )}
      </div>
    </Layout>
  );
}

interface Props {
  all: WordPhotos;
  /** To read them again. */
  onLook: () => void;
  /** Answers with them as they are now, or with null if they cannot be read. */
  onChanged: () => Promise<WordPhotos | null>;
  onTake: (numbers: number[], onDone: (done: number) => void) => Promise<Set<number>>;
}

interface News {
  words: string;
  /** What Undo takes back, and the numbers of those that this puts out of the text. */
  step: changes.Step | null;
  put?: number[];
  /** Whether this says why it may be better not to. */
  isWarning?: boolean;
}

function Pictures({ all, onLook, onChanged, onTake }: Props) {
  const { change, error: failure, uncertain, reload, clearError } = useOutline();
  const { photos, reload: readPhotos } = usePhotos();
  usePreparing();
  const { busy, error, run, clear } = useAction();
  /** What somebody has ticked or unticked. */
  const [ticks, setTicks] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [step, setStep] = useState("");
  const [taken, setTaken] = useState(0);
  const [news, setNews] = useState<News | null>(null);
  const [isNothing, setNothing] = useState(false);
  const [onlySmall, setOnlySmall] = useState(false);
  const line = useRef<HTMLHeadingElement>(null);

  const pictures = all.pictures.map((one) => {
    // Once it is prepared, the library knows more of it, and which file it has now.
    const photo = photos?.find(({ id }) => id === one.photo_id) ?? null;
    const { width, height } = photo?.width ? photo : one;
    return { ...one, photo, width, height };
  });
  const isOn = (one: WordPhoto) => ticks.get(one.n) ?? !one.was_taken_out;
  const small = pictures.filter((one) => isSharp(one) === false);
  const shown = onlySmall ? small : pictures;
  const open = pictures.filter(canGo);
  const chosen = open.filter(isOn);
  const isForText = open.length === 0 || open.some(({ why }) => why === null);
  const there = pictures.filter(({ is_there }) => is_there).length;

  const start = () => {
    setNothing(chosen.length === 0);
    if (chosen.length === 0) return;
    setNews(null);
    setTaken(0);
    clearError();
    void run(async () => {
      const say = (done: number) => {
        setTaken(done);
        setStep(`Putting them in the library: ${count(done)} of ${count(chosen.length)}`);
      };
      say(0);
      try {
        const without = await onTake(
          chosen.map(({ n }) => n),
          say,
        );
        const inLibrary = chosen.filter(({ n }) => !without.has(n));
        const numbers = inLibrary.filter(({ why }) => why === null).map(({ n }) => n);
        let done: changes.PutIn = { put: [], open: [], without: [] };
        let newest: changes.Step | null = null;
        if (numbers.length > 0) {
          setStep("Putting them in the text");
          let answer = null as changes.PutIn | null;
          const outcome = await change(
            changes.putPhotos(all.id, numbers, (one) => {
              answer = one;
            }),
          );
          if (outcome === null) return; // the outline says why
          // The answer was lost, and the outline tells that it was done.
          done = answer ?? { put: numbers, open: [], without: [] };
          if (done.put.length > 0) newest = outcome.after.can_undo;
        }
        const placeless = new Set(done.without);
        setNews({
          words: doneWords({
            put: done.put.length,
            open: chosen.filter(({ n }) => done.open.includes(n)),
            only: inLibrary.filter(({ n, why }) => why !== null || placeless.has(n)),
            without: chosen.filter(({ n }) => without.has(n)),
          }),
          step: newest?.code === "photos" ? newest : null,
          put: done.put,
        });
        setTicks(new Map());
      } finally {
        await Promise.all([onChanged(), readPhotos()]);
        line.current?.focus();
      }
    });
  };
  const undo = (step: changes.Step, before: News) => {
    void run(async () => {
      const now = before.isWarning ? null : await onChanged();
      const its = now?.pictures.filter(({ n }) => before.put?.includes(n)) ?? [];
      const open = now?.open_with_photos.filter(
        ({ id, mine }) => mine && its.some(({ piece }) => piece?.id === id),
      );
      if (open !== undefined && open.length > 0) {
        setNews({ ...before, words: openWords(open), isWarning: true });
        return;
      }
      setNews(null);
      setStep("Taking them out of the text");
      const outcome = await change(changes.undo(step));
      if (outcome !== null) {
        const left = changes.leftBehind(outcome.after) ?? "The photos are out of the text again.";
        setNews({ words: `${left} All of them stay in the library.`, step: null });
      }
      await onChanged();
      line.current?.focus();
    });
  };

  const go = (
    <div className="actions">
      <Button kind="main" busy={busy} onClick={start}>
        {isForText ? "Put them in the library and in the text" : "Put them in the library"}
      </Button>
      {isNothing && chosen.length === 0 && (
        <p role="alert" className="field-error">
          Choose at least one picture first.
        </p>
      )}
    </div>
  );
  const failed =
    error === null
      ? failure
      : `${photoMessage(error)}${taken > 0 ? ` ${count(taken)} are in the library already.` : ""} The text is as it was. Press the button again, and it goes on from there.`;
  return (
    <>
      <p dir="auto">
        In “{all.file_name}” there {pictures.length === 1 ? "is" : "are"}{" "}
        {counted(pictures.length, "picture")}. Here you can make a photo of each and put it where it
        stood in Word. No word of the book changes, and you can undo it.
      </p>
      {small.length > 0 && (
        <Notice tone="attention">
          <p>
            {`${count(small.length)} of them ${small.length === 1 ? "is" : "are"} too small to print well. Put ${small.length === 1 ? "it" : "them"} in all the same. If you find a sharper scan later, open the photo’s page and choose Use another file for this photo. It then changes everywhere at once.`}
          </p>
        </Notice>
      )}
      <OpenPieces open={all.open} onLook={onLook} photos />
      <section className="import-part">
        <h2 ref={line} tabIndex={-1} className="import-count">
          {open.length === 0
            ? "Nothing is left to put in."
            : `${count(chosen.length)} of ${counted(open.length, "picture")} chosen to put in.`}
          {there > 0 && ` ${count(there)} ${there === 1 ? "is" : "are"} in the text.`}
        </h2>
        <p role="status" className="quiet">
          {busy && step}
        </p>
        {small.length > 0 && small.length < pictures.length && (
          <label className="tick">
            <input
              type="checkbox"
              checked={onlySmall}
              onChange={(event) => {
                setOnlySmall(event.target.checked);
              }}
            />
            Show only those that are too small
          </label>
        )}
        {open.length > MANY && go}
        <ul className="import-list">
          {shown.map((one) => (
            <Row
              key={one.n}
              one={one}
              photo={one.photo}
              importId={all.id}
              isOn={canGo(one) ? isOn(one) : null}
              isBusy={busy}
              onTick={(on) => {
                setNothing(false);
                setTicks(new Map(ticks).set(one.n, on));
              }}
            />
          ))}
        </ul>
        {open.length > 0 && go}
      </section>
      <Float error={failed} news={news?.words ?? null}>
        <div className="actions">
          {error === null && failure !== null && uncertain && (
            <Button onClick={() => void reload().then(onChanged)}>Look again</Button>
          )}
          {failed === null && news !== null && news.step !== null && (
            <Button
              busy={busy}
              onClick={() => {
                if (news.step !== null) undo(news.step, news);
              }}
            >
              {news.isWarning ? "Undo all the same" : "Undo"}
            </Button>
          )}
          <Button
            onClick={() => {
              clear();
              if (failure !== null) clearError();
              setNews(null);
            }}
          >
            Close
          </Button>
        </div>
      </Float>
    </>
  );
}

function openWords(open: OpenPiece[]): string {
  const [names, it] = [namesOf(open.map(({ title }) => title)), open.length === 1 ? "it" : "them"];
  return `You have ${names} open for writing in another window or on another device. Close ${it} there before you take the photos out. What is typed there after that goes to the earlier versions, and not into the text.`;
}

/** A caption can be as long as a paragraph, and this stands over the page. */
const shortened = (name: string) => (name.length > 60 ? `${name.slice(0, 58).trimEnd()}…` : name);

function doneWords(done: {
  put: number;
  open: WordPhoto[];
  only: WordPhoto[];
  without: WordPhoto[];
}): string {
  const { put, open, only, without } = done;
  const names = (all: WordPhoto[]) => namesOf(all.map((one) => shortened(nameOf(one))));
  const said = [];
  if (put > 0)
    said.push(
      put === 1
        ? "1 photo is in the text now, where it stood in Word."
        : `${count(put)} photos are in the text now, each where it stood in Word.`,
    );
  if (open.length > 0) {
    const titles = open.map(({ piece, was_in }) => titled(piece?.title ?? was_in));
    const isOne = new Set(titles).size === 1;
    said.push(
      `${counted(open.length, "photo")} ${open.length === 1 ? "waits" : "wait"}, because ${open.length === 1 ? "its" : "their"} ${isOne ? "chapter is" : "chapters are"} open for writing: ${namesOf(titles)}. Close ${isOne ? "it" : "them"} there, then press the button again.`,
    );
  }
  if (only.length > 0)
    said.push(
      `${counted(only.length, "photo")} ${only.length === 1 ? "is" : "are"} in the library only, because no place was found for ${only.length === 1 ? "it" : "them"} in the text: ${names(only)}.`,
    );
  if (without.length > 0)
    said.push(
      `${counted(without.length, "picture")} could not go into the library: ${names(without)}.`,
    );
  return said.length === 0 ? "They were in the text already." : said.join(" ");
}

function Row(props: {
  one: WordPhoto;
  photo: Short | null;
  importId: number;
  /** Null if there is nothing to choose. */
  isOn: boolean | null;
  isBusy: boolean;
  onTick: (on: boolean) => void;
}) {
  const { one, photo, importId, isOn, isBusy, onTick } = props;
  const [isBroken, setBroken] = useState(false);
  const { caption, credit, piece, photo_id, before, after } = one;
  const sharp = isSharp(one);
  const why = whyWords(one);
  return (
    <li className="import-row">
      <div className="import-picture">
        <div className="import-picture-frame">
          {photo !== null && photo.state === "ready" ? (
            <Picture photo={photo} size="small" alt={nameOf(one)} lazy />
          ) : one.can_be_shown && !isBroken ? (
            <img
              src={pictureAddress(importId, one.n)}
              alt={nameOf(one)}
              loading="lazy"
              onError={() => {
                setBroken(true);
              }}
            />
          ) : (
            <p className="quiet">
              {isBroken
                ? "This picture could not be loaded."
                : "A browser cannot show this kind of picture."}
            </p>
          )}
        </div>
        <div className="import-picture-about">
          <h3 dir="auto" className={caption === "" ? "quiet" : undefined}>
            {nameOf(one)}
          </h3>
          {credit !== "" && <p dir="auto">{credit}</p>}
          <p className={sharp === false ? "import-attention" : "quiet"}>
            {sharp === null
              ? "Nobody knows yet whether it is sharp"
              : sharp
                ? "Sharp enough to print"
                : "Too small to print well"}
          </p>
          <p dir="auto">
            {one.is_there ? "In the text of " : "In "}
            {piece === null ? (
              `“${titled(one.was_in)}” in Word`
            ) : (
              <Link className="link link-tall" to={`/write/${piece.id}`}>
                {chapterOf(piece)}
              </Link>
            )}
          </p>
          {(before !== "" || after !== "") && (
            <p className="quiet" dir="auto">
              {before !== "" ? `After “${before}”` : `Before “${after}”`}
            </p>
          )}
          {one.is_cropped && (
            <p className="quiet">Word showed only a part of it. The photo is the whole picture.</p>
          )}
          {why !== null && <p dir="auto">{why}</p>}
          {photo_id !== null && (
            <Link className="link link-tall" to={`/photos/${photo_id}`}>
              {sharp === false
                ? "Give it a sharper file on the photo’s page"
                : "Open the photo’s page"}
              <span className="sr-only">: {nameOf(one)}</span>
            </Link>
          )}
          {isOn !== null && (
            <label className="tick">
              <input
                type="checkbox"
                checked={isOn}
                disabled={isBusy}
                onChange={(event) => {
                  onTick(event.target.checked);
                }}
              />
              <span>
                {one.why === null ? "Put it in" : "Put it in the library"}
                <span className="sr-only">: {nameOf(one)}</span>
              </span>
            </label>
          )}
        </div>
      </div>
    </li>
  );
}
