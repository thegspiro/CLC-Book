/** In a footnote: hears the time that it cites, or leads to the page in its text. */

import { useEffect, useRef, useState } from "react";
import type { Locator } from "../../../../citations/src/types.ts";
import { filesOf, useAttached } from "../../attached/AttachedProvider";
import { pathOf } from "../../attached/server";
import type { SourceFile } from "../../attached/types";
import { msOf, partAt, timeWords } from "../../attached/words";
import { Button, ButtonLink } from "../../ui/Button";

/** So long before the time, as nobody notes it to the second. */
const BEFORE_MS = 3_000;

export function Hear({ source, locator }: { source: number; locator: Locator | null }) {
  const files = filesOf(useAttached()?.files, source);
  if (locator === null || files.length === 0) return null;
  const { type, value } = locator;
  const ms = type === "time" ? msOf(value) : null;
  if (ms !== null) {
    const recordings = files.filter(({ kind }) => kind === "recording");
    if (recordings.length === 0) return null;
    return (
      <div className="note-hear">
        {recordings.map((file) => (
          <Play
            key={`${file.id} ${ms}`}
            {...{ file, ms }}
            name={recordings.length > 1 ? file.file_name : null}
          />
        ))}
      </div>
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

function Play({ file, ms, name }: { file: SourceFile; ms: number; name: string | null }) {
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
    element.currentTime = Math.max(0, ms - BEFORE_MS) / 1000;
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
  const what = `${timeWords(ms)}${name === null ? "" : ` of ${name}`}`;
  return (
    <div>
      {/* Nothing of it is asked for before the button is pressed. */}
      <audio
        ref={player}
        preload="none"
        src={`/api${pathOf(file.id)}`}
        onPause={() => {
          setIs((now) => (now === "failed" ? now : "quiet"));
        }}
      />
      <Button onClick={press}>
        {is === "quiet" || is === "failed" ? `Play from ${what}` : "Stop"}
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
