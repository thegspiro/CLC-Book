/** Bringing in sources from Zotero: choosing the file, ticking what comes in, and what was done. */

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { zoteroMessage } from "../messages";
import { isEnded, useSession } from "../session";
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
  const { state, ended } = useSession();
  const now = useSyncExternalStore(fromZotero.subscribe, fromZotero.now);
  const isIn = state.status === "in" && state.expired === undefined;
  useEffect(() => {
    if (isIn) fromZotero.resume();
  }, [isIn, fromZotero]);
  const latest = useRef(ended);
  useEffect(() => {
    latest.current = ended;
  });
  const { error } = now;
  useEffect(() => {
    // Not if it goes on already, as the person is back.
    if (error !== null && isEnded(error) && fromZotero.now().error === error) latest.current(error);
  }, [error, fromZotero]);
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
  // Someone who has to sign in is asked to, and then it goes on by itself.
  const isStopped = !isAtWork && error !== null && !isEnded(error);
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
      {failed}
      {!isStopped && !isLooking && <p>Keep this window open until all of them are in.</p>}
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
  const there = rows.filter(({ entry }) => entry.there !== null).length;
  const all = found.size;
  return (
    <div className="column">
      <Title about={name}>Choose what comes in</Title>
      <p dir="auto">
        {`There ${all === 1 ? "is" : "are"} ${counted(all, "source")} in “${name}”.`}
        {there > 0 &&
          ` ${count(there)} of them ${there === 1 ? "seems" : "seem"} to be here already, and ${there === 1 ? "is" : "are"} not ticked.`}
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
          <ul className="zotero-list" aria-label="Sources in the file">
            {rows.map((row) => (
              <One
                key={row.entry.key}
                row={row}
                isTicked={ticked.has(row.entry.key)}
                isRemoved={row.entry.there !== null && removed.has(row.entry.there)}
                {...{ tick, leave }}
              />
            ))}
          </ul>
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
        </>
      )}
    </div>
  );
}

/** Only the row that is ticked is drawn again, however many there are. */
const One = memo(function One(props: {
  row: Row;
  isTicked: boolean;
  isRemoved: boolean;
  tick: (key: string, isWanted: boolean) => void;
  leave: (key: string) => void;
}) {
  const { row, isTicked, isRemoved, tick, leave } = props;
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
          <span id={`about-${key}`}>
            {isRemoved ? "This was in your sources, and was removed." : "Already in your sources."}
          </span>{" "}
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
  const { failed, choose } = useChoosing(fromZotero);
  const all = [...made].flatMap(([key, source]) => {
    const entry = found.get(key);
    return entry === undefined ? [] : [{ source, entry }];
  });
  // Those with the same key are the very same, so nothing was added for them.
  const added = all.filter(({ source, entry }) => source.id !== entry.there);
  const same = all.length - added.length;
  const removed = all.filter(({ source, entry }) => source.id === entry.there && source.removed);
  const lost = added.filter(({ entry }) => entry.left_out.length > 0);
  return (
    <div className="column">
      <Title>{`${counted(added.length, "source")} came in`}</Title>
      <p className="lead" dir="auto">
        {added.length === 0
          ? `Everything you ticked in “${name}” was here already, just as it is in the file.`
          : `They are from “${name}”, and are in your sources now. Footnotes can cite them.`}
      </p>
      {added.length > 0 && same > 0 && (
        <p>
          {`${counted(same, "source")} that you ticked ${same === 1 ? "was" : "were"} here already, just as in the file, so nothing was added for ${same === 1 ? "it" : "them"}.`}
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
            These were in your sources, and were removed. They stay removed until an admin puts them
            back.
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
