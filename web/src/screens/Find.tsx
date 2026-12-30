import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, NavigationType, useNavigationType } from "react-router";
import { keepSearch, placeKey, searchOf, type Search } from "../find/searches";
import type { Found, Match, PieceFound } from "../find/types";
import { LEAST_WORDS, MOST_NEW, MOST_WORDS, useFound } from "../find/useFound";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Float } from "../ui/Float";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import * as changes from "../writing/changes";
import type { Passage } from "../writing/found";
import { useOutline } from "../writing/outline";
import { may } from "../writing/places";
import { numbered } from "../writing/tree";
import type { StepCode } from "../writing/types";
import { WaitingWords } from "../writing/UnsentWords";
import { counted } from "../writing/words";

/** A line of text has no new lines or tabs, though something pasted can. */
const oneLine = (words: string) => words.replace(/\p{Cc}/gu, " ");

const inPieces = (pieces: PieceFound[]) =>
  pieces.every(({ kind }) => kind === "chapter")
    ? counted(pieces.length, "chapter")
    : counted(pieces.length, "piece");

interface News {
  words: string;
  /** What Undo takes back, if it can. */
  step: { id: number; code: StepCode } | null;
}

/** Words anywhere in the book, as it is saved, and other words in their place. */
export function Find() {
  const { user_key, role } = useMe();
  const { outline, error: failure, uncertain, busy, change, reload, clearError } = useOutline();
  const [search, setSearch] = useState(() => searchOf(user_key));
  // From what was kept last, as an answer can come after something else was typed.
  const set = (more: Partial<Search>) => {
    const next = { ...searchOf(user_key), ...more };
    keepSearch(user_key, next);
    setSearch(next);
  };
  const mayReplace = may(role, "arrange the book");
  const replaces = mayReplace && search.replaces;
  const { found, isCurrent, error, again } = useFound(search, replaces ? search.new : null);
  const [news, setNews] = useState<News | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const count = useRef<HTMLParagraphElement>(null);
  const id = useId();

  // After the heading, which takes the focus as on every screen. Back leads to the place that was
  // opened, and a link to a new search.
  const way = useNavigationType();
  const [cameBackTo] = useState(way === NavigationType.Pop ? search.opened : null);
  useEffect(() => {
    if (cameBackTo !== null) return;
    field.current?.focus();
    field.current?.select();
  }, [cameBackTo]);
  const isBack = useRef(cameBackTo === null);
  useLayoutEffect(() => {
    if (isBack.current || !isCurrent) return;
    isBack.current = true;
    // Whoever has pressed something meanwhile is not taken away from it.
    const { activeElement } = document;
    if (activeElement !== document.body && activeElement?.localName !== "h1") return;
    const row = [...document.querySelectorAll<HTMLElement>("[data-place]")].find(
      (one) => one.dataset.place === cameBackTo,
    );
    (row ?? count.current)?.focus();
  }, [isCurrent, cameBackTo]);

  const ask = (more: Partial<Search>) => {
    isBack.current = true; // whoever types is not taken away
    setNews(null);
    set({ ...more, left: new Set(), opened: null });
  };

  const isCut = found !== null && found.shown < found.total;
  const chosen = (found?.pieces ?? []).flatMap((piece) => {
    const matches = piece.matches.filter((match) => !search.left.has(placeKey(piece, match)));
    return matches.length === 0 ? [] : [{ piece, numbers: matches.map(({ number }) => number) }];
  });
  const isChosen = (piece: PieceFound, match: Match) => !search.left.has(placeKey(piece, match));
  const off = {
    tags: placesWithout(found?.pieces ?? [], "tags", isChosen),
    marks: placesWithout(found?.pieces ?? [], "marks", isChosen),
  };
  const places = chosen.reduce((sum, { numbers }) => sum + numbers.length, 0);

  const replace = async () => {
    const { words, match_case, whole_words, new: other } = search;
    setNews(null);
    const outcome = await change(
      changes.replace({
        ...{ words, match_case, whole_words, new: other },
        pieces: chosen.map(({ piece, numbers }) => ({
          ...{ piece_id: piece.id, state: piece.state, numbers },
        })),
      }),
    );
    if (outcome !== null) {
      const step = outcome.after.can_undo;
      const where = `${counted(places, "place")} in ${inPieces(chosen.map(({ piece }) => piece))}`;
      setNews({
        words:
          other === ""
            ? `“${words}” is taken out of ${where}.`
            : `“${words}” is now “${other}” in ${where}.`,
        step: step?.code === "replace" ? step : null,
      });
      set({ replaces: false, new: "", left: new Set(), opened: null });
      // The button that was pressed is gone.
      count.current?.focus();
    }
    again();
  };
  const undo = async (step: { id: number }) => {
    const outcome = await change(changes.undo(step));
    setNews(outcome === null ? null : { words: "The words are back as they were.", step: null });
    count.current?.focus();
    again();
  };
  const leave = (keys: string[], isLeft: boolean) => {
    const left = new Set(search.left);
    for (const key of keys) {
      if (isLeft) left.add(key);
      else left.delete(key);
    }
    set({ left });
  };

  const isShort = search.words.trim().length < LEAST_WORDS;
  const step = news?.step ?? null;
  return (
    <Layout menu account>
      <div className="find">
        <WaitingWords />
        <Title>Find in the book</Title>
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            if (!isCurrent) again();
          }}
        >
          <div className="field">
            <label htmlFor={`${id}-words`}>Words to find</label>
            <input
              ref={field}
              id={`${id}-words`}
              type="search"
              autoComplete="off"
              enterKeyHint="search"
              dir="auto"
              maxLength={MOST_WORDS}
              aria-describedby={`${id}-help`}
              value={search.words}
              onChange={(event) => {
                ask({ words: oneLine(event.target.value) });
              }}
            />
            <p id={`${id}-help`} className="quiet">
              In every chapter, title, and footnote, and in what is loose or set aside
            </p>
          </div>
          <div className="find-how">
            <label className="tick">
              <input
                type="checkbox"
                checked={search.whole_words}
                onChange={(event) => {
                  ask({ whole_words: event.target.checked });
                }}
              />
              Whole words only
            </label>
            <label className="tick">
              <input
                type="checkbox"
                checked={search.match_case}
                onChange={(event) => {
                  ask({ match_case: event.target.checked });
                }}
              />
              Match capitals
            </label>
          </div>
        </form>
        {error !== null && (
          <>
            <Notice tone="error">
              <p>{messageFor(error)}</p>
            </Notice>
            <div className="actions">
              <Button onClick={again}>Try again</Button>
            </div>
          </>
        )}
        {error === null && (
          <p ref={count} tabIndex={-1} className="find-count" role="status">
            {isShort
              ? search.words.trim() !== "" && "Type one more letter to begin."
              : found === null
                ? "Looking through the book"
                : countWords(found, search)}
          </p>
        )}
        {error === null && found !== null && found.total > 0 && (
          <>
            {mayReplace &&
              (isCut ? (
                <p className="quiet">
                  To replace them, add more of the words, so that all the places can be shown.
                </p>
              ) : (
                <div className="find-replace">
                  <button
                    type="button"
                    className="link-button"
                    aria-expanded={replaces}
                    onClick={() => {
                      set({ replaces: !replaces });
                    }}
                  >
                    {replaces ? "Do not replace" : "Replace these words"}
                  </button>
                  {replaces && (
                    <div className="find-replace-with">
                      <Field
                        label="Replace with"
                        hint={
                          search.match_case
                            ? "Each place below shows what it will say. Take the tick away to leave one as it is."
                            : "Each place below shows what it will say, with the capitals it has now. Take the tick away to leave one as it is."
                        }
                        dir="auto"
                        autoComplete="off"
                        maxLength={MOST_NEW}
                        value={search.new}
                        onChange={(words) => {
                          setNews(null);
                          set({ new: oneLine(words) });
                        }}
                      />
                      {off.tags + off.marks > 0 && (
                        <Notice tone="attention">
                          {off.tags > 0 && (
                            <p>
                              {off.tags === 1
                                ? "1 of these places is tagged for the index. The tag comes off, because all the words it was on are replaced. If this only corrects the spelling, tag the place again afterward."
                                : `${off.tags} of these places are tagged for the index. The tags come off, because all the words they were on are replaced. If this only corrects the spelling, tag the places again afterward.`}
                            </p>
                          )}
                          {off.marks > 0 && (
                            <p>
                              {off.marks === 1
                                ? "1 of these places has a private mark that comes off, with its note."
                                : `${off.marks} of these places have private marks that come off, with their notes.`}
                            </p>
                          )}
                          <p>Undo brings back what comes off.</p>
                        </Notice>
                      )}
                      <Button
                        kind="main"
                        // While the places do not show yet what they would be, it waits.
                        busy={!isCurrent || busy || places === 0 || outline === null}
                        onClick={() => void replace()}
                      >
                        {search.new === ""
                          ? `Take out of ${counted(places, "place")}`
                          : `Replace ${counted(places, "place")}`}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            {found.pieces.map((piece) => (
              <Places
                key={piece.id}
                {...{ piece, left: search.left, onLeave: leave }}
                chooses={replaces && !isCut}
                onOpen={(opened) => {
                  set({ opened });
                }}
              />
            ))}
          </>
        )}
      </div>
      <Float error={failure} news={news?.words ?? null}>
        <div className="actions">
          {failure !== null && uncertain && (
            <Button onClick={() => void reload().then(again)}>Look again</Button>
          )}
          {failure === null && step !== null && (
            <Button busy={busy} onClick={() => void undo(step)}>
              Undo
            </Button>
          )}
          <Button
            onClick={() => {
              if (failure === null) setNews(null);
              else clearError();
            }}
          >
            Close
          </Button>
        </div>
      </Float>
    </Layout>
  );
}

/** At how many of the chosen places a tag or a private mark loses the last of its words. */
function placesWithout(
  pieces: PieceFound[],
  what: "tags" | "marks",
  isChosen: (piece: PieceFound, match: Match) => boolean,
): number {
  let count = 0;
  for (const piece of pieces) {
    const left = new Set(
      piece.matches.filter((match) => !isChosen(piece, match)).flatMap((match) => match[what]),
    );
    count += piece.matches.filter((match) => match[what].some((id) => !left.has(id))).length;
  }
  return count;
}

function countWords({ total, shown, pieces }: Found, search: Search): string {
  if (total === 0) {
    const how = [
      search.whole_words && "as a whole word",
      search.match_case && "with these capitals",
    ].filter(Boolean);
    return `“${search.words}” is nowhere in the book${how.length > 0 ? ` ${how.join(" and ")}` : ""}.`;
  }
  const all = counted(total, "place");
  return shown < total ? `${all}. These are the first ${shown}.` : `${all} in ${inPieces(pieces)}`;
}

const shelves: Partial<Record<PieceFound["place"], string>> = {
  loose: "Loose piece",
  aside: "Set aside",
};

function Places(props: {
  piece: PieceFound;
  chooses: boolean;
  left: ReadonlySet<string>;
  onLeave: (keys: string[], isLeft: boolean) => void;
  onOpen: (key: string) => void;
}) {
  const { piece, chooses, left, onLeave, onOpen } = props;
  const id = `found-${piece.id}`;
  const keys = piece.matches.map((match) => placeKey(piece, match));
  const isAll = keys.every((key) => !left.has(key));
  const shelf = shelves[piece.place];
  return (
    <section className="find-piece" aria-labelledby={id}>
      <div className="find-piece-head">
        <h2 id={id} dir="auto">
          {numbered({ title: piece.title, number: piece.chapter })}
        </h2>
        <span className="quiet">
          {shelf !== undefined && `${shelf}, `}
          {counted(piece.count, "place")}
        </span>
        {chooses && keys.length > 1 && (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              onLeave(keys, isAll);
            }}
          >
            {isAll ? "Leave all" : "Tick all"}
            <span className="sr-only">
              {" "}
              in {numbered({ title: piece.title, number: piece.chapter })}
            </span>
          </button>
        )}
      </div>
      <ul>
        {piece.matches.map((match) => {
          const key = placeKey(piece, match);
          const row = `${id}-${match.number}`;
          const isLeft = left.has(key);
          const where = whereOf(piece, match);
          const becomes = chooses && !isLeft ? match.becomes : null;
          return (
            <li key={key} className={chooses ? "find-place find-place-ticks" : "find-place"}>
              {chooses && (
                <label className="find-tick">
                  <input
                    type="checkbox"
                    aria-label="Replace here"
                    aria-describedby={row}
                    checked={!isLeft}
                    onChange={() => {
                      onLeave([key], !isLeft);
                    }}
                  />
                </label>
              )}
              <Link
                id={row}
                data-place={key}
                {...linkTo(piece, match)}
                onClick={() => {
                  onOpen(key);
                }}
              >
                <span dir="auto" className="find-words">
                  {match.before}
                  {becomes === null ? (
                    <mark>{match.words}</mark>
                  ) : (
                    <>
                      <del>{match.words}</del>
                      {becomes !== "" && (
                        <>
                          {" "}
                          <ins>{becomes}</ins>
                        </>
                      )}
                    </>
                  )}
                  {match.after}
                </span>
                {where !== "" && (
                  <span dir="auto" className="quiet">
                    {where}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function whereOf({ kind }: PieceFound, { where, heading, block }: Match): string {
  if (where === "title") {
    if (block !== null) return "In the title of a section";
    return kind === "part" ? "In the title of this part" : "In the title";
  }
  return [heading ?? "", where === "footnote" ? "In a footnote" : ""].filter(Boolean).join(" · ");
}

/** With the section too, for a new window, which does not get the rest. */
function linkTo(piece: PieceFound, match: Match): { to: string; state?: { passage: Passage } } {
  if (piece.kind === "part") return { to: "/outline" };
  const to = `/write/${piece.id}`;
  if (match.where === "footnote") return { to: `${to}#${match.note_id ?? ""}` };
  const { block, start, end, words, heading_id } = match;
  const passage = { ...{ block, start, end, words } };
  return {
    to: block !== null && heading_id !== null ? `${to}#${heading_id}` : to,
    state: { passage },
  };
}
