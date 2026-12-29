import { useId, useRef, useState } from "react";
import { useAction } from "../action";
import { apiFor, ApiError } from "../api";
import { exportMessage, failureMessage } from "../messages";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Command } from "../ui/Command";
import { Dialog } from "../ui/Dialog";
import { Notice } from "../ui/Notice";
import { counted } from "../writing/words";
import type { Pdf } from "./types";
import { isUnfinished, type useExports } from "./useExports";
import { contentsOf, sizeOf } from "./words";

const local = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" }).format(
    new Date(time),
  );

const noticeWords: Record<string, string> = {
  check_pages: "Look over the page numbers in the contents before you rely on them.",
};

export function Past({ list }: { list: ReturnType<typeof useExports> }) {
  const { pdfs, error, isStalled, ask, remove } = list;
  const { user_key } = useMe();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [asked, setAsked] = useState<Pdf | null>(null);
  const [going, setGoing] = useState<number | null>(null);
  const deleting = useAction();

  const drop = (pdf: Pdf) => {
    setAsked(null);
    setGoing(pdf.id);
    void deleting.run(async () => {
      try {
        await apiFor(user_key).delete(`/exports/${pdf.id}`);
      } catch (cause) {
        // Someone else was quicker.
        if (!(cause instanceof ApiError) || cause.code !== "not_found") throw cause;
      }
      const active = document.activeElement;
      const isThere = active === document.body || active?.closest(`[data-pdf="${pdf.id}"]`);
      remove(pdf.id);
      // Its button goes with it.
      if (isThere) heading.current?.focus();
    });
  };

  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        Your PDFs
      </h2>
      {isStalled && (
        <Notice tone="attention" title="The part of the server that makes PDFs is not running">
          <p>
            Your PDF is made as soon as it runs again. To start it, the person who runs the book
            types this on the server:
          </p>
          <Command>docker compose up -d</Command>
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>
            {`${pdfs === null ? "Your PDFs could not be listed." : "This list may be out of date."} ${exportMessage(error)}`}
          </p>
          <Button onClick={() => void ask()}>Look again</Button>
        </Notice>
      )}
      {deleting.error !== null && (
        <Notice tone="error">
          <p>{`The PDF was not deleted. ${exportMessage(deleting.error)}`}</p>
        </Notice>
      )}
      {pdfs === null && error === null && (
        <p className="loading" role="status">
          Looking for your PDFs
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
              busy={deleting.busy && going === pdf.id}
              onDelete={() => {
                setAsked(pdf);
              }}
            />
          ))}
        </ul>
      )}
      {asked !== null && (
        <Dialog
          title="Delete this PDF?"
          onClose={() => {
            setAsked(null);
          }}
        >
          <p>
            {isUnfinished(asked)
              ? "It is not finished yet, and will not be made. The book itself stays as it is."
              : `${contentsOf(asked.pieces)}, ${local(asked.created_at)}. It goes from this list for everyone. The book itself stays as it is, and you can make another PDF at any time.`}
          </p>
          <div className="actions">
            <Button
              onClick={() => {
                drop(asked);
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
  const { state, error, created_at, by, pages, bytes, notices } = pdf;
  const what = contentsOf(pdf.pieces);
  const when = local(created_at);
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
            <p>{failureMessage(error ?? "")}</p>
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
        {notices.map((notice) => (
          <p key={notice}>
            {noticeWords[notice] ?? "Look over its pages before you rely on them."}
          </p>
        ))}
      </div>
      <div className="actions">
        {state === "done" && (
          // `download` keeps this page if the server has to refuse.
          <a className="button button-plain" href={`/api/exports/${pdf.id}/file`} download="">
            Download{which}
          </a>
        )}
        {pdf.may_delete && (
          <Button busy={busy} onClick={onDelete}>
            Delete{which}
          </Button>
        )}
      </div>
    </li>
  );
}
