/** Who is related to the person of this page. Each link is kept once, and read from both sides. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { useSingleEnter } from "../held";
import { messageFor } from "../messages";
import { codeOf, isEnded, useMe } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { Finder, Maker } from "../writing/tags/TagDialog";
import { endIn } from "./search";
import { subjectsServer } from "./server";
import { useSubjects } from "./SubjectsProvider";
import type { FamilyLink, StoredLink, Subject } from "./types";
import { useReading } from "./useReading";
import { spoken, turned } from "./words";

/** What someone can be to the person of the page. */
const relations = {
  parent: { label: "Parent", title: "Add a parent of" },
  child: { label: "Child", title: "Add a child of" },
  spouse: { label: "Husband or wife", title: "Add the husband or wife of" },
  sibling: { label: "Brother or sister", title: "Add a brother or sister of" },
  other: { label: "Someone else", title: "Add someone else to the family of" },
} as const;
type Relation = keyof typeof relations;
const order = Object.keys(relations) as Relation[];

const WORDS_LENGTH = 200;

interface Relative {
  link: FamilyLink;
  relation: Relation;
  subject: Subject;
  /** Said before and after the name. */
  before: string;
  after: string;
}

/** The links of one, as they are read on the page of that one. */
export function relativesOf(links: FamilyLink[], all: Subject[], id: number): Relative[] {
  const found = links.flatMap((link): Relative[] => {
    const { from_id, to_id, kind, words } = link;
    if (from_id !== id && to_id !== id) return [];
    const isFrom = from_id === id;
    const subject = endIn(all, isFrom ? to_id : from_id);
    // One that is not in the list yet, or that was merged into this one a moment ago.
    if (subject === null || subject.id === id) return [];
    const one = { link, subject, after: "" };
    switch (kind) {
      case "parent":
        return [
          isFrom
            ? { ...one, relation: "child", before: "Parent of" }
            : { ...one, relation: "parent", before: "Child of" },
        ];
      case "spouse":
        return [{ ...one, relation: "spouse", before: "Married to" }];
      case "sibling":
        return [{ ...one, relation: "sibling", before: "Brother or sister of" }];
      case "other":
        return [
          isFrom
            ? {
                ...one,
                relation: "other",
                before: `${words.charAt(0).toUpperCase()}${words.slice(1)}`,
              }
            : { ...one, relation: "other", before: "", after: `is ${words} this person` },
        ];
    }
  });
  return found.sort((a, b) => order.indexOf(a.relation) - order.indexOf(b.relation));
}

const inWords = ({ before, subject, after }: Relative) =>
  [before, subject.name, after].filter(Boolean).join(" ");

interface Taken {
  links: StoredLink[];
  /** The newest link that was there then. */
  newest: number;
  words: string;
}

interface Props {
  subject: Subject;
  all: Subject[];
}

export function Family({ subject, all }: Props) {
  const { user_key } = useMe();
  const { reload } = useSubjects(false);
  const [server] = useState(() => subjectsServer(user_key));
  // A merge changes between whom the links are.
  const merged = all.flatMap(({ id, merged_into }) => (merged_into === null ? [] : [id])).join();
  const { data, hasFailed, again, put } = useReading(async () => {
    const { links } = await server.links();
    // One that was made in another place meanwhile.
    const known = new Set(all.map(({ id }) => id));
    if (links.some(({ from_id, to_id }) => !known.has(from_id) || !known.has(to_id)))
      await reload();
    return links;
  }, merged);
  const { busy, error, run } = useAction();
  const [adding, setAdding] = useState<Relation | null>(null);
  /** What was taken off last. */
  const [taken, setTaken] = useState<Taken | null>(null);
  const undo = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone by then. Before the screen is painted, so that no key that
  // is pressed at once goes nowhere.
  useLayoutEffect(() => {
    if (taken !== null) undo.current?.querySelector("button")?.focus();
  }, [taken]);
  const add = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const toStart = () => (add.current?.querySelector("button") ?? title.current)?.focus();
  /** What was refused may be so because of what someone did in another place. */
  const orAgain = async <T,>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (cause) {
      if (!isEnded(codeOf(cause))) {
        again();
        void reload();
      }
      throw cause;
    }
  };
  const relatives = relativesOf(data ?? [], all, subject.id);
  const canChange = !subject.removed;
  // Someone may have said since that it is no person. The links are still there to be seen.
  if (
    relatives.length === 0 &&
    taken === null &&
    (subject.kind !== "person" || (!canChange && data !== null))
  )
    return null;
  return (
    <section className="source-cited" aria-labelledby="family-title">
      <h2 ref={title} id="family-title" tabIndex={-1}>
        Family
      </h2>
      {hasFailed && (
        <div className="source-claims-failed">
          <p>
            {data === null
              ? "The family could not be read."
              : "This may be out of date, as the family could not be read again."}
          </p>
          <Button onClick={again}>Try again</Button>
        </div>
      )}
      {data === null && !hasFailed && <p className="quiet">Looking for the family</p>}
      {relatives.length > 0 && (
        <ul>
          {relatives.map((one) => (
            <li key={one.link.id} className="family-link">
              <span>
                {one.before && <span dir="auto">{one.before} </span>}
                <Link className="link link-tall" to={`/people/${one.subject.id}`} dir="auto">
                  {one.subject.name}
                </Link>
                {one.after && <span dir="auto"> {one.after}</span>}
                {one.subject.removed && <span className="quiet"> removed</span>}
              </span>
              {canChange && (
                <button
                  type="button"
                  className="link-button"
                  aria-disabled={busy || undefined}
                  onClick={() =>
                    void run(async () => {
                      const { links, taken, newest } = await orAgain(server.unlink(one.link.id));
                      put(links);
                      setTaken({ links: taken, newest, words: inWords(one) });
                      if (taken.length === 0) toStart();
                    })
                  }
                >
                  Take off <span className="sr-only">{inWords(one)}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div ref={undo} role="status">
        {taken !== null && (
          <p>
            <span dir="auto">{`“${taken.words}” was taken off.`}</span>
            {/* None if someone else took it off a moment before. */}
            {taken.links.length > 0 && (
              <button
                type="button"
                className="link-button"
                aria-disabled={busy || undefined}
                onClick={() =>
                  void run(async () => {
                    put((await orAgain(server.putLinksBack(taken.links, taken.newest))).links);
                    setTaken(null);
                    toStart();
                  })
                }
              >
                Undo
              </button>
            )}
          </p>
        )}
      </div>
      {error !== null && (
        <Notice tone="error">
          <p>{messageFor(error)}</p>
        </Notice>
      )}
      {canChange && subject.kind === "person" && (
        <div ref={add} className="fact-add" role="group" aria-labelledby="family-add">
          <span id="family-add" className="quiet">
            Add to the family:
          </span>
          {order.map((relation) => (
            <button
              key={relation}
              type="button"
              className="link-button"
              onClick={() => {
                setAdding(relation);
              }}
            >
              {relations[relation].label}
            </button>
          ))}
        </div>
      )}
      {adding !== null && (
        <AddRelative
          relation={adding}
          subject={subject}
          onAdd={async (link) => {
            put((await orAgain(server.link(link))).links);
            setTaken(null);
            setAdding(null);
          }}
          onClose={() => {
            setAdding(null);
          }}
        />
      )}
    </section>
  );
}

function AddRelative(props: {
  relation: Relation;
  subject: Subject;
  onAdd: (link: StoredLink) => Promise<void>;
  onClose: () => void;
}) {
  const { relation, subject, onAdd, onClose } = props;
  const { subjects, error: unread, busy: reads, reload } = useSubjects();
  const { error, run, clear } = useAction();
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState("");
  const [isMissing, setMissing] = useState(false);
  const [isMaking, setMaking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const name = spoken(subject.name);
  useSingleEnter(isMaking ? "make" : "find");
  const toWords = () => box.current?.querySelector("input")?.focus();
  useEffect(toWords, []); // after the field to find someone took it
  const isSaid = () => {
    if (relation !== "other" || words.trim() !== "") return true;
    setMissing(true);
    toWords();
    return false;
  };
  const pick = ({ id }: Subject) => {
    if (!isSaid()) return;
    const [from_id, to_id] = relation === "parent" ? [id, subject.id] : [subject.id, id];
    void run(() =>
      onAdd({
        ...{ from_id, to_id, kind: relation === "child" ? "parent" : relation },
        words: relation === "other" ? words.replaceAll(/\s+/g, " ").trim() : "",
      }),
    );
  };
  return (
    <Dialog title={`${relations[relation].title} ${name}`} onClose={onClose}>
      {relation === "other" && (
        <div ref={box}>
          <Field
            label={`What ${name} is to them`}
            hint="As in “godmother of” or “cousin of”"
            dir="auto"
            autoComplete="off"
            maxLength={WORDS_LENGTH}
            value={words}
            error={isMissing ? "Write first what they are to each other." : null}
            onChange={(now) => {
              setWords(now);
              setMissing(false);
            }}
          />
        </div>
      )}
      {isMaking ? (
        <Maker
          kind="person"
          name={turned(typed.trim())}
          save="Save and add"
          onBack={() => {
            clear();
            setMaking(false);
          }}
          onMade={pick}
        />
      ) : (
        <Finder
          subjects={subjects?.filter(({ id }) => id !== subject.id) ?? null}
          only="person"
          {...{ typed, setTyped, onClose }}
          busy={reads}
          failed={subjects === null && unread !== null && !reads}
          onAgain={() => void reload()}
          onPick={pick}
          onMake={() => {
            if (isSaid()) setMaking(true);
          }}
        />
      )}
      {error !== null && (
        <p role="alert" className="field-error">
          {messageFor(error)}
        </p>
      )}
    </Dialog>
  );
}
