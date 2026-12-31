import { useEffect, useId, useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { heardIn, useAttached } from "../attached/AttachedProvider";
import { CiteButton, Taken, useCite } from "../attached/Cite";
import { Around } from "../attached/FindHere";
import type { InFile, Match, SourceFile } from "../attached/types";
import { LEAST, MOST, useFoundIn } from "../attached/useFoundIn";
import { kindWords, locatorAt, placeName, timeWords } from "../attached/words";
import { attachedMessage } from "../messages";
import { useSources } from "../sources/SourcesProvider";
import { titleOf } from "../sources/words";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { count, counted } from "../writing/words";

/** /sources/find, words in every text and transcript */
export function SourceFind() {
  const shared = useAttached();
  const { sources } = useSources();
  const [params, setParams] = useSearchParams();
  const words = params.get("words") ?? "";
  const { found, isLong, error, again } = useFoundIn(words, {});
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  // After the heading, which takes the focus as on every screen.
  useEffect(() => {
    field.current?.focus();
  }, []);

  const files = shared?.files ?? [];
  const waiting = files.filter(
    ({ removed, is_ready, waiting, kind }) =>
      !removed && kind !== "recording" && (!is_ready || waiting > 0),
  ).length;
  const isCut = found?.files.some(({ count, matches }) => matches.length < count) ?? false;
  const say = !isLong
    ? words.trim() !== "" && words.trim().length < LEAST && "Type one more letter to begin."
    : found === null
      ? "Looking through the texts"
      : found.total === 0
        ? `“${words}” is in none of them.`
        : `${counted(found.total, "place")} in ${counted(found.files.length, "file")}${isCut ? ". Not all of them are shown here." : ""}`;
  return (
    <Layout menu account>
      <div className="find">
        <Link to="/sources" className="link link-tall source-back">
          <Icon name="right" />
          All sources
        </Link>
        <Title>Find in the texts and recordings</Title>
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
          }}
        >
          <div className="field">
            <label htmlFor={id}>Words to find</label>
            <input
              ref={field}
              id={id}
              type="search"
              autoComplete="off"
              enterKeyHint="search"
              dir="auto"
              maxLength={MOST}
              aria-describedby={`${id}-help`}
              value={words}
              onChange={(event) => {
                const now = event.target.value.replace(/\p{Cc}/gu, " ");
                setParams(now === "" ? {} : { words: now }, { replace: true });
              }}
            />
            <p id={`${id}-help`} className="quiet">
              In every text and transcript that belongs to a source, in the order you type them
            </p>
          </div>
        </form>
        {error !== null ? (
          <>
            <Notice tone="error">
              <p>{attachedMessage(error)}</p>
            </Notice>
            <div className="actions">
              <Button onClick={again}>Try again</Button>
            </div>
          </>
        ) : (
          <p className="find-count" role="status">
            {say}
          </p>
        )}
        {waiting > 0 && (
          <p className="quiet">
            {waiting === 1
              ? "1 of the texts is not read to its end yet, so this may miss something in it."
              : `${count(waiting)} of the texts are not read to their end yet, so this may miss something in them.`}
          </p>
        )}
        {error === null &&
          found?.files.map((one) => {
            const file = files.find(({ id }) => id === one.file_id);
            const source = sources?.find(({ id }) => id === file?.source_id);
            if (file === undefined || source === undefined) return null;
            return (
              <Places
                key={one.file_id}
                {...{ one, file, words }}
                title={titleOf(source)}
                isAlone={files.filter(({ source_id }) => source_id === source.id).length === 1}
              />
            );
          })}
      </div>
    </Layout>
  );
}

function Places(props: {
  one: InFile;
  file: SourceFile;
  title: string;
  words: string;
  isAlone: boolean;
}) {
  const { one, file, title, words, isAlone } = props;
  const { taken, unkept, cite } = useCite({ id: file.source_id, title });
  const heard = heardIn(useAttached()?.files ?? [], file);
  const id = `found-${file.id}`;
  const to = (match?: Match) =>
    `/sources/${file.source_id}/files/${file.id}?${new URLSearchParams({
      ...(match === undefined ? {} : { part: `${match.n}` }),
      find: words,
    }).toString()}`;
  return (
    <section className="find-piece" aria-labelledby={id}>
      <div className="find-piece-head">
        <h2 id={id} dir="auto">
          {title}
        </h2>
        <span className="quiet" dir="auto">
          {[isAlone ? kindWords[file.kind] : file.file_name, counted(one.count, "place")].join(
            ", ",
          )}
        </span>
      </div>
      <Taken {...{ taken, unkept }} />
      <ul>
        {one.matches.map((match) => (
          <li key={`${match.n}-${match.start}`} className="find-place attached-place">
            <Link to={to(match)}>
              <Around match={match} />
              <span className="quiet">
                {match.starts_ms === null ? placeName(file, match.n) : timeWords(match.starts_ms)}
              </span>
            </Link>
            <CiteButton
              locator={locatorAt(file, {
                ...{ n: match.n, last: match.last, ms: match.starts_ms, ends: match.ends_ms },
              })}
              onCite={(place) => {
                cite(place, heard);
              }}
            />
          </li>
        ))}
      </ul>
      {one.matches.length < one.count && (
        <p className="find-place">
          <Link to={to()}>{`See all ${counted(one.count, "place")} in it`}</Link>
        </p>
      )}
    </section>
  );
}
