import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, NavigationType, useNavigationType, useSearchParams } from "react-router";
import { useAction } from "../action";
import { OpenPieces } from "../mentions/OpenPieces";
import { messageFor } from "../messages";
import { useMe, useSession } from "../session";
import { useSubjects } from "../subjects/SubjectsProvider";
import type { Subject } from "../subjects/types";
import { kindOf } from "../subjects/words";
import { forgetKeys, keep, keptFor, keyFor, type Kept } from "../transfer/indexChoices";
import {
  asRecord,
  isDone,
  leftFor,
  linkToPlace,
  newContent,
  newOnes,
  proposed,
  recordIn,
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
  const { state } = useSession();
  const [server] = useState(() => importServer(user_key));
  const [given, setGiven] = useSearchParams();
  const of = Number(given.get("of"));
  const { subjects, error: failed, reload: readSubjects } = useSubjects();
  const [files, setFiles] = useState<WordFile[] | null>(null);
  const [marks, setMarks] = useState<Marks | null>(null);
  const { error, run } = useAction();
  const file = files?.find(({ id }) => id === of) ?? files?.[0] ?? null;
  const id = useId();

  const isIn = state.status === "in" && state.expired === undefined;
  /** An older answer does not count. */
  const turn = useRef(0);
  const read = async () => {
    const mine = ++turn.current;
    const all = files ?? (await server.inTheBook());
    const wanted = all.find((one) => one.id === of) ?? all[0];
    const now = wanted === undefined ? null : await server.indexMarks(wanted.id);
    if (mine !== turn.current) return;
    setFiles(all);
    setMarks(now);
  };
  const load = useRef(() => Promise.resolve());
  useEffect(() => {
    load.current = () => run(read);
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
        {code !== null ? (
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
        ) : files !== null && file === null ? (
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
            {...{ marks, subjects }}
            onLook={() => void load.current()}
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
  /** To read the marks again. */
  onLook: () => void;
  onChanged: () => Promise<void>;
}) {
  const { marks, subjects, onLook, onChanged } = props;
  const { user_key } = useMe();
  const { change, error: failure, uncertain, reload, clearError } = useOutline();
  const [kept, setKept] = useState(() => keptFor(user_key, marks.id));
  const update = (more: Partial<Kept>) => {
    const now = { ...keptFor(user_key, marks.id), ...more };
    keep(user_key, marks.id, now);
    setKept(now);
  };
  const [asks, setAsks] = useState<NameChoice[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [news, setNews] = useState<{ words: string; step: changes.Step | null } | null>(null);
  const [isNothing, setNothing] = useState(false);
  const [isOpen, setOpen] = useState(false);
  const line = useRef<HTMLHeadingElement>(null);

  const byId = useMemo(() => new Map(subjects.map((one) => [one.id, one])), [subjects]);
  const subjectOf = (id: number) => byId.get(id) ?? null;
  const done = marks.names.filter((name) => isDone(name, subjectOf));
  const open = marks.names.filter((name) => !done.includes(name));
  const choiceFor = (name: MarkedName): Choice => {
    const choice = kept.choices.get(name.name) ?? proposed(name);
    const id = recordIn(choice);
    // One that is no longer offered is chosen by nobody.
    return id === null || name.subject_ids.includes(id) ? choice : proposed(name);
  };
  const chosen = open.filter((name) => choiceFor(name) !== "");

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
        if (content === null) return { name: name.name, subject_id: recordIn(choice) ?? 0 };
        const key = keyFor(user_key, marks.id, name.name, choice);
        return { name: name.name, new: { key, ...content }, seen: name.subject_ids };
      }),
    );
  };
  const make = async (names: NameChoice[]) => {
    setAsks(null);
    setNews(null);
    setBusy(true);
    let made: changes.TakenOver | null = null;
    const outcome = await change(
      changes.takeOver(marks.id, names, (one) => {
        made = one;
      }),
    );
    if (outcome !== null) {
      forgetKeys();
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
      const tags = changes.tagsLeft(outcome.after) ?? "The tags are off again.";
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
              onChoose={(choice) => {
                setNothing(false);
                update({ choices: new Map([...kept.choices, [name.name, choice]]) });
              }}
            />
          ))}
        </ul>
        {open.length > 0 && go}
      </section>
      {done.length > 0 && (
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
              Done: {counted(done.length, "name")}
              <Icon name={isOpen ? "down" : "right"} />
            </button>
          </h2>
          {isOpen && (
            <ul className="import-list">
              {done.map((name) => (
                <Row key={name.name} {...shown(name)} choice={proposed(name)} onChoose={null} />
              ))}
            </ul>
          )}
        </section>
      )}
      {asks !== null && (
        <Asks
          {...{ names: chosen, choices: asks, subjectOf }}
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
  const { records, tags, pointers, full } = made;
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
  ].join(" ");
}

function Row(props: {
  name: MarkedName;
  choice: Choice;
  /** Null if there is nothing left to choose. */
  onChoose: ((choice: Choice) => void) | null;
  subjectOf: (id: number) => Subject | null;
  isShown: boolean;
  onShow: (isShown: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const { name, choice, onChoose, subjectOf, isShown, onShow, onOpen } = props;
  const { places, sees, lost } = name;
  const id = useId();
  const recordId = recordIn(choice);
  const record = recordId === null ? null : subjectOf(recordId);
  const offered = name.subject_ids.flatMap((one) => subjectOf(one) ?? []);
  const subs = [...new Set(places.map(({ sub }) => sub).filter(Boolean))];
  const without = places.filter(({ why }) => why !== null).length;
  const content = newContent(name.name, choice);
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
            {onChoose === null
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
        {without > 0 && (
          <p>
            {`${counted(without, "place")} ${without === 1 ? "gets" : "get"} no tag. Show the places to see why.`}
          </p>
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
              {newOnes.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <Icon name="down" />
          </span>
          <div id={`${id}-help`} className="quiet">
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
                <Place key={at} {...{ place, onOpen, record }} id={`mark-${name.name}-${at}`} />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

const withArticle = (kind: string) =>
  /^[aeiou]/i.test(kind) ? `an ${kind.toLowerCase()}` : `a ${kind.toLowerCase()}`;

function Place(props: {
  id: string;
  place: MarkedPlace;
  record: Subject | null;
  onOpen: (id: string) => void;
}) {
  const { id, place, record, onOpen } = props;
  const { before, words, after, sub, piece, where, tagged } = place;
  const link = linkToPlace(place);
  const sentence = (
    <span dir="auto" className="find-words">
      {before}
      {words !== "" && <mark>{words}</mark>}
      {after}
    </span>
  );
  const about = [
    ...(piece === null
      ? [whyWords(place)]
      : [`In “${numbered({ title: piece.title, number: piece.chapter })}”`]),
    ...(where === "footnote" ? ["In a footnote"] : []),
    ...(sub === "" ? [] : [`Subheading “${sub}”`]),
    ...(record !== null && tagged.includes(record.id) ? ["It has its tag"] : []),
  ].join(" · ");
  return (
    <li className="find-place">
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

/** Asks once more, with how many of each there will be. */
function Asks(props: {
  names: MarkedName[];
  choices: NameChoice[];
  subjectOf: (id: number) => Subject | null;
  onYes: () => void;
  onClose: () => void;
}) {
  const { names, choices, subjectOf, onYes, onClose } = props;
  const made = { person: 0, place: 0, thing: 0, known: 0, tags: 0, pointers: 0 };
  choices.forEach((choice, at) => {
    const name = names[at];
    if (name === undefined) return;
    if ("new" in choice) made[choice.new.kind] += 1;
    else made.known += 1;
    const { tags, sees } = leftFor(name, "new" in choice ? null : subjectOf(choice.subject_id));
    made.tags += tags.length;
    made.pointers += sees.length;
  });
  const { person, place, thing, known, tags, pointers } = made;
  const all = [
    [person, counted(person, "new person", "new people")],
    [place, counted(place, "new place")],
    [thing, counted(thing, "new thing")],
    [known, `${counted(known, "name")} that ${known === 1 ? "is" : "are"} in your list already`],
    [tags, `${counted(tags, "tag")} in the chapters`],
    [
      pointers,
      pointers === 1
        ? "1 other name, with its pointer in the index"
        : `${count(pointers)} other names, with their pointers in the index`,
    ],
  ] as const;
  const isOne = choices.length === 1;
  return (
    <Dialog calm title={isOne ? "Add this name?" : "Add these names?"} onClose={onClose}>
      <ul className="import-open">
        {all.flatMap(([many, words]) => (many > 0 ? [<li key={words}>{words}</li>] : []))}
      </ul>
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
