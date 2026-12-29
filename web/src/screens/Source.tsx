import { useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { useAction } from "../action";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { draftsOf } from "../sources/drafts";
import { useFormatter } from "../sources/formatter";
import { fieldLabels, kinds, labelIn } from "../sources/kinds";
import { Preview } from "../sources/Preview";
import { NewSource, SourceEditor } from "../sources/SourceEditor";
import { useSources } from "../sources/SourcesProvider";
import type { FieldName, Source } from "../sources/types";
import { Versions } from "../sources/Versions";
import { titleOf, valueWords } from "../sources/words";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { NotFound } from "./NotFound";

const back = (
  <Link to="/sources" className="link link-tall source-back">
    <Icon name="right" />
    All sources
  </Link>
);

/**
 * Which unsaved words the form has, in the address of the page, so that it has the same after a
 * reload, also when another window has other words for the same source.
 */
function useDraftInAddress() {
  const [search, setSearch] = useSearchParams();
  const draft = search.get("draft");
  return {
    draft,
    onDraft: (key: string | null) => {
      if (key !== draft) setSearch(key === null ? {} : { draft: key }, { replace: true });
    },
  };
}

/** /sources/new */
export function AddSource() {
  const { role } = useMe();
  const { tell } = useSources();
  const navigate = useNavigate();
  const inAddress = useDraftInAddress();
  if (role === "reviewer") return <Navigate to="/sources" replace />;
  return (
    <Layout menu account>
      <div className="source">
        {back}
        <Title>Add a source</Title>
        <NewSource
          {...inAddress}
          onMade={(source) => {
            tell(null);
            void navigate(`/sources/${source.id}`, { replace: true });
          }}
        />
      </div>
    </Layout>
  );
}

/** /sources/:sourceId */
export function SourcePage() {
  const { sourceId = "" } = useParams();
  const { user_key, role } = useMe();
  const { sources, error, busy, reload } = useSources();
  // Which one was found to be gone with unsaved words. Its form then stays, also while the list
  // is read again, and when the words are discarded, as that can be undone.
  const [gone, setGone] = useState<string | null>(null);
  const source = sources?.find(({ id }) => `${id}` === sourceId);
  if (source === undefined) {
    if (gone === sourceId) return <Gone key={sourceId} sourceId={Number(sourceId)} />;
    if (error === null && sources !== null && !busy) {
      const hasWords = draftsOf(user_key).some(({ source }) => `${source}` === sourceId);
      if (role === "reviewer" || !hasWords) return <NotFound />;
      setGone(sourceId);
    }
    return (
      <Layout menu account>
        <div className="source">
          {error === null ? (
            <p className="loading" role="status">
              Opening the source
            </p>
          ) : (
            <>
              {back}
              <Title>Source</Title>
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
  }
  return (
    <Layout menu account>
      {/* Another source has another form. */}
      <One key={source.id} source={source} mayChange={role !== "reviewer"} />
    </Layout>
  );
}

/**
 * No source has this number any more, as after an older backup was put back. What someone has
 * typed for it and not saved is then all that there is of it.
 */
function Gone({ sourceId }: { sourceId: number }) {
  const navigate = useNavigate();
  const inAddress = useDraftInAddress();
  return (
    <Layout menu account>
      <div className="source">
        {back}
        <Title>This source is no longer there</Title>
        <Notice tone="attention">
          <p>
            It is not in the list, nor among those that were removed. What you typed for it is still
            here. Saving adds it again.
          </p>
        </Notice>
        <NewSource
          {...inAddress}
          insteadOf={sourceId}
          onMade={(source) => {
            void navigate(`/sources/${source.id}`, { replace: true });
          }}
        />
      </div>
    </Layout>
  );
}

function One({ source, mayChange }: { source: Source; mayChange: boolean }) {
  const { user_key, role } = useMe();
  const { remove, putBack, tell } = useSources();
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  const { id, removed } = source;
  const isAdmin = role === "admin";
  const title = titleOf(source);
  const takeOut = () =>
    run(async () => {
      await remove(id);
      tell({ words: `“${title}” was removed.`, undo: id });
      void navigate("/sources");
    });
  const bringBack = () =>
    run(async () => {
      await putBack(id);
    });
  const { draft, onDraft } = useDraftInAddress();
  // What was typed for a source that someone else has removed meanwhile is still shown.
  const [hasWords, setHasWords] = useState(() =>
    draftsOf(user_key).some((one) => one.source === id),
  );
  const edits = mayChange && (!removed || hasWords);
  return (
    <div className="source">
      <div className="source-head">
        {back}
        {isAdmin && !removed && (
          <Button busy={busy} onClick={() => void takeOut()}>
            Remove
          </Button>
        )}
      </div>
      <Title about={`${id}`}>{title}</Title>
      {removed && (
        <Notice tone="attention">
          <p>
            This source was removed, so it is no longer in the list. Footnotes that use it are as
            they were.
            {mayChange && !isAdmin && " Ask the person who runs the book to put it back."}
          </p>
          {isAdmin && (
            <Button busy={busy} onClick={() => void bringBack()}>
              Put back
            </Button>
          )}
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>{messageFor(error)}</p>
        </Notice>
      )}
      {edits ? (
        <SourceEditor
          source={source}
          draft={draft}
          onDraft={(key) => {
            if (key !== null) setHasWords(true);
            onDraft(key);
          }}
        >
          {(isChanged) => !removed && <Versions source={source} isChanged={isChanged} />}
        </SourceEditor>
      ) : (
        <ReadSource source={source} />
      )}
    </div>
  );
}

/** For those who may look at a source and not change it. */
function ReadSource({ source }: { source: Source }) {
  const { edition } = useSources();
  const { formatter, tryAgain } = useFormatter(edition);
  const { kind, fields } = source;
  const filled = useMemo(() => {
    const order = new Set([
      ...[...kinds[kind].fields, ...kinds[kind].more].map(({ field }) => field),
      ...(Object.keys(fieldLabels) as FieldName[]),
    ]);
    return [...order].filter((field) => fields[field] !== undefined);
  }, [kind, fields]);
  return (
    <div className="source-columns">
      <dl className="source-facts">
        <div>
          <dt>Kind of source</dt>
          <dd>{kinds[kind].label}</dd>
        </div>
        {filled.map((field) => (
          <div key={field}>
            <dt>{labelIn(kind, field)}</dt>
            <dd dir="auto">{valueWords(field, fields)}</dd>
          </div>
        ))}
      </dl>
      <Preview content={source} {...{ formatter, tryAgain }} editable={false} />
    </div>
  );
}
