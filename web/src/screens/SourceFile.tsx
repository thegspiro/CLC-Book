import { useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { useAction } from "../action";
import { OnTheirWay, Reading } from "../attached/Attached";
import { filesOf, pairOf, useAttached, useProgress } from "../attached/AttachedProvider";
import { Reader } from "../attached/Reader";
import { Recording } from "../attached/Recording";
import { pathOf } from "../attached/server";
import type { SourceFile } from "../attached/types";
import { kindWords } from "../attached/words";
import { attachedMessage } from "../messages";
import { useMe } from "../session";
import { useSources } from "../sources/SourcesProvider";
import { titleOf } from "../sources/words";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Download } from "../ui/Download";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { NotFound } from "./NotFound";

/** /sources/:sourceId/files/:fileId, a text to read or a recording to hear */
export function SourceFilePage() {
  const { sourceId = "", fileId = "" } = useParams();
  const shared = useAttached();
  const { sources, error: sourcesError } = useSources();
  const files = shared?.files ?? null;
  const file = files?.find(
    ({ id, source_id }) => `${id}` === fileId && `${source_id}` === sourceId,
  );
  const source = sources?.find(({ id }) => `${id}` === sourceId);
  useProgress(file === undefined ? [] : [file]);
  const error = shared?.error ?? sourcesError;
  if (files === null || sources === null)
    return (
      <Layout menu account>
        <div className="attached-page">
          {error === null ? (
            <p className="loading" role="status">
              Opening it
            </p>
          ) : (
            <>
              <Title>Text or recording</Title>
              <Notice tone="error">
                <p>{attachedMessage(error)}</p>
              </Notice>
              <div className="actions">
                <Button onClick={() => void shared?.reload()}>Try again</Button>
              </div>
            </>
          )}
        </div>
      </Layout>
    );
  if (file === undefined || source === undefined) return <NotFound />;
  // Removed here a moment ago, or by someone else.
  if (file.removed) return <Navigate to={`/sources/${sourceId}`} replace />;
  const { recording, transcript } = pairOf(files, file);
  const title = titleOf(source);
  return (
    <Layout menu account>
      <div className="attached-page">
        <Link to={`/sources/${sourceId}`} className="link link-tall source-back" dir="auto">
          <Icon name="right" />
          {title}
        </Link>
        <Title about={fileId}>{(recording ?? file).file_name}</Title>
        <Reading file={file} />
        {file.kind !== "text" ? (
          <Recording
            key={`${recording?.id} ${transcript?.id}`}
            {...{ recording, transcript, title }}
          />
        ) : (
          file.is_ready && <Reader key={file.id} {...{ file, title }} />
        )}
        {file.kind === "transcript" && recording === null && (
          <WhichRecording transcript={file} files={files} />
        )}
        <OnTheirWay source={file.source_id} />
        <About file={file} />
        {recording !== null && transcript !== null && (
          <About file={file === recording ? transcript : recording} />
        )}
      </div>
    </Layout>
  );
}

/** For one that came alone, or with several recordings beside it. */
function WhichRecording({ transcript, files }: { transcript: SourceFile; files: SourceFile[] }) {
  const shared = useAttached();
  const { busy, error, run } = useAction();
  const free = filesOf(files, transcript.source_id).filter(
    ({ id, kind }) =>
      kind === "recording" && !files.some((one) => one.recording_id === id && !one.removed),
  );
  if (shared === null || free.length === 0) return null;
  return (
    <section className="attached-which" aria-labelledby="which-title">
      <h2 id="which-title">Which recording is this the transcript of?</h2>
      <div className="actions">
        {free.map(({ id, file_name }) => (
          <Button
            key={id}
            busy={busy}
            dir="auto"
            onClick={() => {
              const { first_page } = transcript;
              void run(() => shared.change(transcript.id, { first_page, recording_id: id }));
            }}
          >
            {file_name}
          </Button>
        ))}
      </div>
      {error !== null && <p role="alert">{attachedMessage(error)}</p>}
    </section>
  );
}

function About({ file }: { file: SourceFile }) {
  const { role } = useMe();
  const { id, kind, file_name, source_id } = file;
  const shared = useAttached();
  const { busy, error, run } = useAction();
  const navigate = useNavigate();
  const [asks, setAsks] = useState(false);
  if (shared === null) return null;
  const its = kindWords[kind].toLowerCase();
  return (
    <section className="attached-about" aria-label={`${kindWords[kind]} as it was sent`}>
      <p>
        <span className="quiet">{`${kindWords[kind]} as it was sent: `}</span>
        <span dir="auto">{file_name}</span>
      </p>
      <div className="actions">
        <Download path={`${pathOf(id)}?download=true`} message={attachedMessage}>
          {`Download the ${its}`}
        </Download>
        {role === "admin" && (
          <Button
            busy={busy}
            onClick={() => {
              setAsks(true);
            }}
          >
            {`Remove the ${its}`}
          </Button>
        )}
      </div>
      {error !== null && <p role="alert">{attachedMessage(error)}</p>}
      {asks && (
        <Dialog
          title={`Remove this ${its}?`}
          onClose={() => {
            setAsks(false);
          }}
        >
          <p>
            It is not searched any more, and footnotes no longer lead to it. They stay, and print as
            before. You can put it back on the page of its source.
          </p>
          <div className="actions">
            <Button
              onClick={() => {
                setAsks(false);
                void run(async () => {
                  await shared.remove(id);
                  void navigate(`/sources/${source_id}`, { replace: true });
                });
              }}
            >
              Remove
            </Button>
            <Button
              kind="main"
              data-focus=""
              onClick={() => {
                setAsks(false);
              }}
            >
              Keep it
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
