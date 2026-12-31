/** The photos of the library, to look for one, and to open or choose it. */

import {
  memo,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { useReading } from "../subjects/useReading";
import { useSubjects } from "../subjects/SubjectsProvider";
import { Button, ButtonLink } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { count, counted } from "../writing/words";
import { Picture } from "./Picture";
import { notNarrowed, usePhotos, usePreparing, type Narrowed } from "./PhotosProvider";
import {
  filtered,
  filterLabels,
  filters,
  indexed,
  namesOf,
  searchPhotos,
  type Filter,
} from "./search";
import { FolderLine, FromFolder, useFolder } from "./FromFolder";
import { Picking } from "./Picking";
import { toCaptions, withoutCaption } from "./run";
import { AddPhotos, DropPhotos, Sending, WithChooser } from "./Sending";
import { between, placeAfter } from "./tiles";
import type { Short } from "./types";
import { hasCaption } from "./words";

const none: Short[] = [];

interface Many {
  picked: ReadonlySet<number>;
  onPick: (picked: ReadonlySet<number>) => void;
  isOffered: (photo: Short) => boolean;
}

interface Props {
  /**
   * In a dialog: pressing a photo chooses it, and does not open it. Then what the page of the
   * library was narrowed to stays as it is, and those that cannot be shown are left out.
   */
  onChoose?: (photo: Short) => void;
  /** Of these only, one can be chosen. */
  isOffered?: (photo: Short) => boolean;
  /** In a dialog too: several can be chosen, of those that are offered. */
  many?: Many;
  /** Before the button to add photos, in the same line. */
  head?: ReactNode;
  /** Before the search. */
  children?: ReactNode;
}

/** Goes straight into a dialog, which is then as wide as it needs. */
export function Wall(props: Props) {
  const all = (
    <WithChooser>
      <Library {...props} />
    </WithChooser>
  );
  const isChoosing = props.onChoose !== undefined || props.many !== undefined;
  return isChoosing ? <div className="photo-chooser">{all}</div> : all;
}

function Library({ onChoose, many, head, children, ...props }: Props) {
  const isChoosing = onChoose !== undefined || many !== undefined;
  const shared = usePhotos();
  const { photos, error, reload, server } = shared;
  const { subjects } = useSubjects();
  const { data: used } = useReading(server.used);
  usePreparing();
  const own = useState(notNarrowed);
  const [narrowed, narrow] = isChoosing ? own : [shared.narrowed, shared.narrow];
  const id = useId();

  const isOffered = many?.isOffered ?? props.isOffered;
  const all = useMemo(
    () =>
      (isChoosing
        ? photos?.filter((one) => one.state !== "faulty" && isOffered?.(one) !== false)
        : photos) ?? none,
    [photos, isChoosing, isOffered],
  );
  const index = useMemo(() => indexed(all, namesOf(subjects)), [all, subjects]);
  const words = useDeferredValue(narrowed.words);
  const { filter } = narrowed;
  const found = useMemo(
    () => searchPhotos(filtered(all, filter, used), words, index),
    [all, filter, used, words, index],
  );
  const counts = useMemo(
    () => new Map(filters.map((one) => [one, filtered(all, one, used).length])),
    [all, used],
  );

  /** Those that are chosen to be filled in. Null while photos are opened, and not chosen. */
  const [picked, setPicked] = useState<ReadonlySet<number> | null>(null);
  const select = useRef<HTMLButtonElement>(null);
  const isPicking = picked !== null;
  const wasPicking = useRef(isPicking);
  useEffect(() => {
    // The button that was pressed is gone.
    if (wasPicking.current && !isPicking) select.current?.focus();
    if (!wasPicking.current && isPicking)
      document
        .querySelector<HTMLElement>('.photo-wall [tabindex="0"]')
        ?.focus({ preventScroll: true });
    wasPicking.current = isPicking;
  }, [isPicking]);

  const isAdmin = useMe().role === "admin" && !isChoosing;
  const folder = useFolder(isAdmin);
  const fromFolder = isAdmin && <FromFolder folder={folder} />;

  const { onWall } = shared;
  useEffect(() => {
    if (!isChoosing && photos !== null) onWall.current = found.map(({ id }) => id);
  }, [isChoosing, photos, found, onWall]);

  if (photos === null)
    return (
      <>
        {head}
        {error === null ? (
          <p className="loading" role="status">
            Opening your photos
          </p>
        ) : (
          <>
            <Notice tone="error">
              <p>{messageFor(error)}</p>
            </Notice>
            <div className="actions">
              <Button onClick={() => void reload()}>Try again</Button>
            </div>
          </>
        )}
      </>
    );

  const listed = counts.get("all") ?? 0;
  /** Those of the same words, whatever else is shown. */
  const left = withoutCaption(searchPhotos(all, words, index)).length;
  const isEmpty = listed === 0 && counts.get("removed") === 0;
  const offered = filters.filter(
    (one) =>
      one === "all" ||
      one === filter ||
      // Only what it can help to look for.
      (one === "removed" && isChoosing ? false : (counts.get(one) ?? 0) > 0),
  );
  const change = (to: Partial<Narrowed>) => {
    narrow({ ...narrowed, ...to });
  };
  return (
    <>
      <div className="sources-head">
        {head}
        {!isEmpty && (
          <div className="photo-ways">
            <AddPhotos />
            {fromFolder}
            {!isChoosing && !isPicking && left > 0 && (
              <ButtonLink kind="main" to={toCaptions(narrowed.words)}>
                Write captions
              </ButtonLink>
            )}
          </div>
        )}
      </div>
      <DropPhotos />
      {error !== null && (
        <Notice tone="attention">
          <p>These may be out of date. {messageFor(error)}</p>
        </Notice>
      )}
      <Sending />
      <FolderLine folder={folder} />
      {children}
      {isEmpty ? (
        <div className="first-chapter">
          <p className="lead">
            This is the place for the photos of your book. Add all of them at once, and write a
            caption under each when you have the time. Your originals are kept exactly as they are.
          </p>
          <div className="actions">
            <AddPhotos kind="main" />
            {fromFolder}
          </div>
          <p className="quiet">You can also drag them, or a whole folder, onto this page.</p>
        </div>
      ) : (
        <>
          <div className="source-narrow" role="search">
            <div className="field">
              <label htmlFor={`${id}-words`}>Find a photo</label>
              <input
                id={`${id}-words`}
                type="search"
                autoComplete="off"
                spellCheck={false}
                dir="auto"
                aria-describedby={`${id}-words-help`}
                data-focus={isChoosing ? "" : undefined}
                value={narrowed.words}
                onChange={(event) => {
                  change({ words: event.target.value });
                }}
              />
              <p id={`${id}-words-help`} className="quiet">
                Words from its caption or credit, a year, a person, a place, or the name of its file
              </p>
            </div>
            <div className="field">
              <label htmlFor={`${id}-filter`}>Show</label>
              <span className="source-select">
                <select
                  id={`${id}-filter`}
                  value={filter}
                  onChange={(event) => {
                    change({ filter: event.target.value as Filter });
                  }}
                >
                  {offered.map((one) => (
                    <option key={one} value={one}>
                      {`${filterLabels[one]} (${count(counts.get(one) ?? 0)})`}
                    </option>
                  ))}
                </select>
                <Icon name="down" />
              </span>
            </div>
          </div>
          <div className="photo-count">
            <p className="sources-count" role="status">
              {found.length < listed && filter !== "removed" && `${count(found.length)} of `}
              {counted(filter === "removed" ? found.length : listed, "photo")}
              {filter === "removed" && " removed, but kept"}
            </p>
            {!isChoosing && !isPicking && filter !== "removed" && found.length > 0 && (
              <button
                ref={select}
                type="button"
                className="tool"
                onClick={() => {
                  setPicked(new Set());
                }}
              >
                Select
              </button>
            )}
          </div>
          {found.length === 0 ? (
            <div className="source-none-found">
              <p>
                {words.trim() === ""
                  ? "There is no such photo just now."
                  : "No photo has all of these words."}
              </p>
              <Button
                onClick={() => {
                  narrow(notNarrowed);
                  document.getElementById(`${id}-words`)?.focus();
                }}
              >
                Show all
              </Button>
            </div>
          ) : (
            <Tiles
              photos={found}
              {...(onChoose && { onChoose })}
              {...(many && { picked: many.picked, onPick: many.onPick, isApart: true })}
              {...(isPicking && filter !== "removed" && { picked, onPick: setPicked })}
            />
          )}
          {isPicking && (
            <Picking
              {...{ picked, photos: all }}
              shown={filter === "removed" ? none : found}
              onPick={setPicked}
              onDone={() => {
                setPicked(null);
              }}
            />
          )}
        </>
      )}
    </>
  );
}

/** Drawn at once. The rest follows a moment later, so that a phone shows the first ones soon. */
const FIRST = 60;

interface TilesProps {
  photos: Short[];
  onChoose?: (photo: Short) => void;
  /** Those that are chosen, while many can be. */
  picked?: ReadonlySet<number>;
  onPick?: (picked: ReadonlySet<number>) => void;
  /** Over a page that may show the same ones. */
  isApart?: boolean;
}

export function Tiles({ photos, onChoose, picked, onPick, isApart }: TilesProps) {
  const navigate = useNavigate();
  const list = useRef<HTMLUListElement>(null);
  /** The one that Tab leads to. */
  const [at, setAt] = useState<number | null>(null);
  const most = useDeferredValue(Infinity, FIRST);
  const shown = useMemo(() => photos.slice(0, most), [photos, most]);
  /** From which one a range goes. */
  const last = useRef<number | null>(null);
  const stop = shown.find(({ id }) => id === at)?.id ?? shown[0]?.id;

  const photoOf = (event: { target: EventTarget }) => {
    const tile = (event.target as Element).closest<HTMLElement>("[data-photo]");
    return photos.find(({ id }) => `${id}` === tile?.dataset.photo);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const photo = photoOf(event);
    if (photo === undefined || list.current === null || event.ctrlKey || event.metaKey) return;
    if (event.altKey) return; // Back and forward, in most browsers
    const columns = getComputedStyle(list.current).gridTemplateColumns.split(" ").length;
    const to = placeAfter(event.key, shown.indexOf(photo), shown.length, columns);
    const next = to === null ? undefined : shown[to];
    if (next === undefined) return;
    event.preventDefault();
    list.current.querySelector<HTMLElement>(`[data-photo="${next.id}"]`)?.focus();
  };
  const onClick = (event: MouseEvent) => {
    const photo = photoOf(event);
    if (photo === undefined) return;
    if (picked !== undefined) {
      const { id } = photo;
      const isOn = !picked.has(id);
      const from = event.shiftKey ? last.current : null;
      const those =
        from === null
          ? [id]
          : between(
              photos.map((one) => one.id),
              from,
              id,
            );
      const next = new Set(picked);
      for (const one of those)
        if (isOn) next.add(one);
        else next.delete(one);
      last.current = id;
      onPick?.(next);
    } else if (onChoose !== undefined) onChoose(photo);
    else if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      void navigate(`/photos/${photo.id}`);
    }
  };
  return (
    <ul
      ref={list}
      className="photo-wall"
      aria-label="Photos. The arrow keys move over them."
      onKeyDown={onKeyDown}
      onClick={onClick}
      onFocus={(event) => {
        setAt(photoOf(event)?.id ?? null);
      }}
    >
      {shown.map((photo) => (
        <Tile
          key={photo.id}
          photo={photo}
          how={onChoose !== undefined ? "chooses" : picked === undefined ? "opens" : "picks"}
          isPicked={picked?.has(photo.id) ?? false}
          isStop={photo.id === stop}
          isNamed={onChoose === undefined && isApart !== true}
        />
      ))}
    </ul>
  );
}

/** What it does is known to the list only, so that two thousand of them stay as they are. */
const Tile = memo(function Tile(props: {
  photo: Short;
  how: "opens" | "chooses" | "picks";
  isPicked: boolean;
  isStop: boolean;
  /** Whether it has a name that the page can find it by. */
  isNamed: boolean;
}) {
  const { photo, how, isPicked, isStop, isNamed } = props;
  const { id, words, file_name } = photo;
  const rest = {
    "data-photo": id,
    id: isNamed ? `photo-${id}` : undefined,
    className: "photo-tile",
    tabIndex: isStop ? 0 : -1,
  };
  const inside = (
    <>
      <span className="photo-frame">
        <Picture photo={photo} size="small" alt="" lazy />
        {how === "picks" && <span className="photo-tick">{isPicked && <Icon name="check" />}</span>}
      </span>
      <span className="photo-tile-words" dir="auto">
        {hasCaption(photo) ? (
          words
        ) : (
          <span className="quiet">
            <span className="sr-only">No caption yet: </span>
            {file_name}
          </span>
        )}
      </span>
    </>
  );
  return (
    <li>
      {how === "opens" ? (
        <a {...rest} href={`/photos/${id}`}>
          {inside}
        </a>
      ) : (
        <button
          {...rest}
          type="button"
          {...(how === "picks" && { role: "checkbox", "aria-checked": isPicked })}
        >
          {inside}
        </button>
      )}
    </li>
  );
});
