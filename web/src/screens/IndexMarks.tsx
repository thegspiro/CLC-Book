import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, NavigationType, useNavigationType, useSearchParams } from "react-router";
import { OpenPieces } from "../mentions/OpenPieces";
import { messageFor } from "../messages";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { useSubjects } from "../subjects/SubjectsProvider";
import { MOST_OTHERS } from "../subjects/form";
import type { Content, Subject } from "../subjects/types";
import { kindOf } from "../subjects/words";
import { forgetKeys, keep, keptFor, keyFor, type Kept } from "../transfer/indexChoices";
import {
  asRecord,
  doneFor,
  isBegun,
  leftFor,
  linkToPlace,
  newContent,
  newOnes,
  NAME_LENGTH,
  proposed,
  recordIn,
  recordOf,
  tagsFor,
  whyWords,
  type Choice,
  type IndexMarks as Marks,
  type MarkedName,
  type MarkedPlace,
  type NameChoice,
  type WordFile,
} from "../transfer/indexMarks";
import { importServer } from "../transfer/server";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import * as changes from "../writing/changes";
import { useOutline } from "../writing/outline";
import { numbered } from "../writing/tree";
import { WaitingWords } from "../writing/UnsentWords";
import { count, counted } from "../writing/words";

/** With more names than these, the button is also above them. */
const MANY = 8;

/** /people/index-marks, and with ?of=7 for another file than the newest */
export function IndexMarks() {
  const { user_key } = useMe();
  const { state, ended } = useSession();
  const [server] = useState(() => importServer(user_key));
  const [given, setGiven] = useSearchParams();
  const of = Number(given.get("of"));
  const { subjects, error: failed, reload: readSubjects } = useSubjects();
  const [files, setFiles] = useState<WordFile[] | null>(null);
  const [marks, setMarks] = useState<Marks | null>(null);
  /** The pieces in which there are suggested changes, as far as that is known. */
  const [suggested, setSuggested] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const file = files?.find(({ id }) => id === of) ?? files?.[0] ?? null;
  const id = useId();

  const isIn = state.status === "in" && state.expired === undefined;
  /** An older answer does not count, so a reading that comes after a change replaces any other. */
  const turn = useRef(0);
  const reading = useRef(false);
  const read = async () => {
    const mine = ++turn.current;
    reading.current = true;
    try {
      const all = files ?? (await server.inTheBook());
      const wanted = all.find((one) => one.id === of) ?? all[0];
      const [now, pieces] =
        wanted === undefined
          ? [null, null]
          : await Promise.all([
              server.indexMarks(wanted.id),
              server.suggested().catch(() => null), // The names can be looked at without it.
            ]);
      if (mine !== turn.current) return;
      setFiles(all);
      setMarks(now);
      if (pieces !== null) setSuggested(pieces);
      setError(null);
    } catch (cause) {
      if (mine !== turn.current) return;
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else setError(code);
    } finally {
      if (mine === turn.current) reading.current = false;
    }
  };
  const load = useRef(() => Promise.resolve());
  useEffect(() => {
    load.current = read;
  });
  useEffect(() => {
    if (isIn) void load.current();
  }, [isIn, of]);

  const code = error ?? (subjects === null ? failed : null);
  const isShown = marks !== null && marks.id === file?.id && subjects !== null;
  return (
    <Layout menu account>
      <div className="import-overview index-marks">
        <WaitingWords />
        <Link to="/people" className="link link-tall source-back">
          <Icon name="right" />
          All people and places
        </Link>
        <Title>Index marks from Word</Title>
        {files !== null && files.length > 1 && (
          <div className="field">
            <label htmlFor={id}>Word file</label>
            <span className="source-select">
              <select
                id={id}
                value={file?.id}
                onChange={(event) => {
                  setGiven({ of: event.target.value }, { replace: true });
                }}
              >
                {files.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.file_name}
                  </option>
                ))}
              </select>
              <Icon name="down" />
            </span>
          </div>
        )}
        {code !== null && (
          <>
            <Notice tone="error">
              <p>{messageFor(code)}</p>
            </Notice>
            <div className="actions">
              <Button
                onClick={() => {
                  void load.current();
                  void readSubjects();
                }}
              >
                Try again
              </Button>
            </div>
          </>
        )}
        {/* What was read before stays, as there are choices on it. */}
        {code !== null && !isShown ? null : files !== null && file === null ? (
          <p>
            No Word file is in the book, so there are no marks to look at. If you bring one in, the
            marks for the index that you made in Word are shown here.
          </p>
        ) : !isShown ? (
          <p className="loading" role="status">
            Looking for the marks
          </p>
        ) : marks.names.length === 0 ? (
          <p dir="auto">There is no mark for the index in “{marks.file_name}”.</p>
        ) : (
          <Names
            key={marks.id}
            {...{ marks, subjects, suggested }}
            onLook={() => {
              if (!reading.current) void load.current();
            }}
            onChanged={async () => {
              await Promise.all([load.current(), readSubjects()]);
            }}
          />
        )}
      </div>
    </Layout>
  );
}

function Names(props: {
  marks: Marks;
  subjects: Subject[];
  suggested: ReadonlySet<number>;
  /** To read the marks again. */
  onLook: () => void;
  onChanged: () => Promise<void>;
}) {
  const { marks, subjects, suggested, onLook, onChanged } = props;
  const { user_key } = useMe();
  const { change, error: failure, uncertain, reload, clearError } = useOutline();
  const [kept, setKept] = useState(() => keptFor(user_key, marks.id));
  const update = (more: Partial<Kept>) => {
    const now = { ...keptFor(user_key, marks.id), ...more };
    keep(user_key, marks.id, now);
    setKept(now);
  };
  const [asks, setAsks] = useState<Asked[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [news, setNews] = useState<{ words: string; step: changes.Step | null } | null>(null);
  const [isNothing, setNothing] = useState(false);
  const [isOpen, setOpen] = useState(false);
  const line = useRef<HTMLHeadingElement>(null);

  const byId = useMemo(() => new Map(subjects.map((one) => [one.id, one])), [subjects]);
  const subjectOf = (id: number) => byId.get(id) ?? null;
  const doneAs = new Map(
    marks.names.flatMap((name) => {
      const record = doneFor(name, subjectOf, kept.said.get(name.name));
      return record === null ? [] : [[name, record] as const];
    }),
  );
  const open = marks.names.filter((name) => !doneAs.has(name));
  /** What somebody chose, if it is still offered. */
  const ownChoice = (name: MarkedName): Choice | undefined => {
    const choice = kept.choices.get(name.name);
    const id = choice === undefined ? null : recordIn(choice);
    if (id === null) return choice;
    const isOffered = [...name.subject_ids, ...name.kin].includes(id) && subjectOf(id) !== null;
    return isOffered ? choice : undefined;
  };
  const choiceFor = (name: MarkedName) => ownChoice(name) ?? proposed(name, subjectOf);
  const recordFor = (choice: Choice) => {
    const id = recordIn(choice);
    return id === null ? null : subjectOf(id);
  };
  const chosen = open.filter((name) => choiceFor(name) !== "");
  const isOn = (name: MarkedName, place: MarkedPlace): boolean => {
    const id = recordIn(choiceFor(name));
    return kept.ticks.get(name.name)?.get(place.number) ?? !(id && place.differs.includes(id));
  };

  // Back leads to the place that was opened.
  const way = useNavigationType();
  const [cameBackTo] = useState(() => (way === NavigationType.Pop ? kept.opened : null));
  useLayoutEffect(() => {
    if (cameBackTo === null) return;
    const { activeElement } = document;
    if (activeElement !== document.body && activeElement?.localName !== "h1") return;
    document.getElementById(cameBackTo)?.focus();
  }, [cameBackTo]);

  const ask = () => {
    setNothing(chosen.length === 0);
    if (chosen.length === 0) return;
    setAsks(
      chosen.map((name) => {
        const choice = choiceFor(name);
        const content = newContent(name.name, choice);
        const id = recordIn(choice);
        const record = id === null ? null : subjectOf(id);
        const { tags, sees } = leftFor(name, record);
        const others = tags.filter((place) => !isOn(name, place));
        const wanted = tags.filter((place) => !others.includes(place));
        const body = { name: name.name, without: others.map(({ number }) => number) };
        const key = keyFor(user_key, marks.id, name.name, choice);
        return {
          ...{ name: name.name, choice, record, content, places: wanted, sees: sees.length },
          isProposed: ownChoice(name) === undefined,
          send:
            content === null
              ? { ...body, subject_id: id ?? 0 }
              : { ...body, new: { key, ...content }, seen: name.subject_ids },
        };
      }),
    );
  };
  const make = async (names: Asked[]) => {
    setAsks(null);
    setNews(null);
    setBusy(true);
    let made: changes.TakenOver | null = null;
    const sent = names.map(({ send }) => send);
    const outcome = await change(
      changes.takeOver(marks.id, sent, (one) => {
        made = one;
      }),
    );
    if (outcome !== null) {
      forgetKeys();
      // What was new is in the list now, and would be made once more.
      const before = keptFor(user_key, marks.id);
      const choices = new Map(before.choices);
      const ticks = new Map(before.ticks);
      const said = new Map(before.said);
      for (const { name, record } of names) {
        choices.delete(name);
        ticks.delete(name);
        if (record !== null) said.set(name, record.id);
      }
      update({ choices, ticks, said });
      const newest = outcome.after.can_undo;
      const isNew = newest?.code === "tag" && newest.id !== outcome.before.can_undo?.id;
      setNews({ words: doneWords(made), step: isNew ? newest : null });
    }
    await onChanged();
    setBusy(false);
    line.current?.focus();
  };
  const undo = async (step: changes.Step) => {
    setNews(null);
    setBusy(true);
    const outcome = await change(changes.undo(step));
    if (outcome !== null) {
      const tags = changes.leftBehind(outcome.after) ?? "The tags are off again.";
      setNews({
        words: `${tags} The people, places, and things stay in your list.`,
        step: null,
      });
    }
    await onChanged();
    setBusy(false);
    line.current?.focus();
  };

  const go = (
    <div className="actions">
      <Button kind="main" busy={busy} onClick={ask}>
        {chosen.length === 0 ? "Add the names" : `Add ${counted(chosen.length, "name")}`}
      </Button>
      {isNothing && chosen.length === 0 && (
        <p role="alert" className="field-error">
          Choose first what at least one name is.
        </p>
      )}
    </div>
  );
  const total = marks.names.reduce((sum, { places }) => sum + places.length, 0);
  const shown = (name: MarkedName) => ({
    ...{ name, subjectOf },
    isShown: kept.shown.has(name.name),
    onShow: (isShown: boolean) => {
      const names = new Set(kept.shown);
      if (isShown) names.add(name.name);
      else names.delete(name.name);
      update({ shown: names });
    },
    onOpen: (opened: string) => {
      update({ opened });
    },
  });
  return (
    <>
      <p dir="auto">
        In “{marks.file_name}”, {counted(total, "place")} {total === 1 ? "is" : "are"} marked for
        the index, under {counted(marks.names.length, "name")}. Say what each name is. Then it goes
        into your list of people, places, and things, and its places in the book get a tag for it.
        No word of the book changes.
      </p>
      {!marks.tells_passages && (
        <Notice tone="attention">
          <p>
            This file was read before marks for a passage were told from marks for one place, and it
            cannot be read again. Where Word has a passage, only one word is offered here. So look
            at the places before you add a name, and tag passages by hand.
          </p>
        </Notice>
      )}
      {open.some(({ places }) => places.some(({ piece }) => piece && suggested.has(piece.id))) && (
        <Notice tone="attention">
          <p>Do this before you accept suggested changes. Afterward some places cannot be found.</p>
        </Notice>
      )}
      <OpenPieces open={marks.open} onLook={onLook} />
      <section className="import-part">
        <h2 ref={line} tabIndex={-1} className="import-count">
          {open.length === 0
            ? "Every name in this file is done."
            : `${counted(open.length, "name")} to look at`}
        </h2>
        {open.length > MANY && go}
        <ul className="import-list">
          {open.map((name) => (
            <Row
              key={name.name}
              {...shown(name)}
              choice={choiceFor(name)}
              isProposed={ownChoice(name) === undefined}
              record={recordFor(choiceFor(name))}
              isOn={(place) => isOn(name, place)}
              onTick={(place, on) => {
                const ticks = new Map(kept.ticks.get(name.name)).set(place.number, on);
                update({ ticks: new Map(kept.ticks).set(name.name, ticks) });
              }}
              onChoose={(choice) => {
                setNothing(false);
                update({ choices: new Map([...kept.choices, [name.name, choice]]) });
              }}
            />
          ))}
        </ul>
        {open.length > 0 && go}
      </section>
      {doneAs.size > 0 && (
        <section className="import-part">
          <h2>
            <button
              type="button"
              className="below-open"
              aria-expanded={isOpen}
              onClick={() => {
                setOpen(!isOpen);
              }}
            >
              Done: {counted(doneAs.size, "name")}
              <Icon name={isOpen ? "down" : "right"} />
            </button>
          </h2>
          {isOpen && (
            <ul className="import-list">
              {[...doneAs].map(([name, record]) => (
                <Row key={name.name} {...shown(name)} {...{ record }} choice="" onChoose={null} />
              ))}
            </ul>
          )}
        </section>
      )}
      {asks !== null && (
        <Asks
          asks={asks}
          onYes={() => void make(asks)}
          onClose={() => {
            setAsks(null);
          }}
        />
      )}
      <Float error={failure} news={news?.words ?? null}>
        <div className="actions">
          {failure !== null && uncertain && (
            <Button onClick={() => void reload().then(onChanged)}>Look again</Button>
          )}
          {failure === null && news !== null && news.step !== null && (
            <Button
              busy={busy}
              onClick={() => {
                if (news.step !== null) void undo(news.step);
              }}
            >
              Undo
            </Button>
          )}
          <Button
            onClick={() => {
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

function doneWords(made: changes.TakenOver | null): string {
  // The answer was lost, and the outline tells that it was done.
  if (made === null) return "The names are in your list, and their places have tags.";
  const { records, tags, pointers, unpointed, full } = made;
  const said = [
    ...(records > 0 ? [`${counted(records, "new name")} in your list`] : []),
    ...(tags > 0 ? [`${counted(tags, "tag")} in the chapters`] : []),
    ...(pointers > 0 ? [`${counted(pointers, "other name")} with a pointer`] : []),
  ];
  const all =
    said.length < 3
      ? said.join(" and ")
      : `${said.slice(0, -1).join(", ")}, and ${said.at(-1) ?? ""}`;
  return [
    all === "" ? "There was nothing left to do for these names." : `${all}.`,
    ...(full > 0
      ? [
          `${counted(full, "place")} got no tag, because the words there have as many as they can have.`,
        ]
      : []),
    ...(unpointed > 0
      ? [
          `${counted(unpointed, "other name")} ${unpointed === 1 ? "was" : "were"} left out, because a record has room for ${MOST_OTHERS}, with up to ${count(NAME_LENGTH)} characters each.`,
        ]
      : []),
  ].join(" ");
}

function Row(props: {
  name: MarkedName;
  choice: Choice;
  /** Null if there is nothing left to choose. */
  onChoose: ((choice: Choice) => void) | null;
  /** Whether nobody has chosen it yet. */
  isProposed?: boolean;
  /** What is chosen, or what it is already. */
  record: Subject | null;
  isOn?: (place: MarkedPlace) => boolean;
  onTick?: (place: MarkedPlace, on: boolean) => void;
  subjectOf: (id: number) => Subject | null;
  isShown: boolean;
  onShow: (isShown: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const { name, choice, onChoose, isProposed, record, subjectOf } = props;
  const { isOn, onTick, isShown, onShow, onOpen } = props;
  const { places, sees, lost, also } = name;
  const id = useId();
  const offered = name.subject_ids.flatMap((one) => subjectOf(one) ?? []);
  const kin = name.kin.flatMap((one) => subjectOf(one) ?? []);
  const subs = [...new Set(places.map(({ sub }) => sub).filter(Boolean))];
  const byWord = places.filter(({ why, by_word }) => why === null && by_word).length;
  const content = newContent(name.name, choice);
  // The one in the list, of which nothing is proposed as some of it was there before.
  const only = recordOf(name);
  const begun = record ?? (only === null ? null : subjectOf(only));
  const pointed = begun !== null && leftFor(name, begun).sees.length === 0;
  const without = places.filter(
    ({ why, tagged }) => why !== null && !(begun !== null && tagged.includes(begun.id)),
  ).length;
  const canTick = (place: MarkedPlace) =>
    choice !== "" && place.why === null && !(record && place.tagged.includes(record.id));
  const ticks = places.some(canTick) && isOn !== undefined && onTick !== undefined;
  return (
    <li className="import-row index-row">
      <h3 id={`${id}-name`} dir="auto">
        {onChoose === null && record !== null ? (
          <Link className="link link-tall" to={`/people/${record.id}`}>
            {name.name}
          </Link>
        ) : (
          name.name
        )}
      </h3>
      <div className="index-about">
        <p className="quiet">
          {places.length === 0
            ? "No place of its own in the file"
            : `${counted(places.length, "place")} in the file`}
        </p>
        {subs.length > 0 && (
          <p className="quiet" dir="auto">
            {subs.length === 1 ? "Subheading" : "Subheadings"}:{" "}
            {subs.map((sub) => `“${sub}”`).join(", ")}
          </p>
        )}
        {sees.length > 0 && (
          <p className="quiet" dir="auto">
            {sees.map((see) => `“${see}”`).join(", ")}{" "}
            {pointed
              ? sees.length === 1
                ? "is another name of it, with a pointer in the index."
                : "are other names of it, with pointers in the index."
              : sees.length === 1
                ? "leads to it. It becomes another name, with a pointer in the index."
                : "lead to it. They become other names, with pointers in the index."}
          </p>
        )}
        {lost.length > 0 && (
          <p className="quiet" dir="auto">
            {lost.map((see) => `“${see}”`).join(", ")} {lost.length === 1 ? "leads" : "lead"} to it
            under a subheading. A pointer cannot have one, so this is left out.
          </p>
        )}
        {also.length > 0 && (
          <p className="quiet" dir="auto">
            It also leads to {also.map((one) => `“${one}”`).join(", ")} in Word. That is left out.
          </p>
        )}
        {byWord > 0 && (
          <p>
            {`${counted(byWord, "place")} ${
              onChoose === null
                ? `${byWord === 1 ? "is" : "are"} tagged`
                : byWord === 1
                  ? "gets its tag"
                  : "get their tags"
            } on the word before the mark, as the name is not there.`}
          </p>
        )}
        {without > 0 && (
          <p>
            {`${counted(without, "place")} ${without === 1 ? "is" : "are"} left out. Show the places to see why.`}
          </p>
        )}
        {onChoose !== null && begun !== null && isBegun(name, begun) && (
          <p dir="auto">{begunWords(name, begun)}</p>
        )}
      </div>
      {onChoose !== null && (
        <div className="field">
          <label htmlFor={id}>
            What is it?<span className="sr-only"> “{name.name}”</span>
          </label>
          <span className="source-select">
            <select
              id={id}
              value={choice}
              aria-describedby={`${id}-help`}
              onChange={(event) => {
                onChoose(event.target.value as Choice);
              }}
            >
              <option value="">Nothing for now</option>
              {offered.map((one) => (
                <option key={one.id} value={asRecord(one.id)}>
                  {`“${one.name}”, ${withArticle(kindOf(one))} in your list`}
                </option>
              ))}
              {kin.length > 0 && (
                <optgroup label="Others with this last name">
                  {kin.map((one) => (
                    <option key={one.id} value={asRecord(one.id)}>
                      {`“${one.name}”, ${withArticle(kindOf(one))} in your list`}
                    </option>
                  ))}
                </optgroup>
              )}
              {newOnes.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <Icon name="down" />
          </span>
          <div id={`${id}-help`} className="quiet">
            {isProposed === true && choice !== "" && (
              <p className="index-proposal">This is a proposal. Change it if it is wrong.</p>
            )}
            {offered.length > 1 && name.is_sure && (
              <p>Several in your list have this name. Choose which one it is.</p>
            )}
            {offered.length > 0 && !name.is_sure && choice === "" && (
              <p dir="auto">
                Your list has {offered.map((one) => `“${one.name}”`).join(" and ")}. Choose it if
                that is the same.
              </p>
            )}
            {content !== null && content.name !== name.name && (
              <p dir="auto">It goes into your list as “{content.name}”, as an index prints it.</p>
            )}
          </div>
        </div>
      )}
      {places.length > 0 && (
        <div>
          <button
            type="button"
            className="below-open"
            aria-expanded={isShown}
            onClick={() => {
              onShow(!isShown);
            }}
          >
            {isShown ? "Hide the places" : "Show the places"}
            <span className="sr-only"> of “{name.name}”</span>
            <Icon name={isShown ? "down" : "right"} />
          </button>
          {isShown && (
            <ul className="index-places">
              {places.map((place, at) => (
                <Place
                  key={at}
                  {...{ place, onOpen }}
                  record={begun}
                  id={`mark-${name.name}-${at}`}
                  tick={
                    !ticks ? undefined : !canTick(place) ? null : (
                      <input
                        type="checkbox"
                        aria-label={`Tag “${place.words}”`}
                        aria-describedby={`mark-${name.name}-${at}`}
                        checked={isOn(place)}
                        onChange={(event) => {
                          onTick(place, event.target.checked);
                        }}
                      />
                    )
                  }
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

/** What is there of a name for which something was made before. */
function begunWords(name: MarkedName, record: Subject): string {
  const { tags, sees } = leftFor(name, record);
  const all = name.places.filter(({ why }) => why === null).length;
  return [
    `“${record.name}” is in your list.`,
    ...(tags.length > 0
      ? [
          `${count(tags.length)} of ${counted(all, "place")} ${tags.length === 1 ? "has" : "have"} no tag for it.`,
        ]
      : []),
    ...(sees.length > 0
      ? [
          `${sees.map((see) => `“${see}”`).join(", ")} ${sees.length === 1 ? "has" : "have"} no pointer to it.`,
        ]
      : []),
  ].join(" ");
}

const withArticle = (kind: string) =>
  /^[aeiou]/i.test(kind) ? `an ${kind.toLowerCase()}` : `a ${kind.toLowerCase()}`;

function Place(props: {
  id: string;
  place: MarkedPlace;
  record: Subject | null;
  /** To leave it out, null if it cannot be, and undefined if no place here can be. */
  tick: ReactNode;
  onOpen: (id: string) => void;
}) {
  const { id, place, record, tick, onOpen } = props;
  const { before, words, after, sub, piece, where, why, by_word, tagged, differs } = place;
  const link = linkToPlace(place);
  const sentence = (
    <span dir="auto" className="find-words">
      {before}
      {words !== "" && <mark>{words}</mark>}
      {after}
    </span>
  );
  const about = [
    ...(piece === null || why !== null
      ? [whyWords(place)]
      : [`In “${numbered({ title: piece.title, number: piece.chapter })}”`]),
    ...(where === "footnote" ? ["In a footnote"] : []),
    ...(sub === "" ? [] : [`Subheading “${sub}”`]),
    ...(why === null && by_word ? ["The name is not there"] : []),
    ...(record !== null && tagged.includes(record.id) ? ["It has its tag"] : []),
    ...(record !== null && differs.includes(record.id)
      ? ["It has a tag with another subheading"]
      : []),
  ].join(" · ");
  return (
    <li className={tick === undefined ? "find-place" : "find-place find-place-ticks"}>
      {tick !== undefined &&
        (tick === null ? <span /> : <label className="find-tick">{tick}</label>)}
      {link === null ? (
        <div className="index-lost">
          {before + words + after !== "" && sentence}
          <span dir="auto" className="quiet">
            {about}
          </span>
        </div>
      ) : (
        <Link
          id={id}
          {...link}
          onClick={() => {
            onOpen(id);
          }}
        >
          {sentence}
          <span dir="auto" className="quiet">
            {about}
          </span>
        </Link>
      )}
    </li>
  );
}

/** What was chosen for a name when the question was asked, as the marks can be read again since. */
interface Asked {
  name: string;
  choice: Choice;
  isProposed: boolean;
  /** The one in the list, or what a new one says. */
  record: Subject | null;
  content: Content | null;
  places: MarkedPlace[];
  sees: number;
  send: NameChoice;
}

const groups: readonly [Choice | "known", string][] = [
  ["person", "New people"],
  ["place", "New places"],
  ["organization", "New organizations"],
  ["event", "New events"],
  ["ministry", "New ministries"],
  ["publication", "New publications"],
  ["subject", "New subjects"],
  ["other", "Other new things"],
  ["known", "Already in your list"],
];

/** Asks once more, with every name and what it becomes. */
function Asks(props: { asks: Asked[]; onYes: () => void; onClose: () => void }) {
  const { asks, onYes, onClose } = props;
  const id = useId();
  const tags = tagsFor(
    asks.map(({ name, record, places }) => ({
      places,
      record: record === null ? `new ${name}` : `${record.id}`,
    })),
  );
  const pointers = asks.reduce((sum, { sees }) => sum + sees, 0);
  const isOne = asks.length === 1;
  return (
    <Dialog calm title={isOne ? "Add this name?" : "Add these names?"} onClose={onClose}>
      {groups.map(([group, title]) => {
        const all = asks.filter(({ choice, record }) =>
          group === "known" ? record !== null : choice === group,
        );
        return (
          all.length > 0 && (
            <section key={group} className="index-asked" aria-labelledby={`${id}-${group}`}>
              <h3 id={`${id}-${group}`}>{title}</h3>
              <ul className="import-open">
                {all.map(({ name, record, content, isProposed }) => (
                  <li key={name} dir="auto">
                    {`“${name}”`}
                    {record !== null
                      ? ` → “${record.name}” in your list`
                      : content !== null && content.name !== name && ` → “${content.name}”`}
                    {isProposed && <span className="quiet"> (proposed)</span>}
                  </li>
                ))}
              </ul>
            </section>
          )
        );
      })}
      {tags + pointers > 0 && (
        <section className="index-asked" aria-labelledby={`${id}-more`}>
          <h3 id={`${id}-more`}>What they get</h3>
          <ul className="import-open">
            {tags > 0 && <li>{counted(tags, "tag")} in the chapters</li>}
            {pointers > 0 && (
              <li>
                {pointers === 1
                  ? "1 other name, with its pointer in the index"
                  : `${count(pointers)} other names, with their pointers in the index`}
              </li>
            )}
          </ul>
        </section>
      )}
      <p>
        No word of the book changes. One Undo takes all of these tags off again. What is new in your
        list stays there, and you can remove it there.
      </p>
      <div className="actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="main" onClick={onYes}>
          {isOne ? "Add it" : "Add them"}
        </Button>
      </div>
    </Dialog>
  );
}
