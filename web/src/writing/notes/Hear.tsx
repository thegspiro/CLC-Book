/**
 * In a footnote: hears the time that it cites, with what was kept of it, or leads to the page in
 * its text.
 */

import { useEffect, useRef, useState } from "react";
import type { Locator } from "../../../../citations/src/types.ts";
import { filesOf, useAttached } from "../../attached/AttachedProvider";
import { pathOf } from "../../attached/server";
import type { SourceFile } from "../../attached/types";
import { isOver } from "../../attached/until";
import { partAt, rangeWords, timesIn, timeWords } from "../../attached/words";
import { Button, ButtonLink } from "../../ui/Button";
import { Kept } from "./Kept";

/** So long before the time, as nobody notes it to the second. */
const BEFORE = 3; // seconds

export function Hear({ source, locator }: { source: number; locator: Locator | null }) {
  const shared = useAttached();
  const files = filesOf(shared?.files, source);
  // Also without files: what was kept of a recording stays when that is removed.
  if (locator === null || shared === null || shared.files === null) return null;
  const { type, value } = locator;
  const times = type === "time" ? timesIn(value) : null;
  if (times !== null) {
    const { starts, ends } = times;
    const recordings = files.filter(({ kind }) => kind === "recording");
    return (
      <>
        {recordings.length > 0 && (
          <div className="note-hear">
            {recordings.map((file) => (
              <Play
                key={`${file.id} ${starts} ${ends}`}
                {...{ file, starts }}
                ends={ends !== null && ends > starts ? ends : null}
                name={recordings.length > 1 ? file.file_name : null}
              />
            ))}
          </div>
        )}
        <Kept key={source} {...{ source, files, starts, ends }} />
      </>
    );
  }
  if (type !== "page") return null;
  const texts = files.flatMap((file) => {
    const n = file.kind === "text" && file.is_ready ? partAt(file, value) : null;
    return n === null ? [] : [{ file, n }];
  });
  if (texts.length === 0) return null;
  return (
    <div className="note-hear">
      {texts.map(({ file, n }) => (
        <ButtonLink key={file.id} to={`/sources/${source}/files/${file.id}?part=${n}`}>
          {`Read page ${file.first_page + n}${texts.length > 1 ? ` of ${file.file_name}` : ""}`}
        </ButtonLink>
      ))}
    </div>
  );
}

function Play(props: {
  file: SourceFile;
  starts: number;
  /** It stops there. Null if nobody has said where. */
  ends: number | null;
  name: string | null;
}) {
  const { file, starts, ends, name } = props;
  const player = useRef<HTMLAudioElement>(null);
  const [is, setIs] = useState<"quiet" | "coming" | "heard" | "failed">("quiet");
  useEffect(() => {
    const element = player.current;
    // Or it would still be heard when the details of the footnote are closed.
    return () => {
      element?.pause();
    };
  }, []);
  const press = () => {
    const element = player.current;
    if (element === null) return;
    if (is === "heard" || is === "coming") {
      element.pause();
      setIs("quiet");
      return;
    }
    if (is === "failed") element.load();
    setIs("coming");
    element.currentTime = Math.max(0, starts - BEFORE);
    element.play().then(
      () => {
        setIs("heard");
      },
      (cause: unknown) => {
        // Stopped by the person before it began.
        setIs(cause instanceof DOMException && cause.name === "AbortError" ? "quiet" : "failed");
      },
    );
  };
  const what = ends === null ? `from ${timeWords(starts * 1000)}` : rangeWords({ starts, ends });
  const of = name === null ? "" : ` of ${name}`;
  return (
    <div>
      {/* Nothing of it is asked for before the button is pressed. */}
      <audio
        ref={player}
        preload="none"
        src={`/api${pathOf(file.id)}`}
        onTimeUpdate={(event) => {
          if (ends !== null && isOver(event.currentTarget.currentTime, ends) === "over")
            event.currentTarget.pause();
        }}
        onPause={() => {
          setIs((now) => (now === "failed" ? now : "quiet"));
        }}
      />
      <Button onClick={press}>
        {is === "quiet" || is === "failed" ? `Play ${what}${of}` : "Stop"}
      </Button>
      {is === "failed" && (
        <p role="alert">
          It could not be played. Check your connection, or open the source to download the
          recording.
        </p>
      )}
    </div>
  );
}
