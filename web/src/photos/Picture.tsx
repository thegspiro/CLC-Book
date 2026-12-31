import { useEffect, useState } from "react";
import { Icon } from "../ui/Icon";
import { usePhotos } from "./PhotosProvider";
import { fileOf } from "./server";
import type { Short } from "./types";
import { whyNotShown } from "./words";

interface Props {
  photo: Pick<Short, "id" | "file" | "state" | "problem" | "width" | "height">;
  size: "small" | "large";
  /** Empty where words beside it say the same. */
  alt: string;
  /** Only once it is near the screen. */
  lazy?: boolean;
}

/** How long after each failure it is asked for again, and up to twice as long. */
const WAITS_MS = [1_000, 4_000, 15_000];
/** A wall of them fails together, and asking together again could fail as well. */
const spread = (wait: number) => wait * (1 + Math.random());

/** A photo as far as it can be shown, and else why not. */
export function Picture(props: Props) {
  const { photo } = props;
  if (photo.state === "waits")
    return (
      <span className="photo-none">
        <span>
          {photo.problem === null
            ? "Being prepared"
            : photo.problem === "no_room"
              ? "Not ready yet: there is no room on the server’s drive."
              : "Not ready yet. It is tried again."}
        </span>
      </span>
    );
  if (photo.state === "faulty")
    return (
      <span className="photo-none">
        <Icon name="attention" />
        <span>Cannot be shown. {whyNotShown(photo.problem)}.</span>
      </span>
    );
  // Another picture at the same place has nothing to do with what became of this one.
  return <Loaded key={`${photo.id} ${photo.file}`} {...props} />;
}

function Loaded({ photo, size, alt, lazy = false }: Props) {
  const { reloadSoon } = usePhotos(false);
  const [failed, setFailed] = useState(0);
  const [tries, setTries] = useState(0);
  const isOut = failed > tries;
  useEffect(() => {
    if (!isOut) return;
    const again = () => {
      // The copy may have been lost. Once it was asked for, the list says that it is being made.
      reloadSoon();
      setTries(failed);
    };
    const wait = WAITS_MS[failed - 1];
    let timer = wait === undefined ? undefined : setTimeout(again, spread(wait));
    const online = () => {
      clearTimeout(timer);
      timer = setTimeout(again, Math.random() * 1_000);
    };
    window.addEventListener("online", online);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", online);
    };
    // `reloadSoon` is another one at each render, and any of them will do.
  }, [isOut, failed]);
  if (isOut && failed > WAITS_MS.length)
    return (
      <span className="photo-none">
        <span>This photo could not be loaded.</span>
      </span>
    );
  return (
    <img
      key={tries}
      src={`/api${fileOf(photo, size)}`}
      alt={isOut ? "" : alt}
      loading={lazy ? "lazy" : undefined}
      decoding="async"
      width={photo.width ?? undefined}
      height={photo.height ?? undefined}
      onError={() => {
        setFailed(tries + 1);
      }}
    />
  );
}
