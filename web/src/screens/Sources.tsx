import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { draftsOf, isOnlyHere, type Draft } from "../sources/drafts";
import { useBookNotes } from "../sources/bookNotes";
import { contentOf } from "../sources/form";
import { kinds } from "../sources/kinds";
import { Needed } from "../sources/Needed";
import { searchSources } from "../sources/search";
import { useSources } from "../sources/SourcesProvider";
import type { Edition, Kind, Source } from "../sources/types";
import { lineFor, titleOf } from "../sources/words";
import { Button, ButtonLink } from "../ui/Button";
import { Download } from "../ui/Download";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { may } from "../writing/places";
import { count, counted } from "../writing/words";

const none: Source[] = [];

export function Sources() {
  const { role } = useMe();
  return may(role, "work in a chapter") ? <WithClaims /> : <List />;
}

/** The sources wait for the claims so long, and no longer. */
const CLAIMS_MS = 1_000;

function WithClaims() {
  const book = useBookNotes();
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setLate(true);
    }, CLAIMS_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  // With the sources at once, or those would move down when the claims come.
  const waits = book.notes === null && book.error === null && !isLate;
  return <List claims={<Needed book={book} />} waits={waits} />;
}

function List({ claims, waits = false }: { claims?: ReactNode; waits?: boolean }) {
  const { user_key, role } = useMe();
  const shared = useSources();
  const { sources, error, reload, narrowed, narrow, news, tell, putBack } = shared;
  const undoing = useAction();
  const id = useId();
  const drafts = useDrafts(user_key);
  const unsaved = useMemo(
    () => new Set(role === "reviewer" ? [] : drafts.map(({ source }) => source)),
    [drafts, role],
  );
  // Which row to go to, once it is there.
  const wanted = useRef<number | null>(null);
  useEffect(() => {
    const row =
      wanted.current === null ? null : document.getElementById(`source-${wanted.current}`);
    if (row === null) return;
    wanted.current = null;
    row.focus();
  });
  // What it says is about this visit.
  const forget = useRef(tell);
  useEffect(() => {
    forget.current = tell;
  });
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
      // StrictMode takes it away and back at once.
      queueMicrotask(() => {
        if (isGone.current) forget.current(null);
      });
    };
  }, []);

  const words = useDeferredValue(narrowed.words);
  const all = useMemo(() => sources?.filter(({ removed }) => !removed) ?? none, [sources]);
  const removed = useMemo(() => sources?.filter(({ removed }) => removed) ?? none, [sources]);
  const found = useMemo(
    () =>
      searchSources(
        all.filter(({ kind }) => narrowed.kind === "" || kind === narrowed.kind),
        words,
      ),
    [all, words, narrowed.kind],
  );
  const mayChange = role !== "reviewer";
  const isAdmin = role === "admin";

  if (sources === null || (waits && error === null))
    return (
      <Layout menu account>
        <div className="sources">
          {error === null ? (
            <p className="loading" role="status">
              Opening the sources
            </p>
          ) : (
            <>
              <Title>Sources</Title>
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
      const source = await putBack(one);
      narrow({ words: "", kind: "" }); // or it might not be among those that are shown
      wanted.current = one;
      tell({ words: `“${titleOf(source)}” is back in the list.` });
    });
  const isNarrowed = found.length < all.length;
  const undo = news?.undo;
  return (
    <Layout menu account>
      <div className="sources">
        <div className="sources-head">
          <Title>Sources</Title>
          {mayChange && all.length > 0 && (
            <ButtonLink kind="main" to="/sources/new">
              Add a source
            </ButtonLink>
          )}
        </div>
        {error !== null && (
          <Notice tone="attention">
            <p>This list may be out of date. {messageFor(error)}</p>
          </Notice>
        )}
        {mayChange && drafts.length > 0 && (
          <Unsaved {...{ drafts, sources }} isLost={isOnlyHere(user_key)} />
        )}
        {mayChange && <ComingIn />}
        {claims}
        {all.length === 0 ? (
          <div className="first-chapter">
            <p className="lead">
              This is the list of the books, articles, letters, sermons, and other sources that your
              book rests on. {mayChange ? "Add each one once" : "Each one is added once"}, and its
              footnotes and its place in the bibliography are written for you.
            </p>
            {mayChange && (
              <div className="actions">
                <ButtonLink kind="main" to="/sources/new">
                  Add a source
                </ButtonLink>
                <ButtonLink to="/sources/zotero">Bring in sources from Zotero</ButtonLink>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="source-narrow" role="search">
              <div className="field">
                <label htmlFor={`${id}-words`}>Find a source</label>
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
                  Any words from its title, names, year, or your notes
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
                    {Object.entries(kinds).map(([kind, { label }]) => (
                      <option key={kind} value={kind}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <Icon name="down" />
                </span>
              </div>
            </div>
            <p className="sources-count" role="status">
              {isNarrowed
                ? `${counted(found.length, "source")} of ${all.length}`
                : counted(all.length, "source")}
            </p>
            {found.length === 0 ? (
              <div className="source-none-found">
                <p>
                  No source {narrowed.kind !== "" && "of this kind "}
                  {words.trim() !== "" && "has all of these words"}
                  {words.trim() === "" && "is in the list yet"}.
                </p>
                <Button
                  onClick={() => {
                    narrow({ words: "", kind: "" });
                    document.getElementById(`${id}-words`)?.focus();
                  }}
                >
                  Show all sources
                </Button>
              </div>
            ) : (
              <SourceTable sources={found} unsaved={unsaved} />
            )}
          </>
        )}
        {isAdmin && removed.length > 0 && (
          <Removed
            {...{ sources: removed, unsaved, busy: undoing.busy }}
            putBack={(one) => void bringBack(one)}
          />
        )}
        {mayChange && all.length > 0 && <WithZotero />}
        {isAdmin && <ChooseEdition />}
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

/** What is typed and not saved, also in the other windows of this browser. */
function useDrafts(user: string): Draft[] {
  const [drafts, setDrafts] = useState(() => draftsOf(user));
  useEffect(() => {
    const look = () => {
      setDrafts(draftsOf(user));
    };
    window.addEventListener("storage", look);
    return () => {
      window.removeEventListener("storage", look);
    };
  }, [user]);
  return drafts;
}

function Unsaved(props: { drafts: Draft[]; sources: Source[]; isLost: boolean }) {
  const { drafts, sources, isLost } = props;
  return (
    <section className="source-begun" aria-labelledby="unsaved-title">
      <h2 id="unsaved-title">Not saved yet</h2>
      <p className="quiet">
        {isLost
          ? "This browser cannot keep it, so it is lost when this window closes. Open it to save it."
          : "What you typed is kept in this browser. Open it to go on."}
      </p>
      <ul>
        {drafts.map(({ key, source: id, form }) => {
          const source = sources.find((one) => one.id === id);
          const content = contentOf(form, source?.fields);
          const what =
            id === null
              ? "A new source"
              : source === undefined
                ? "Changes to a source that is no longer there"
                : source.removed
                  ? "Changes to a source that was removed"
                  : "Changes to a source in the list";
          return (
            <li key={key}>
              <Link
                className="link link-tall"
                to={`/sources/${id ?? "new"}?draft=${key}`}
                dir="auto"
              >
                {titleOf(content)}
              </Link>
              <span className="quiet">
                {what} · {kinds[form.kind].label}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The roles are said again, as the look of the rows takes them away. */
function SourceTable(props: { sources: Source[]; unsaved: ReadonlySet<number | null> }) {
  const { sources, unsaved } = props;
  return (
    <table role="table" className="source-table" aria-label="Sources">
      <thead role="rowgroup">
        <tr role="row">
          {["Author", "Title", "Kind", "Year"].map((name) => (
            <th key={name} role="columnheader" scope="col">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {sources.map((source) => {
          const { who, what, when } = lineFor(source);
          return (
            <tr key={source.id} role="row">
              <td role="cell" className="source-who" dir="auto">
                {who}
              </td>
              <td role="cell" className="source-what">
                <Link id={`source-${source.id}`} to={`/sources/${source.id}`} dir="auto">
                  {what}
                </Link>
                {unsaved.has(source.id) && (
                  <span className="source-unsaved">Changes not saved yet</span>
                )}
              </td>
              <td role="cell" className="source-kind">
                {kinds[source.kind].label}
              </td>
              <td role="cell" className="source-when">
                {when}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Removed(props: {
  sources: Source[];
  unsaved: ReadonlySet<number | null>;
  busy: boolean;
  putBack: (id: number) => void;
}) {
  const { sources, unsaved, busy, putBack } = props;
  const [open, setOpen] = useState(false);
  const inOrder = useMemo(() => searchSources(sources, ""), [sources]);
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
        <span>{counted(sources.length, "source")}</span>
        <span className="quiet">
          Out of the list, but kept. Footnotes that use them stay right.
        </span>
      </div>
      {open && (
        <ul className="trash-list source-removed-list">
          {inOrder.map((source) => {
            const { who, what, when } = lineFor(source);
            return (
              <li key={source.id}>
                <div>
                  <Link className="link" to={`/sources/${source.id}`} dir="auto">
                    {what}
                  </Link>
                  <span className="quiet">
                    {[who, kinds[source.kind].label, when].filter(Boolean).join(" · ")}
                  </span>
                  {unsaved.has(source.id) && (
                    <span className="source-unsaved">Changes not saved yet</span>
                  )}
                </div>
                <button
                  type="button"
                  className="link-button"
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    putBack(source.id);
                  }}
                >
                  Put back <span className="sr-only">{what}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** While a file from Zotero is being brought in, or has stopped half way. */
function ComingIn() {
  const { fromZotero } = useSources();
  const now = useSyncExternalStore(fromZotero.subscribe, fromZotero.now);
  const { is, isAtWork, looked, total, made, wanted } = now;
  if (is !== "looking" && is !== "bringing") return null;
  return (
    <Notice tone={isAtWork ? "info" : "attention"}>
      <p role="status">
        {is === "looking"
          ? `${count(looked)} of ${count(total)} sources from Zotero are read.`
          : `${count(made.size)} of ${count(wanted)} sources from Zotero are in.`}
        {!isAtWork && " It has stopped."}{" "}
        <Link className="link" to="/sources/zotero">
          {isAtWork ? "See how far it is" : "See why"}
        </Link>
      </p>
    </Notice>
  );
}

function WithZotero() {
  return (
    <section className="source-zotero" aria-labelledby="zotero-title">
      <h2 id="zotero-title">Zotero</h2>
      <p className="quiet">
        The file for Zotero has all of your sources and your notes to yourself. To read it, open the
        File menu in Zotero and choose Import. Zotero adds everything in it anew, also what it has
        already, so it is meant for an empty library, or for another computer.
      </p>
      <div className="actions">
        <ButtonLink to="/sources/zotero">Bring in sources from Zotero</ButtonLink>
        <Download path="/sources/zotero" message={messageFor}>
          Download them for Zotero
        </Download>
      </div>
    </section>
  );
}

const editions: { edition: Edition; label: string }[] = [
  { edition: "18", label: "18th, the current one" },
  { edition: "17", label: "17th" },
];

function ChooseEdition() {
  const { edition, setEdition } = useSources();
  const { busy, error, run } = useAction();
  const [chosen, setChosen] = useState<Edition | null>(null);
  const choose = (one: Edition) => {
    if (busy) return;
    setChosen(one);
    void run(() => setEdition(one)).then(() => {
      setChosen(null);
    });
  };
  return (
    <fieldset className="source-edition" aria-busy={busy}>
      <legend>Edition of the Chicago Manual</legend>
      <div className="source-edition-rows">
        <p id="edition-about" className="quiet">
          The 17th names the city of a book’s publisher, and the 18th no longer does.
        </p>
        <div className="source-edition-choices">
          {editions.map((one) => (
            <label key={one.edition} className="tick">
              <input
                type="radio"
                name="edition"
                aria-describedby="edition-about"
                checked={(chosen ?? edition) === one.edition}
                onChange={() => {
                  choose(one.edition);
                }}
              />
              {one.label}
            </label>
          ))}
        </div>
        {error !== null && (
          <Notice tone="error">
            <p>The edition was not changed. {messageFor(error)}</p>
          </Notice>
        )}
      </div>
    </fieldset>
  );
}
