import { useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { useAction } from "../action";
import { apiFor } from "../api";
import { isUnanswered, sharingMessage } from "../messages";
import { codeOf, useMe } from "../session";
import { Copy } from "../sharing/Copy";
import { itemOfShared, previewPath } from "../sharing/parts";
import { PartList, settingId, type TakeDown } from "../sharing/PartList";
import { Passwords } from "../sharing/Passwords";
import { Preview } from "../sharing/Preview";
import type { GuestPassword, Shared, SharingData } from "../sharing/types";
import { useSharing } from "../sharing/useSharing";
import { addressFor, readers } from "../sharing/words";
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
  const { user_key } = useMe();
  const { outline, error: outlineError, reload } = useOutline();
  const { sharing, error, load, show } = useSharing();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { published?: number } | null };
  const [published] = useState(() => state?.published);
  // Said once, and not again when someone comes back to this page.
  useOnce(() => {
    if (published !== undefined) void navigate("/sharing", { replace: true, state: null });
  });
  const closing = useAction();
  const [news, setNews] = useState<string | null>(null);
  /** Which kind of thing failed last, for the words. */
  const [failed, setFailed] = useState<"part" | "password">("part");
  // The button that was pressed goes away with what it stood beside.
  const wanted = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (wanted.current === null) return;
    const line = document.getElementById(settingId(wanted.current));
    (line?.querySelector("button") ?? document.querySelector("h1"))?.focus();
    wanted.current = null;
  }, [sharing]);

  const takeDown: TakeDown = (one, name, key) =>
    void closing.run(async () => {
      setNews(null);
      setFailed("part");
      let now: SharingData;
      try {
        now = await apiFor(user_key).post<SharingData>(`/sharing/${one.id}/take-down`);
      } catch (cause) {
        if (codeOf(cause) === "not_found") await load(); // somebody else was quicker
        throw cause;
      }
      wanted.current = key ?? "";
      show(now);
      setNews(
        one.is_there === "gone"
          ? `“${name}” is off the list.`
          : `“${name}” is private now. Its link no longer opens it. If you publish it again, the link is the same.`,
      );
    });
  const cancel = (password: GuestPassword) =>
    closing.run(async () => {
      setNews(null);
      setFailed("password");
      await apiFor(user_key).post(`/sharing/passwords/${password.id}/cancel`);
      setNews(`“${password.label}” is canceled, and opens nothing any more.`);
      await load();
    });

  const parts = sharing?.parts ?? [];
  const justNow = parts.find(({ id }) => id === published);
  const named = parts.filter((one) => one.names_changed && one.is_there === "yes");
  const problem =
    closing.error === null
      ? null
      : isUnanswered(closing.error)
        ? `No answer came, so ${failed === "part" ? "it may still be open to readers" : "the password may still work"}. Try again.`
        : sharingMessage(closing.error);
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
        </div>
        {justNow !== undefined && news === null && <JustPublished shared={justNow} />}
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
          <PartList {...{ outline, takeDown }} shared={parts} busy={closing.busy} />
        )}
        {sharing !== null && (
          <Passwords
            passwords={sharing.passwords}
            busy={closing.busy}
            added={() => void load()}
            cancel={cancel}
          />
        )}
      </div>
      <Float error={problem} news={news}>
        <div className="actions">
          <Button
            onClick={() => {
              closing.clear();
              setNews(null);
            }}
          >
            Close
          </Button>
        </div>
      </Float>
    </Layout>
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
