import { useLayoutEffect, useRef } from "react";
import { Link, useParams } from "react-router";
import { useComments } from "../comments/CommentsProvider";
import { isWaiting, LIST, waitWords } from "../comments/words";
import { sharingMessage } from "../messages";
import { Copy } from "../sharing/Copy";
import { aroundOf, itemOfShared, previewPath } from "../sharing/parts";
import { PartList, settingId, type TakeDown } from "../sharing/PartList";
import { Passwords } from "../sharing/Passwords";
import { Preview } from "../sharing/Preview";
import { useSharing } from "../sharing/SharingProvider";
import type { Shared } from "../sharing/types";
import { addressFor, downWords, failedWords, readers } from "../sharing/words";
import { Button } from "../ui/Button";
import { Float } from "../ui/Float";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOnce } from "../useOnce";
import { useOutline } from "../writing/outline";
import { titled } from "../writing/tree";
import { NotFound } from "./NotFound";

/** /sharing */
export function Sharing() {
  const { outline, error: outlineError, reload } = useOutline();
  const { sharing, error, load, running, done, failed, clear, ...change } = useSharing();
  // The button that was pressed goes away with what it stood beside. Whoever has gone on to
  // another one meanwhile stays there.
  const pressed = useRef<{ id: number; key: string | null } | null>(null);
  useLayoutEffect(() => {
    const { id, key } = pressed.current ?? {};
    if (id === undefined || sharing?.parts.some((one) => one.id === id)) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    const line = document.getElementById(settingId(key ?? ""));
    (line?.querySelector("button") ?? document.querySelector("h1"))?.focus();
  }, [sharing]);
  const takeDown: TakeDown = (one, name, key) => {
    if (closing.has(one.id)) return;
    pressed.current = { id: one.id, key };
    void change.takeDown(one, name);
  };

  const parts = sharing?.parts ?? [];
  const closing = new Set(
    running.flatMap(({ work }) => (work.kind === "take down" ? work.one.id : [])),
  );
  const publishing = running.filter(({ work }) => work.kind === "publish");
  const justNow = parts.filter(({ id }) => done.some(({ part_id }) => part_id === id));
  const named = parts.filter((one) => one.names_changed && one.is_there === "yes");
  const news = done.flatMap(({ work, error: code }) => {
    if (work.kind === "publish") return [];
    if (work.kind === "cancel") return `“${work.name}” is canceled, and opens nothing any more.`;
    if (code === "not_found") return `“${work.name}” was gone already, so its link opens nothing.`;
    const item = itemOfShared(work.one);
    const around = item && aroundOf(outline, parts, item, null);
    return downWords(work.name, work.one.is_there === "gone", around);
  });
  const told = [...failed.map(failedWords), ...news].join(" ");
  const failure = error !== null && sharing === null ? error : null;
  return (
    <Layout menu account>
      <div className="export sharing">
        <div className="share-head">
          <Title>Sharing</Title>
          <p>
            All is private until you publish it. Readers get a copy, so what you change later stays
            private until you publish again.
          </p>
          <ToComments parts={parts} />
        </div>
        {publishing.map(({ id, work }) => (
          <p key={id} role="status">
            “{work.name}” is still being published.
          </p>
        ))}
        {news.length === 0 && justNow.map((one) => <JustPublished key={one.id} shared={one} />)}
        {failure !== null && (
          <Notice tone="error">
            <p>What is shared could not be looked up. {sharingMessage(failure)}</p>
            <Button onClick={() => void load()}>Try again</Button>
          </Notice>
        )}
        {error !== null && sharing !== null && (
          <Notice tone="attention">
            <p>This list may be out of date. {sharingMessage(error)}</p>
            <Button onClick={() => void load()}>Try again</Button>
          </Notice>
        )}
        {outlineError !== null && (
          <Notice tone="error">
            <p>{outlineError}</p>
            <Button onClick={() => void reload()}>Try again</Button>
          </Notice>
        )}
        {named.length > 0 && <OldNames parts={named} />}
        {failure === null && (sharing === null || (outline === null && outlineError === null)) && (
          <p className="loading" role="status">
            Looking up what is shared
          </p>
        )}
        {sharing !== null && (outline !== null || outlineError !== null) && (
          <PartList {...{ outline, takeDown, closing }} shared={parts} />
        )}
        {sharing !== null && (
          <Passwords
            passwords={sharing.passwords}
            busy={running.some(({ work }) => work.kind === "cancel")}
            added={() => void load()}
            cancel={change.cancel}
          />
        )}
      </div>
      <Float error={failed.length > 0 ? told : null} news={news.length > 0 ? told : null}>
        <div className="actions">
          <Button onClick={clear}>Close</Button>
        </div>
      </Float>
    </Layout>
  );
}

/** How many comments of guests wait. Nothing if nobody has written any. */
function ToComments({ parts }: { parts: readonly Shared[] }) {
  const { every, load } = useComments();
  useOnce(load);
  const { comments } = every;
  // Those on parts that are gone are in no line of the list below.
  const n =
    comments?.filter(isWaiting).length ??
    parts.reduce((sum, { open_comments }) => sum + open_comments, 0);
  if (n === 0 && (comments ?? []).length === 0) return null;
  return (
    <p>
      <Link className="link link-tall" to={LIST}>
        {n > 0 ? waitWords(n) : "Comments that are dealt with"}
      </Link>
    </p>
  );
}

function JustPublished({ shared }: { shared: Shared }) {
  return (
    <Notice tone="done">
      <p role="status">
        “{titled(shared.title)}” is published for {readers[shared.audience]}.
      </p>
      <div className="share-actions">
        <Copy text={addressFor(shared.slug)}>Copy its link</Copy>
      </div>
    </Notice>
  );
}

/** Before all else, as readers may see a real name just now. */
function OldNames({ parts }: { parts: readonly Shared[] }) {
  return (
    <Notice
      tone="attention"
      title={
        parts.length === 1
          ? "1 shared part still has an old name"
          : `${parts.length} shared parts still have an old name`
      }
    >
      <p>
        Someone in {parts.length === 1 ? "it" : "each of them"} has got a published name since, or
        another one. Readers see the old one until you publish the part again, or take it down.
      </p>
      <ul className="share-names-list">
        {parts.map((one) => {
          const item = itemOfShared(one);
          return (
            item !== null && (
              <li key={one.id}>
                <Link className="link link-tall" to={previewPath(item, one.audience)}>
                  {titled(one.title)}
                </Link>
              </li>
            )
          );
        })}
      </ul>
    </Notice>
  );
}

/** /sharing/:pieceId and /sharing/:pieceId/:headingId */
export function SharingPart() {
  const { pieceId = "", headingId } = useParams();
  if (!/^\d+$/.test(pieceId)) return <NotFound />;
  return (
    <Layout menu account>
      <Preview
        key={`${pieceId} ${headingId ?? ""}`}
        piece_id={Number(pieceId)}
        heading_id={headingId ?? null}
      />
    </Layout>
  );
}
