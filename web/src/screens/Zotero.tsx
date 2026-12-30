/** Bringing in sources from Zotero: choosing the file, ticking what comes in, and what was done. */

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { zoteroMessage } from "../messages";
import { isEnded, useMe, useSession } from "../session";
import { fieldLabels, kinds, labelIn } from "../sources/kinds";
import { searchSources } from "../sources/search";
import { useSources } from "../sources/SourcesProvider";
import type { FieldName, Source } from "../sources/types";
import { lineFor, titleOf } from "../sources/words";
import type { Entry, FileNow, FromZotero } from "../sources/zotero";
import { ChooseFile } from "../transfer/Send";
import { Button, ButtonLink } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { count, counted } from "../writing/words";

export function Zotero() {
  const { fromZotero } = useSources();
  const now = useSyncExternalStore(fromZotero.subscribe, fromZotero.now);
  const props = { now, fromZotero };
  return (
    <Layout menu account>
      {now.is === "none" && <Begin {...props} />}
      {(now.is === "looking" || now.is === "bringing") && <AtWork {...props} />}
      {now.is === "choosing" && <Choosing {...props} />}
      {now.is === "done" && <Done {...props} />}
    </Layout>
  );
}

interface Props {
  now: FileNow;
  fromZotero: FromZotero;
}

/** The other formats of Zotero can be chosen too, so that it is said which one to choose there. */
const ACCEPT = ".json,.rdf,.bib,.ris,.csv,.xml,.txt,application/json";

/** The button, and what was wrong with the file that was chosen. */
function useChoosing(fromZotero: FromZotero) {
  const { busy, error, run } = useAction();
  return {
    failed: error !== null && (
      <Notice tone="error">
        <p>{zoteroMessage(error)}</p>
      </Notice>
    ),
    choose: (words: string, kind: "main" | "plain" = "plain") => (
      <ChooseFile
        {...{ accept: ACCEPT, kind, busy }}
        onFile={(file) => {
          void run(() => fromZotero.begin(file));
        }}
      >
        {words}
      </ChooseFile>
    ),
  };
}

function Begin({ fromZotero }: Props) {
  const { failed, choose } = useChoosing(fromZotero);
  return (
    <div className="column">
      <Title>Bring in sources from Zotero</Title>
      <p className="lead">
        Zotero writes your sources into a file, and you choose that file here. You are then shown
        what is in it, and nothing comes in until you say so.
      </p>
      <ol className="zotero-steps">
        <li>In Zotero, open the File menu and choose Export Library.</li>
        <li>Under Format, choose CSL JSON, and press OK.</li>
        <li>Save the file where you will find it again, and choose it here.</li>
      </ol>
      {failed}
      <div className="actions">{choose("Choose the file", "main")}</div>
      <p>
        What you wrote under Extra in Zotero becomes your notes to yourself, which are never
        printed. Summaries, tags, attached files, and collections stay in Zotero. No source that is
        here already is changed.
      </p>
    </div>
  );
}

/** While the file is looked at, and while its sources come in. */
function AtWork({ now, fromZotero }: Props) {
  const { is, isAtWork, error, name, total, looked, wanted, made } = now;
  const { failed, choose } = useChoosing(fromZotero);
  const id = useId();
  const isLooking = is === "looking";
  const [done, all] = isLooking ? [looked, total] : [made.size, wanted];
  const { state, askToSignIn } = useSession();
  // It goes on by itself once they are back.
  const isPutOff = state.status === "in" && state.expired === "later" && !isAtWork;
  const isStopped = !isAtWork && error !== null && !isEnded(error);
  // The button that made it go on is gone, and the focus with it.
  useEffect(() => {
    if (isAtWork && document.activeElement === document.body)
      document.querySelector<HTMLElement>("h1")?.focus();
  }, [isAtWork]);
  return (
    <div className="column">
      <Title>{isLooking ? "Looking through your file" : "Bringing in your sources"}</Title>
      <div className="import-progress">
        <p id={id} dir="auto">
          {name}
        </p>
        <progress aria-labelledby={id} max={all} value={done} />
        <p className="quiet" role="status">
          {`${count(done)} of ${count(all)} are ${isLooking ? "read" : "in"}.`}
        </p>
      </div>
      {isStopped && (
        <Notice tone="error">
          <p>
            {zoteroMessage(error)}
            {!isLooking && " None comes in twice."}
          </p>
        </Notice>
      )}
      {isPutOff && !isStopped && (
        <Notice tone="attention">
          <p role="status">
            You are signed out, so this has stopped. It goes on from here as soon as you are back.
            Keep this window open.
          </p>
          <Button
            kind="main"
            onClick={() => {
              askToSignIn(true);
            }}
          >
            Sign in
          </Button>
        </Notice>
      )}
      {failed}
      {!isStopped && !isPutOff && !isLooking && (
        <p>Keep this window open until all of them are in.</p>
      )}
      {(isStopped || isLooking) && (
        <div className="actions">
          {isStopped && (
            <Button kind="main" onClick={fromZotero.go}>
              Try again
            </Button>
          )}
          {choose("Choose another file")}
        </div>
      )}
    </div>
  );
}

// --- the list

/** An entry with all that the list of sources needs to show it and put it in order. */
type Row = Source & { entry: Entry };

/** Which link the person left the list by, for when they come back to it. */
const left = new WeakMap<FromZotero, string>();

function Choosing({ now, fromZotero }: Props) {
  const { name, found, twice, nothing, tooLarge, ticked } = now;
  const { sources } = useSources();
  const { failed, choose } = useChoosing(fromZotero);
  const rows = useMemo(
    () =>
      searchSources(
        [...found.values()].map((entry, id): Row => ({
          ...{ ...entry.content, id, entry },
          ...{ revision: 1, updated_at: "", removed: false },
        })),
        "",
      ) as Row[],
    [found],
  );
  const removed = useMemo(
    () => new Set(sources?.filter((one) => one.removed).map(({ id }) => id)),
    [sources],
  );
  const tick = useCallback(
    (key: string, isWanted: boolean) => {
      fromZotero.tick([key], isWanted);
    },
    [fromZotero],
  );
  const leave = useCallback(
    (key: string) => {
      left.set(fromZotero, key);
    },
    [fromZotero],
  );
  useEffect(() => {
    const key = left.get(fromZotero);
    if (key === undefined) return;
    left.delete(fromZotero);
    document.getElementById(`there-${key}`)?.focus();
  }, [fromZotero]);
  const isKnown = sources !== null;
  const known = rows.flatMap(({ entry }) => (entry.there === null ? [] : [entry.there]));
  const gone = known.filter((id) => removed.has(id)).length;
  const there = known.length - gone;
  const all = found.size;
  return (
    <div className="column">
      <Title about={name}>
        {all === 0 ? "Nothing in this file can come in" : "Choose what comes in"}
      </Title>
      <p dir="auto">
        {all === 0
          ? `No entry in “${name}” could be made into a source.`
          : `There ${all === 1 ? "is" : "are"} ${counted(all, "source")} in “${name}”.`}
        {there > 0 &&
          ` ${count(there)} of them ${isKnown ? `${there === 1 ? "seems" : "seem"} to be here already` : `${there === 1 ? "was" : "were"} here before`}, and ${there === 1 ? "is" : "are"} not ticked.`}
        {gone > 0 &&
          ` ${count(gone)} ${gone === 1 ? "was" : "were"} removed before, and ${gone === 1 ? "is" : "are"} not ticked.`}
        {twice > 0 &&
          ` ${counted(twice, "entry", "entries")} said the same as another, so each source is here once.`}
      </p>
      <Nothing {...{ nothing, tooLarge }} />
      {failed}
      <div className="actions">
        {all > 0 && (
          <>
            <Button
              onClick={() => {
                fromZotero.tick(found.keys(), true);
              }}
            >
              Tick all
            </Button>
            <Button
              onClick={() => {
                fromZotero.tick(found.keys(), false);
              }}
            >
              Tick none
            </Button>
          </>
        )}
        {choose("Choose another file")}
      </div>
      {all > 0 && (
        <>
          {/* Before the list, or every row would have to be passed on the way to it. */}
          <div className="source-save-bar">
            <div className="source-save-bar-line">
              {ticked.size > 0 && (
                <Button
                  kind="main"
                  onClick={() => {
                    fromZotero.bringIn();
                  }}
                >
                  {`Bring in ${counted(ticked.size, "source")}`}
                </Button>
              )}
              <p className="zotero-ticked quiet" role="status">
                {`${ticked.size === 0 ? "None" : count(ticked.size)} of ${count(all)} ticked`}
              </p>
            </div>
          </div>
          <ul className="zotero-list" aria-label="Sources in the file">
            {rows.map((row) => (
              <One
                key={row.entry.key}
                row={row}
                isTicked={ticked.has(row.entry.key)}
                before={
                  !isKnown
                    ? "This was in your sources before."
                    : row.entry.there !== null && removed.has(row.entry.there)
                      ? "This was in your sources, and was removed."
                      : "Already in your sources."
                }
                {...{ tick, leave }}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Only the row that is ticked is drawn again, however many there are. */
const One = memo(function One(props: {
  row: Row;
  isTicked: boolean;
  /** What is said of it if it was there. */
  before: string;
  tick: (key: string, isWanted: boolean) => void;
  leave: (key: string) => void;
}) {
  const { row, isTicked, before, tick, leave } = props;
  const { key, there, left_out } = row.entry;
  const { who, what, when } = lineFor(row);
  const lost = lostWords(row, left_out);
  const about = [
    ...(there === null ? [] : [`about-${key}`]),
    ...(lost === null ? [] : [`lost-${key}`]),
  ].join(" ");
  return (
    <li>
      <label>
        <input
          type="checkbox"
          checked={isTicked}
          aria-describedby={about === "" ? undefined : about}
          onChange={(event) => {
            tick(key, event.target.checked);
          }}
        />
        <span>
          <b dir="auto">{what}</b>{" "}
          <span className="quiet" dir="auto">
            {[who, kinds[row.kind].label, when].filter(Boolean).join(" · ")}
          </span>
        </span>
      </label>
      {there !== null && (
        <p className="zotero-there">
          <span id={`about-${key}`}>{before}</span>{" "}
          <Link
            id={`there-${key}`}
            className="link link-tall"
            to={`/sources/${there}`}
            onClick={() => {
              leave(key);
            }}
          >
            Look at it<span className="sr-only">: {what}</span>
          </Link>
        </p>
      )}
      {lost !== null && (
        <p id={`lost-${key}`} className="zotero-lost">
          {lost}
        </p>
      )}
    </li>
  );
});

/** What of a source could not be kept, in the words of its form. */
function lostWords({ kind }: Pick<Source, "kind">, left_out: string[]): string | null {
  if (left_out.length === 0) return null;
  const names = left_out.map((field) =>
    field in fieldLabels ? labelIn(kind, field as FieldName) : "Notes to yourself",
  );
  return `Not kept, or not all of it: ${names.join(", ")}.`;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="import-part" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function Nothing({ nothing, tooLarge }: Pick<FileNow, "nothing" | "tooLarge">) {
  if (nothing.length + tooLarge.length === 0) return null;
  const list = (titles: readonly string[]) => (
    <ul className="import-open">
      {titles.map((title, at) => (
        <li key={at} dir="auto">
          {title === "" ? "An entry without a title" : title}
        </li>
      ))}
    </ul>
  );
  return (
    <Part title="These cannot come in">
      {nothing.length > 0 && (
        <>
          <p>
            A source needs a title, a name, or a web address to find it by. Give them one in Zotero
            and make the file again, or add them here by hand.
          </p>
          {list(nothing)}
        </>
      )}
      {tooLarge.length > 0 && (
        <>
          <p>There is too much text in these to bring them in. Add them here by hand.</p>
          {list(tooLarge)}
        </>
      )}
    </Part>
  );
}

// --- the end

function Done({ now, fromZotero }: Props) {
  const { name, found, made } = now;
  const { role } = useMe();
  const { failed, choose } = useChoosing(fromZotero);
  const all = [...made].flatMap(([key, source]) => {
    const entry = found.get(key);
    return entry === undefined ? [] : [{ source, entry }];
  });
  const removed = all.filter(({ source }) => source.removed);
  // The server answers with the one it made for this key before, however it is now.
  const same = all.filter(({ source, entry }) => !source.removed && source.id === entry.there);
  const added = all.filter(({ source, entry }) => !source.removed && source.id !== entry.there);
  const isOne = removed.length === 1;
  const lost = added.filter(({ entry }) => entry.left_out.length > 0);
  return (
    <div className="column">
      <Title>
        {added.length === 0 ? "Nothing new came in" : `${counted(added.length, "source")} came in`}
      </Title>
      <p className="lead" dir="auto">
        {added.length > 0
          ? `${added.length === 1 ? "It is" : "They are"} from “${name}”, and ${added.length === 1 ? "is" : "are"} in your sources now. Footnotes can cite ${added.length === 1 ? "it" : "them"}.`
          : same.length === 0
            ? `What you ticked in “${name}” was removed before, so it was not added again.`
            : `Nothing you ticked in “${name}” is new.`}
      </p>
      {same.length > 0 && (
        <p>
          {`${counted(same.length, "source")} that you ticked came in from Zotero before, so nothing was added or changed for ${same.length === 1 ? "it" : "them"}.`}
        </p>
      )}
      {failed}
      <div className="actions">
        <ButtonLink kind="main" to="/sources">
          See your sources
        </ButtonLink>
        {choose("Choose another file")}
      </div>
      {removed.length > 0 && (
        <Part title="Removed before">
          <p>
            {isOne
              ? "This was in your sources, and was removed."
              : "These were in your sources, and were removed."}{" "}
            {role === "admin"
              ? `${isOne ? "Open it" : "Open each"} and press Put back to have it in the list again.`
              : `Ask an admin to put ${isOne ? "it" : "them"} back.`}
          </p>
          <ul className="zotero-links">
            {removed.map(({ source }) => (
              <li key={source.id}>
                <ToSource source={source} />
              </li>
            ))}
          </ul>
        </Part>
      )}
      {lost.length > 0 && (
        <Part title="Something is missing in these">
          <p>Not everything about them could be kept. You can fill it in here.</p>
          <ul className="zotero-links">
            {lost.map(({ source, entry }) => (
              <li key={source.id}>
                <ToSource source={source} />
                <span className="quiet">{lostWords(source, entry.left_out)}</span>
              </li>
            ))}
          </ul>
        </Part>
      )}
    </div>
  );
}

const ToSource = ({ source }: { source: Source }) => (
  <Link className="link link-tall" to={`/sources/${source.id}`} dir="auto">
    {titleOf(source)}
  </Link>
);
