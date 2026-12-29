import { useEffect, useRef, useState } from "react";
import { holdsLooks } from "../exports/lookDrafts";
import { useSession } from "../session";
import { isAllSaved } from "../writing/useDesks";
import { isField } from "../writing/typedAhead";
import { Button } from "./Button";
import { Float } from "./Float";

const EVERY_MS = 30 * 60_000;
/** However often someone goes to another window and back. */
const AT_MOST_EVERY_MS = 60_000;
const PAUSE_MS = 10_000;

const ownBuild = () => document.querySelector<HTMLMetaElement>("meta[name=build]")?.content ?? null;

/** The id of what the server has now, or null if it does not say. See build-id.ts. */
async function buildNow(): Promise<string | null> {
  try {
    const answer = await fetch("/build.json", { cache: "no-store" });
    if (!answer.ok) return null;
    const { build } = (await answer.json()) as { build?: unknown };
    return typeof build === "string" ? build : null;
  } catch {
    return null; // no connection, or a site from before there was this file
  }
}

/** Which other build the site has by now, or null. A page without an id does not ask. */
function useNewerBuild(): string | null {
  const [newer, setNewer] = useState<string | null>(null);
  useEffect(() => {
    const own = ownBuild();
    if (own === null) return;
    let last = Date.now();
    let isGone = false;
    const ask = async () => {
      if (document.visibilityState === "hidden" || Date.now() - last < AT_MOST_EVERY_MS) return;
      last = Date.now();
      const build = await buildNow();
      if (build !== null && !isGone) setNewer(build === own ? null : build);
    };
    const look = () => void ask();
    const timer = setInterval(look, EVERY_MS);
    document.addEventListener("visibilitychange", look);
    return () => {
      isGone = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return newer;
}

/** Whether nobody writes, nothing waits to be saved, and nothing else is over the page. */
function usePause(on: boolean, isSaved: () => boolean): [boolean, () => void] {
  const [isPause, setIsPause] = useState(false);
  const latest = useRef(isSaved);
  useEffect(() => {
    latest.current = isSaved;
  });
  useEffect(() => {
    if (!on) return;
    let last = Date.now();
    const look = () => {
      const isCovered = [...document.querySelectorAll("dialog[open], .float")].some(
        (one) => one.closest(".newer") === null,
      );
      setIsPause(!isCovered && Date.now() - last >= PAUSE_MS && latest.current());
    };
    const wrote = (event: Event) => {
      if (event.type === "keydown" && !isField(event.target)) return;
      last = Date.now();
      setIsPause(false);
    };
    const kinds = ["keydown", "beforeinput", "input", "compositionupdate"];
    const timer = setInterval(look, 1_000);
    for (const kind of kinds) window.addEventListener(kind, wrote, true);
    return () => {
      clearInterval(timer);
      for (const kind of kinds) window.removeEventListener(kind, wrote, true);
      setIsPause(false);
    };
  }, [on]);
  return [
    isPause,
    () => {
      setIsPause(false);
    },
  ];
}

/** After an update an open page still is the old one, until it is loaded again. */
export function NewerSite({
  reload = () => {
    location.reload();
  },
}: {
  reload?: () => void;
}) {
  const newer = useNewerBuild();
  const [closed, setClosed] = useState<string | null>(null);
  const { holdsUnsaved } = useSession();
  // Not only in the chapters: how the book looks and the sources are saved with a button.
  const isSaved = () => isAllSaved() && !holdsUnsaved() && !holdsLooks();
  const [isPause, end] = usePause(newer !== null && newer !== closed, isSaved);
  if (!isPause) return null;
  return (
    <section className="newer" aria-label="Newer version">
      <Float error={null} news="A newer version of the site is ready.">
        <div className="actions">
          <Button
            onClick={() => {
              if (isSaved()) reload();
              else end();
            }}
          >
            Reload
          </Button>
          <Button
            onClick={() => {
              setClosed(newer);
            }}
          >
            Close
          </Button>
        </div>
      </Float>
    </section>
  );
}
