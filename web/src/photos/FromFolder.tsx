/**
 * Photos that somebody copied into a folder on the server: how many there are, and how far the
 * server is with taking them in. That goes on whether or not anybody looks.
 */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { sizeOf } from "../exports/words";
import { folderMessage, messageFor, photoMessage } from "../messages";
import { codeOf, isEnded, useSession } from "../session";
import { useOnce } from "../useOnce";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { count, counted } from "../writing/words";
import { usePhotos } from "./PhotosProvider";
import type { Folder, FolderRun } from "./types";

const TITLE = "Photos from the server";
const LOOK_MS = 3_000;
/** After so many looks the wall is read again too, with what is new by then. */
const WALL_EVERY = 5;

const were = (photos: number) => `${counted(photos, "photo")} ${photos === 1 ? "was" : "were"}`;

/** What came of it, or came of it so far. */
function outcome({ new: added, there, not_taken, early, replaced }: FolderRun): string {
  const parts = [
    `${were(added)} taken in.`,
    there > 0 && `${count(there)} ${there === 1 ? "was" : "were"} here already.`,
    early > 0 && `${counted(early, "file")} ${early === 1 ? "ends" : "end"} too early.`,
    not_taken > 0 && `${count(not_taken)} could not be taken in.`,
    replaced.length > 0 && `${counted(replaced.length, "damaged photo")} can be removed.`,
  ];
  return parts.filter(Boolean).join(" ");
}

/** The last time that they were taken in, asked for again and again for as long as it goes on. */
export function useFolder(isWanted: boolean) {
  const { server, reload } = usePhotos(false);
  const { ended } = useSession();
  const [run, setRun] = useState<FolderRun | null>(null);
  /** Whether the page tells of it: one that ended before anybody came here is no news. */
  const [isNews, setNews] = useState(false);
  const put = (now: FolderRun | null) => {
    setRun(now);
    if (now?.state === "running" || now?.state === "failed") setNews(true);
  };
  const look = async () => {
    try {
      put((await server.folderRun()).run);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      // Else it is asked again. The wall says what is wrong with the connection.
    }
  };
  useOnce(look, isWanted);
  const isRunning = run?.state === "running";
  const now = useRef({ look, reload });
  useEffect(() => {
    now.current = { look, reload };
  });
  useEffect(() => {
    if (!isRunning) return;
    let looks = 0;
    const timer = setInterval(() => {
      if (document.hidden) return;
      looks += 1;
      void now.current.look();
      if (looks % WALL_EVERY === 0) void now.current.reload();
    }, LOOK_MS);
    return () => {
      clearInterval(timer);
      void now.current.reload();
    };
  }, [isRunning]);
  const hide = () => {
    setNews(false);
  };
  return { run, put, isNews, hide };
}
type Shared = ReturnType<typeof useFolder>;

/** The button, and what it opens. */
export function FromFolder({ folder }: { folder: Shared }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        From the server
      </Button>
      {open && (
        <InFolder
          folder={folder}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function InFolder({ folder, onClose }: { folder: Shared; onClose: () => void }) {
  const { server } = usePhotos(false);
  const { put } = folder;
  const { busy, error, run: act } = useAction();
  const [standing, setStanding] = useState<Folder | null>(null);
  const look = () =>
    act(async () => {
      const { run, ...now } = await server.folder();
      setStanding(now);
      put(run);
    });
  useOnce(look);
  const takeIn = () =>
    act(async () => {
      put((await server.takeFolderIn()).run);
      onClose();
    });
  const { run } = folder;
  const isRunning = run?.state === "running";
  return (
    <Dialog title={TITLE} onClose={onClose}>
      <div className="photo-folder">
        <p>
          If you have very many photos, copy them into this folder on the server. Folders inside it
          are fine. The installation guide says how.
        </p>
        {standing !== null && <p className="photo-folder-name">{standing.folder}</p>}
        {error !== null && (
          <Notice tone="error">
            <p>{messageFor(error)}</p>
          </Notice>
        )}
        <div role="status">
          {standing === null
            ? error === null && <p className="loading">Looking into the folder</p>
            : !isRunning && <Standing standing={standing} />}
          {isRunning && <p>They are being taken in. The page behind this shows how far it is.</p>}
        </div>
        {run !== null && !isRunning && (
          <>
            <p className="quiet">The last time, {lowered(outcome(run))}</p>
            <Troubles {...{ run, put }} />
          </>
        )}
      </div>
      <div className="actions">
        {standing !== null && standing.new > 0 && !isRunning && (
          <Button kind="main" busy={busy} onClick={() => void takeIn()}>
            {standing.fits ? "Take them in" : "Take in what fits"}
          </Button>
        )}
        {!isRunning && (
          <Button busy={busy} onClick={() => void look()}>
            Look again
          </Button>
        )}
        <Button data-focus="" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}

const lowered = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

function Standing({ standing }: { standing: Folder }) {
  const { photos, new: added, needed, free, fits } = standing;
  if (photos === 0) return <p>There are no photos in the folder yet.</p>;
  if (added === 0)
    return (
      <p>
        {photos === 1
          ? "The photo in the folder is in the library. You can delete it there: the book has its own copy."
          : `All ${count(photos)} photos in the folder are in the library. You can delete them there: the book has its own copies.`}
      </p>
    );
  const room = `${added === 1 ? "It needs" : "They need"} about ${sizeOf(needed)}. On the server’s drive ${sizeOf(free)} ${free < 1_000_000 ? "is" : "are"} free.`;
  return (
    <>
      <p>
        {`${counted(photos, "photo")} ${photos === 1 ? "is" : "are"} in the folder. `}
        {added < photos &&
          `${count(added)} of them ${added === 1 ? "is" : "are"} not in the library yet. `}
        {fits && room}
      </p>
      {!fits && (
        <Notice tone="attention">
          <p>
            {`There is not enough room for all of them. ${room} What fits is taken in, and then it stops.`}
          </p>
        </Notice>
      )}
      <p className="quiet">
        The files in the folder stay as they are. Once they are taken in, you can delete them there.
      </p>
    </>
  );
}

const hasList = ({ troubles, replaced }: FolderRun) => troubles.length + replaced.length > 0;

function Troubles({ run, put }: { run: FolderRun; put: Shared["put"] }) {
  const { troubles, replaced, not_taken, early } = run;
  const more = not_taken + early - troubles.length;
  if (!hasList(run)) return null;
  return (
    <ul>
      {replaced.map(({ photo_id, name }) => (
        <Whole key={photo_id} {...{ photo_id, name, put }} />
      ))}
      {troubles.map(({ name, problem }) => (
        <li key={name}>
          <span className="photo-sending-name" dir="auto">
            {name}
          </span>
          <span className="quiet">{folderMessage(problem)}</span>
        </li>
      ))}
      {more > 0 && <li className="quiet">{`and ${count(more)} more`}</li>}
    </ul>
  );
}

/** A file that was damaged the time before. */
function Whole(props: { photo_id: number; name: string; put: Shared["put"] }) {
  const { photo_id, name, put } = props;
  const { server, remove, tell } = usePhotos(false);
  const { busy, error, run } = useAction();
  const takeOut = () =>
    run(async () => {
      await remove(photo_id);
      tell({ words: "The damaged photo was removed.", undo: photo_id });
      put((await server.folderRun()).run);
    });
  return (
    <li>
      <span className="photo-sending-name" dir="auto">
        {name}
      </span>
      <span className="quiet">
        This file was damaged before, and is whole now. The damaged photo is still in the library.
        What you wrote about it stays with it.
      </span>
      <Link to={`/photos/${photo_id}`}>Look at the damaged one</Link>
      <Button busy={busy} onClick={() => void takeOut()}>
        Remove the damaged one
      </Button>
      {error !== null && <span role="alert">{photoMessage(error)}</span>}
    </li>
  );
}

/** On the page: how far it is, and what came of it. */
export function FolderLine({ folder }: { folder: Shared }) {
  const { run, put, isNews, hide } = folder;
  const { server } = usePhotos(false);
  const { busy, error, run: act } = useAction();
  const [open, setOpen] = useState(false);
  const answer = (ask: () => Promise<{ run: FolderRun | null }>) => {
    void act(async () => {
      put((await ask()).run);
    });
  };
  if (run === null || !isNews) return null;
  const { state, files, done, problem } = run;
  const isRunning = state === "running";
  const said = {
    running: "",
    ended: outcome(run),
    stopped: `It was stopped. ${outcome(run)}`,
    failed: `${folderMessage(problem ?? "server_error")} ${outcome(run)}`,
  }[state];
  return (
    <section className="photo-sending" aria-label={TITLE}>
      <div className="photo-sending-line">
        {isRunning && files !== null && (
          <progress aria-label="Photos that are taken in" max={files} value={done} />
        )}
        <p>
          {isRunning && (
            <span>
              {files === null
                ? "Counting the photos in the folder. "
                : `From the server: ${count(done)} of ${count(files)} are done. `}
              <span className="quiet">You can close this page. It goes on by itself.</span>
            </span>
          )}
          {error !== null && <span role="alert">{messageFor(error)}</span>}
          {/* Said aloud only at the end. */}
          <span role="status">{said}</span>
        </p>
        {hasList(run) && (
          <button
            type="button"
            className="below-open"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {open ? "Hide the list" : "Show the list"}
            <Icon name={open ? "down" : "right"} />
          </button>
        )}
        {state === "failed" && (
          <Button
            busy={busy}
            onClick={() => {
              answer(server.takeFolderIn);
            }}
          >
            Try again
          </Button>
        )}
        {isRunning ? (
          <Button
            busy={busy}
            onClick={() => {
              answer(server.stopFolder);
            }}
          >
            Stop
          </Button>
        ) : (
          <Button onClick={hide}>Close</Button>
        )}
      </div>
      {open && <Troubles {...{ run, put }} />}
    </section>
  );
}
