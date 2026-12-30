import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { useDrafts } from "../forms/useDrafts";
import { useForThisVisit } from "../forms/useForThisVisit";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { isOnlyHere, subjectDrafts, type Draft } from "../subjects/drafts";
import { isListed, searchSubjects } from "../subjects/search";
import { useSubjects } from "../subjects/SubjectsProvider";
import type { Kind, Subject } from "../subjects/types";
import { kindLabels, kindOf } from "../subjects/words";
import { importServer } from "../transfer/server";
import { Button, ButtonLink } from "../ui/Button";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOnce } from "../useOnce";
import { count } from "../writing/words";

const none: Subject[] = [];
const area = "People and places";
const kindChoices: [Kind, string][] = [
  ["person", "People"],
  ["place", "Places"],
  ["thing", "Things"],
];

const add = (
  <ButtonLink kind="main" to="/people/new">
    Add a person, place, or thing
  </ButtonLink>
);

/** /people */
export function People() {
  const { user_key, role } = useMe();
  const shared = useSubjects();
  const { subjects, error, reload, narrowed, narrow, news, tell, putBack } = shared;
  const undoing = useAction();
  const id = useId();
  const drafts = useDrafts(subjectDrafts, user_key);
  const unsaved = useMemo(() => new Set(drafts.map(({ subject }) => subject)), [drafts]);
  // Which row to go to, once it is there.
  const wanted = useRef<number | null>(null);
  useEffect(() => {
    const row =
      wanted.current === null ? null : document.getElementById(`subject-${wanted.current}`);
    if (row === null) return;
    wanted.current = null;
    row.focus();
  });
  useForThisVisit(tell);
  // Whether a Word file is in the book. Without an answer there is no link, and all else is here.
  const [hasFile, setHasFile] = useState(false);
  useOnce(() => {
    importServer(user_key)
      .inTheBook()
      .then(
        (files) => {
          setHasFile(files.length > 0);
        },
        () => undefined,
      );
  }, role === "admin");

  const words = useDeferredValue(narrowed.words);
  const all = useMemo(() => subjects?.filter(isListed) ?? none, [subjects]);
  const removed = useMemo(() => subjects?.filter(({ removed }) => removed) ?? none, [subjects]);
  const found = useMemo(
    () =>
      searchSubjects(
        all.filter(({ kind }) => narrowed.kind === "" || kind === narrowed.kind),
        words,
        { notes: true },
      ),
    [all, words, narrowed.kind],
  );

  if (subjects === null)
    return (
      <Layout menu account>
        <div className="sources">
          {error === null ? (
            <p className="loading" role="status">
              Opening the list
            </p>
          ) : (
            <>
              <Title>{area}</Title>
              <Notice tone="error">
                <p>{messageFor(error)}</p>
              </Notice>
              <div className="actions">
                <Button onClick={() => void reload()}>Try again</Button>
              </div>
            </>
          )}
        </div>
      </Layout>
    );

  const bringBack = (one: number) =>
    undoing.run(async () => {
      tell(null);
      const { name } = await putBack(one);
      narrow({ words: "", kind: "" }); // or it might not be among those that are shown
      wanted.current = one;
      tell({ words: `“${name}” is back in the list.` });
    });
  const marks = hasFile && (
    <Link className="link link-tall" to="/people/index-marks">
      Index marks from Word
    </Link>
  );
  const kind = narrowed.kind === "" ? null : kindLabels[narrowed.kind].toLowerCase();
  const undo = news?.undo;
  return (
    <Layout menu account>
      <div className="sources people">
        <div className="sources-head">
          <Title>{area}</Title>
          {all.length > 0 && (
            <div className="people-ways">
              {marks}
              <Link className="link link-tall" to="/people/mentions">
                Find mentions
              </Link>
              {add}
            </div>
          )}
        </div>
        {error !== null && (
          <Notice tone="attention">
            <p>This list may be out of date. {messageFor(error)}</p>
          </Notice>
        )}
        {drafts.length > 0 && <Unsaved {...{ drafts, subjects }} isLost={isOnlyHere(user_key)} />}
        {all.length === 0 ? (
          <div className="first-chapter">
            <p className="lead">
              This is the list of the people and places in your book, and of things such as
              churches, events, and ministries. Add each one once, with its name as an index prints
              it, its other names, and your private notes about it.
            </p>
            <div className="actions">
              {add}
              {marks}
            </div>
          </div>
        ) : (
          <>
            <div className="source-narrow" role="search">
              <div className="field">
                <label htmlFor={`${id}-words`}>Find a person, place, or thing</label>
                <input
                  id={`${id}-words`}
                  type="search"
                  autoComplete="off"
                  spellCheck={false}
                  dir="auto"
                  aria-describedby={`${id}-words-help`}
                  value={narrowed.words}
                  onChange={(event) => {
                    narrow({ ...narrowed, words: event.target.value });
                  }}
                />
                <p id={`${id}-words-help`} className="quiet">
                  Any words from its names or your private notes
                </p>
              </div>
              <div className="field">
                <label htmlFor={`${id}-kind`}>Kind</label>
                <span className="source-select">
                  <select
                    id={`${id}-kind`}
                    value={narrowed.kind}
                    onChange={(event) => {
                      narrow({ ...narrowed, kind: event.target.value as Kind | "" });
                    }}
                  >
                    <option value="">All kinds</option>
                    {kindChoices.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <Icon name="down" />
                </span>
              </div>
            </div>
            <p className="sources-count" role="status">
              {found.length < all.length && `${count(found.length)} of `}
              {count(all.length)} in the list
            </p>
            {found.length === 0 ? (
              <div className="source-none-found">
                <p>
                  {words.trim() === ""
                    ? `There is no ${kind ?? "one"} in the list yet.`
                    : `${kind === null ? "Nothing" : `No ${kind}`} in the list has all of these words.`}
                </p>
                <Button
                  onClick={() => {
                    narrow({ words: "", kind: "" });
                    document.getElementById(`${id}-words`)?.focus();
                  }}
                >
                  Show all
                </Button>
              </div>
            ) : (
              <PeopleTable subjects={found} unsaved={unsaved} />
            )}
          </>
        )}
        {role === "admin" && removed.length > 0 && (
          <Removed
            {...{ subjects: removed, unsaved, busy: undoing.busy }}
            putBack={(one) => void bringBack(one)}
          />
        )}
      </div>
      <Float
        error={undoing.error === null ? null : messageFor(undoing.error)}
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

function Unsaved(props: { drafts: Draft[]; subjects: Subject[]; isLost: boolean }) {
  const { drafts, subjects, isLost } = props;
  const aboutIt = (id: number | null) => {
    if (id === null) return "New";
    const subject = subjects.find((one) => one.id === id);
    if (subject === undefined) return "Changes to one that is no longer there";
    if (subject.removed) return "Changes to one that was removed";
    if (subject.merged_into !== null) return "Changes to one that was merged into another";
    return "Changes to one in the list";
  };
  return (
    <section className="source-begun" aria-labelledby="unsaved-title">
      <h2 id="unsaved-title">Not saved yet</h2>
      <p className="quiet">
        {isLost
          ? "This browser cannot keep it, so it is lost when this window closes. Open it to save it."
          : "What you typed is kept in this browser. Open it to go on."}
      </p>
      <ul>
        {drafts.map(({ key, subject, form }) => (
          <li key={key}>
            <Link
              className="link link-tall"
              to={`/people/${subject ?? "new"}?draft=${key}`}
              dir="auto"
            >
              {form.name.trim() || "No name yet"}
            </Link>
            <span className="quiet">
              {aboutIt(subject)} · {kindOf(form)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The roles are said again, as the look of the rows takes them away. */
function PeopleTable(props: { subjects: Subject[]; unsaved: ReadonlySet<number | null> }) {
  const { subjects, unsaved } = props;
  return (
    <table role="table" className="source-table people-table" aria-label={area}>
      <thead role="rowgroup">
        <tr role="row">
          {["Name", "Other names", "Kind"].map((name) => (
            <th key={name} role="columnheader" scope="col">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {subjects.map((subject) => (
          <tr key={subject.id} role="row">
            <td role="cell" className="source-what">
              <Link id={`subject-${subject.id}`} to={`/people/${subject.id}`} dir="auto">
                {subject.name}
              </Link>
              {unsaved.has(subject.id) && (
                <span className="source-unsaved">Changes not saved yet</span>
              )}
            </td>
            <td role="cell" className="source-who" dir="auto">
              {subject.others.map(({ name }) => name).join("; ")}
            </td>
            <td role="cell" className="source-kind">
              {kindOf(subject)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Removed(props: {
  subjects: Subject[];
  unsaved: ReadonlySet<number | null>;
  busy: boolean;
  putBack: (id: number) => void;
}) {
  const { subjects, unsaved, busy, putBack } = props;
  const [open, setOpen] = useState(false);
  const inOrder = useMemo(() => searchSubjects(subjects, ""), [subjects]);
  return (
    <section className="below below-trash" aria-labelledby="removed-title">
      <div className="below-head">
        <h2 id="removed-title">
          <button
            type="button"
            className="below-open"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
            }}
          >
            Removed
            <Icon name={open ? "down" : "right"} />
          </button>
        </h2>
        <span>{count(subjects.length)}</span>
        <span className="quiet">Out of the list, but kept.</span>
      </div>
      {open && (
        <ul className="trash-list source-removed-list">
          {inOrder.map((subject) => (
            <li key={subject.id}>
              <div>
                <Link className="link" to={`/people/${subject.id}`} dir="auto">
                  {subject.name}
                </Link>
                <span className="quiet">{kindOf(subject)}</span>
                {unsaved.has(subject.id) && (
                  <span className="source-unsaved">Changes not saved yet</span>
                )}
              </div>
              <button
                type="button"
                className="link-button"
                aria-disabled={busy || undefined}
                onClick={() => {
                  putBack(subject.id);
                }}
              >
                Put back <span className="sr-only">{subject.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
