import { useMemo } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { useAction } from "../action";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { draftFor } from "../sources/drafts";
import { useFormatting } from "../sources/formatter";
import { fieldLabels, kinds, labelIn } from "../sources/kinds";
import { Preview } from "../sources/Preview";
import { NewSource, SourceEditor } from "../sources/SourceEditor";
import { useSources } from "../sources/SourcesProvider";
import type { FieldName, Source } from "../sources/types";
import { useLeaving } from "../sources/useLeaving";
import { Versions } from "../sources/Versions";
import { titleOf, valueWords } from "../sources/words";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { NotFound } from "./NotFound";

const back = (
  <Link to="/sources" className="link link-tall back">
    <Icon name="right" />
    All sources
  </Link>
);

/** /sources/new */
export function AddSource() {
  const { role } = useMe();
  const { tell } = useSources();
  const { askBeforeSignOut, question } = useLeaving();
  const navigate = useNavigate();
  if (role === "reviewer") return <Navigate to="/sources" replace />;
  return (
    <Layout menu account askBeforeSignOut={askBeforeSignOut}>
      <div className="source">
        {back}
        <Title>Add a source</Title>
        <NewSource
          onMade={(source) => {
            tell(null);
            void navigate(`/sources/${source.id}`, { replace: true });
          }}
        />
      </div>
      {question}
    </Layout>
  );
}

/** /sources/:sourceId */
export function SourcePage() {
  const { sourceId = "" } = useParams();
  const { role } = useMe();
  const { sources, error, busy, reload } = useSources();
  const { askBeforeSignOut, question } = useLeaving();
  const source = sources?.find(({ id }) => `${id}` === sourceId);
  if (source === undefined) {
    if (error === null && sources !== null && !busy) return <NotFound />;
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
    <Layout menu account askBeforeSignOut={askBeforeSignOut}>
      {/* Another source has another form. */}
      <One key={source.id} source={source} mayChange={role !== "reviewer"} />
      {question}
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
  // What was typed for a source that someone else has removed meanwhile is still shown.
  const edits = mayChange && (!removed || draftFor(user_key, id) !== null);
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
        <SourceEditor source={source}>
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
  const { formatting, tryAgain } = useFormatting(edition);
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
      <dl className="facts">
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
      <Preview content={source} {...{ formatting, tryAgain }} editable={false} />
    </div>
  );
}
