import { useId, useRef, useState } from "react";
import { apiFor } from "../api";
import { exportMessage, failureMessage } from "../messages";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { Button } from "../ui/Button";
import { Command } from "../ui/Command";
import { Dialog } from "../ui/Dialog";
import { Notice } from "../ui/Notice";
import { useDownload } from "../ui/useDownload";
import { counted } from "../writing/words";
import type { Pdf } from "./types";
import { isUnfinished, type useExports } from "./useExports";
import { contentsOf, formatName, kindName, noticeOf, sizeOf } from "./words";

const local = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" }).format(
    new Date(time),
  );

export function Past({ list }: { list: ReturnType<typeof useExports> }) {
  const { pdfs, error, isStalled, ask, remove } = list;
  const { user_key } = useMe();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [asked, setAsked] = useState<Pdf | null>(null);
  const { ended } = useSession();
  const [going, setGoing] = useState<ReadonlySet<number>>(new Set());
  const [notDeleted, setNotDeleted] = useState<{ code: string; name: string } | null>(null);

  const drop = async ({ id: pdf, layout }: Pdf) => {
    setAsked(null);
    setNotDeleted(null);
    setGoing((now) => new Set([...now, pdf]));
    let code: string | null = null;
    try {
      await apiFor(user_key).delete(`/exports/${pdf}`);
    } catch (cause) {
      code = codeOf(cause);
    }
    setGoing((now) => new Set([...now].filter((one) => one !== pdf)));
    if (code !== null && isEnded(code)) ended(code);
    // If it was not found, someone else was quicker.
    else if (code !== null && code !== "not_found") setNotDeleted({ code, name: kindName(layout) });
    else {
      const active = document.activeElement;
      const isThere = active === document.body || active?.closest(`[data-pdf="${pdf}"]`);
      remove(pdf);
      // Its button goes with it.
      if (isThere) heading.current?.focus();
    }
  };

  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        Your files
      </h2>
      {isStalled && (
        <Notice
          tone="attention"
          title="The part of the server that makes your files is not running"
        >
          <p>
            What you asked for is made as soon as it runs again. To start it, the person who runs
            the book types this on the server:
          </p>
          <Command>docker compose up -d</Command>
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>
            {`${pdfs === null ? "Your files could not be listed." : "This list may be out of date."} ${exportMessage(error)}`}
          </p>
          <Button onClick={() => void ask()}>Look again</Button>
        </Notice>
      )}
      {notDeleted !== null && (
        <Notice tone="error">
          <p>{`The ${notDeleted.name} was not deleted. ${exportMessage(notDeleted.code)}`}</p>
        </Notice>
      )}
      {pdfs === null && error === null && (
        <p className="loading" role="status">
          Looking for your files
        </p>
      )}
      {pdfs?.length === 0 && (
        <p className="quiet">
          There are none yet. Each one you make stays here until you delete it.
        </p>
      )}
      {pdfs !== null && pdfs.length > 0 && (
        <ul className="pdfs">
          {pdfs.map((pdf) => (
            <Row
              key={pdf.id}
              pdf={pdf}
              busy={going.has(pdf.id)}
              onDelete={() => {
                setAsked(pdf);
              }}
            />
          ))}
        </ul>
      )}
      {asked !== null && (
        <Dialog
          title={`Delete this ${kindName(asked.layout)}?`}
          onClose={() => {
            setAsked(null);
          }}
        >
          <p>
            {isUnfinished(asked)
              ? "It is not finished yet, and will not be made. The book itself stays as it is."
              : `${contentsOf(asked)}, ${local(asked.created_at)}. It goes from this list for everyone. The book itself stays as it is, and you can make another ${kindName(asked.layout)} at any time.`}
          </p>
          <div className="actions">
            <Button
              onClick={() => {
                void drop(asked);
              }}
            >
              Delete
            </Button>
            <Button
              kind="main"
              data-focus=""
              onClick={() => {
                setAsked(null);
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

function Row({ pdf, busy, onDelete }: { pdf: Pdf; busy: boolean; onDelete: () => void }) {
  const { display_name } = useMe();
  const { why, look, link } = useDownload(`/exports/${pdf.id}/file`);
  const { layout, names, state, error, only, created_at, by, pages, bytes, notices } = pdf;
  const what = contentsOf(pdf);
  const when = `${formatName(layout, names)}, ${local(created_at)}`;
  const which = <span className="sr-only">{` ${what}, ${when}`}</span>;
  return (
    <li data-pdf={pdf.id}>
      <div className="pdf-about">
        <p className="pdf-title">{what}</p>
        <p className="quiet">
          {when}
          {by !== null && by !== display_name && `. Made by ${by}`}
        </p>
        {isUnfinished(pdf) && <p className="pdf-state">Being made</p>}
        {state === "failed" && (
          <>
            <p className="pdf-failed">Not made</p>
            <p>{failureMessage(error ?? "", only, layout)}</p>
          </>
        )}
        {state === "done" && (
          <p className="quiet">
            {[
              ...(pages === null ? [] : [counted(pages, "page")]),
              ...(bytes === null ? [] : [sizeOf(bytes)]),
            ].join(", ")}
          </p>
        )}
        {why !== null && (
          // What is not found is this one file, and nothing that was chosen.
          <p role="alert">{`It was not downloaded. ${exportMessage(why === "not_found" ? "file_gone" : why)}`}</p>
        )}
        {notices.map((notice) => (
          <p key={notice}>{noticeOf(notice)}</p>
        ))}
      </div>
      <div className="actions">
        {state === "done" && link(<>Download{which}</>, look)}
        {pdf.may_delete && (
          <Button busy={busy} onClick={onDelete}>
            Delete{which}
          </Button>
        )}
      </div>
    </li>
  );
}
